import { randomUUID } from 'node:crypto';
import type { Lead, Prisma, Run } from '@prisma/client';
import { classifyEmailDomain, isGenericEmail } from '../lib/contact.js';
import { config, liveReadiness } from '../config.js';
import { demoHandlers, demoSeedFromLead } from '../demo/scenario.js';
import { resetAgents, setAllAgents, updateAgent } from '../events/agents.js';
import { bus, type AgentKey } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { serializeRun } from '../lib/serialize.js';
import { DEFAULT_TOPICS } from '../lib/services.js';
import { errorMessage } from '../lib/util.js';
import { normalizeTargetCountries } from '../lib/regions.js';
import { RunControl, StopSignal } from './control.js';
import { LeadTarget } from './target.js';
import { linkedinHandlers, liveHandlers } from './live.js';
import { linkedinEnabled } from '../lib/linkedin.js';
import { runPipeline, type PipelineHandlers } from './pipeline.js';
import { emptyStats, type Prospect, type RunContext, type SourceRecord } from './types.js';

export interface StartParams {
  mode?: 'live' | 'demo';
  topics?: string[];
  countries?: string[];
  maxLeads?: number;
  sinceDays?: number;
  /** papers = OpenAlex / Crossref / PubMed (default); linkedin = the LinkedIn agent finds the authors. */
  source?: 'papers' | 'linkedin';
}

export class RunConflictError extends Error {}

/**
 * Write a run's status. A database outage (disk full, Postgres down) must never leave a run stuck
 * in memory or make Pause / Stop fail: on error the change is kept in memory and logged.
 */
async function saveRun(run: Run, data: Prisma.RunUpdateInput): Promise<Run> {
  try {
    return await prisma.run.update({ where: { id: run.id }, data });
  } catch (error) {
    logger.error({ err: errorMessage(error), runId: run.id }, 'could not save run status: database unavailable');
    return { ...run, ...(data as Partial<Run>) };
  }
}
export class RunConfigError extends Error {}

interface ActiveRun {
  run: Run;
  control: RunControl;
  ctx: RunContext;
}

function prospectFromLead(lead: Lead): Prospect {
  const p: Prospect = {
    key: randomUUID(),
    existingLeadId: lead.id,
    author: {
      name: lead.name,
      orcid: lead.orcid ?? undefined,
      openalexId: lead.openalexId ?? undefined,
      institution: lead.institution ?? undefined,
      institutionDomain: lead.institutionDomain ?? undefined,
      country: lead.country ?? undefined,
      correspondingConfirmed: true,
    },
    paper: {
      title: lead.paperTitle,
      doi: lead.doi ?? undefined,
      journal: lead.journal ?? undefined,
      publishedAt: lead.publishedAt?.toISOString().slice(0, 10),
      pmid: lead.pmid ?? undefined,
      source: lead.discoverySource as Prospect['paper']['source'],
      topics: [],
    },
    isBookAuthor: lead.isBookAuthor,
    sources: Array.isArray(lead.sources) ? (lead.sources as unknown as SourceRecord[]) : [],
    enrichAttempts: lead.enrichAttempts + 1,
  };
  // Keep what was already found with a source; re-enrichment only fills the gaps.
  if (lead.email && lead.emailSourceUrl && lead.emailSourceType && !isGenericEmail(lead.email)) {
    p.email = {
      value: lead.email,
      raw: lead.email,
      method: lead.emailObfuscated ? 'obfuscated' : 'text',
      sourceUrl: lead.emailSourceUrl,
      sourceType: lead.emailSourceType,
      isGeneric: false,
      verified: lead.emailVerified,
      domainMismatch: classifyEmailDomain(lead.email, lead.institutionDomain).mismatch,
    };
  }
  if (lead.phone && lead.phoneSourceUrl && lead.phoneSourceType && !lead.missingFields.includes('personal_phone')) {
    p.phone = { value: lead.phone, raw: lead.phoneRaw ?? lead.phone, sourceUrl: lead.phoneSourceUrl, sourceType: lead.phoneSourceType, isGeneric: false };
  }
  // A LinkedIn profile already matched is kept; a lead with none is looked up again.
  if (lead.linkedinUrl) {
    p.linkedinChecked = true;
    p.linkedin = {
      url: lead.linkedinUrl,
      name: lead.name,
      headline: lead.linkedinHeadline ?? undefined,
      location: lead.linkedinLocation ?? undefined,
      confidence: lead.linkedinConfidence === 'high' ? 'high' : 'medium',
      reasons: lead.linkedinReasons,
      query: '',
    };
  }
  return p;
}

class RunManager {
  private active: ActiveRun | null = null;

  current() {
    if (!this.active) return null;
    return {
      ...serializeRun(this.active.run),
      stats: this.active.ctx.stats,
      paused: this.active.control.paused,
      stopping: this.active.control.stopped,
    };
  }

  private resolveMode(requested?: 'live' | 'demo'): 'LIVE' | 'DEMO' {
    if (requested === 'demo' || config.DEMO_MODE) return 'DEMO';
    const readiness = liveReadiness();
    if (requested === 'live' && !readiness.ready) {
      throw new RunConfigError(`Live mode is not configured: ${readiness.missing.join(', ')}`);
    }
    return readiness.ready ? 'LIVE' : 'DEMO';
  }

  async start(params: StartParams): Promise<ReturnType<RunManager['current']>> {
    if (this.active) throw new RunConflictError('A run is already in progress');
    const mode = this.resolveMode(params.mode);
    const normalized = {
      topics: (params.topics?.length ? params.topics : DEFAULT_TOPICS).map((t) => t.trim()).filter(Boolean).slice(0, 10),
      countries: normalizeTargetCountries(params.countries),
      maxLeads: Math.max(1, Math.min(100, params.maxLeads ?? 20)),
      sinceDays: Math.max(7, Math.min(365, params.sinceDays ?? 60)),
    };
    const source = params.source ?? 'papers';
    if (source === 'linkedin') {
      if (mode !== 'LIVE') throw new RunConfigError('The LinkedIn agent needs live mode: it searches real profiles');
      if (!linkedinEnabled()) throw new RunConfigError('The LinkedIn agent needs web search (OPENAI_API_KEY with SEARCH_PROVIDER=openai, or SEARCH_API_KEY) and LINKEDIN_LOOKUP not false');
    }
    const handlers = mode === 'DEMO' ? demoHandlers(normalized.maxLeads) : source === 'linkedin' ? linkedinHandlers(normalized) : liveHandlers(normalized);
    return this.launch(mode, { kind: 'discovery', source, ...normalized }, handlers, mode === 'LIVE' ? normalized.maxLeads : 0);
  }

  async reenrich(leadId: string): Promise<ReturnType<RunManager['current']>> {
    if (this.active) throw new RunConflictError('Wait for the current run to finish before re-enriching');
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) throw new RunConfigError('Lead not found');
    if (lead.status !== 'NEEDS_CONTACT') throw new RunConfigError('Only NEEDS_CONTACT leads can be re-enriched');
    const seed = prospectFromLead(lead);
    let handlers: PipelineHandlers;
    let mode: 'LIVE' | 'DEMO';
    if (lead.isDemo) {
      mode = 'DEMO';
      handlers = demoHandlers(1, [demoSeedFromLead(lead, seed)]);
    } else {
      mode = this.resolveMode('live');
      handlers = liveHandlers({ topics: [], countries: [], maxLeads: 1, sinceDays: 60 }, [seed]);
    }
    return this.launch(mode, { kind: 'reenrich', leadId, name: lead.name }, handlers);
  }

  private async launch(mode: 'LIVE' | 'DEMO', params: Record<string, unknown>, handlers: PipelineHandlers, targetLeads = 0) {
    const run = await prisma.run.create({ data: { mode, params: params as Prisma.InputJsonValue } });
    const control = new RunControl();
    const stats = emptyStats(targetLeads);
    const ctx: RunContext = {
      runId: run.id,
      demo: mode === 'DEMO',
      fatalError: null,
      target: targetLeads
        ? new LeadTarget(targetLeads, (accepted) => {
            if (accepted !== targetLeads) return;
            void ctx.emit('system', 'target_reached', `Target reached: ${accepted} qualified leads with a published email or phone. Agents finish their current step and stop.`, {
              level: 'success',
              data: { target: targetLeads, accepted },
            });
          })
        : undefined,
      control,
      stats,
      emit: async (agent: AgentKey | 'system', type, message, options = {}) => {
        const isDemo = mode === 'DEMO';
        await bus.event({
          runId: run.id,
          agent,
          type,
          message,
          level: options.level,
          leadId: options.leadId,
          data: isDemo ? { ...options.data, demo: true } : options.data,
        });
        this.publishRunSoon();
      },
    };
    this.active = { run, control, ctx };
    resetAgents('waiting');
    this.publishRun();

    await ctx.emit(
      'system',
      'run_started',
      params.kind === 'reenrich'
        ? `Re-enrich run started for ${String(params.name)} (${mode === 'DEMO' ? 'demo' : 'live'})`
        : params.source === 'linkedin'
          ? `LinkedIn run started · the LinkedIn agent searches “${(params.topics as string[]).join('”, “')}” · target ${String(params.maxLeads)} qualified leads`
          : mode === 'LIVE'
          ? `Live run started · target ${String(params.maxLeads)} leads with an email or phone · last ${String(params.sinceDays)} days`
          : `Demo run started · up to ${String(params.maxLeads)} leads`,
      { level: 'info', data: params },
    );

    void this.execute(ctx, handlers);
    return this.current();
  }

  private async execute(ctx: RunContext, handlers: PipelineHandlers) {
    let status: 'COMPLETED' | 'STOPPED' | 'FAILED' = 'COMPLETED';
    let error: string | null = null;
    try {
      await runPipeline(ctx, handlers);
      if (ctx.control.stopped) status = 'STOPPED';
    } catch (err) {
      if (ctx.fatalError) status = 'FAILED';
      else if (err instanceof StopSignal || ctx.control.stopped) status = 'STOPPED';
      else {
        status = 'FAILED';
        error = errorMessage(err);
        logger.error({ err }, 'run failed');
      }
    }

    if (ctx.fatalError) {
      status = 'FAILED';
      error = /no credits|quota|billing/i.test(ctx.fatalError)
        ? `The OpenAI account is out of credits (${ctx.fatalError}). Add credits at platform.openai.com, then start the run again; leads found so far are saved.`
        : /401|403|api key/i.test(ctx.fatalError)
        ? `OpenAI rejected the API key (${ctx.fatalError}). Update OPENAI_API_KEY in server/.env and restart the server.`
        : ctx.fatalError;
    }
    const base = this.active?.run ?? ({ id: ctx.runId } as Run);
    const run = await saveRun(base, { status, error, endedAt: new Date(), stats: ctx.stats as unknown as Prisma.InputJsonValue });
    if (this.active) this.active.run = run;
    const s = ctx.stats;
    if (ctx.target && status === 'COMPLETED' && !ctx.target.reached) {
      await ctx.emit('system', 'target_short', `Ran out of new authors: ${ctx.target.accepted} of ${ctx.target.goal} leads found. Try more topics, more countries or a longer date range.`, {
        level: 'warn',
        data: { target: ctx.target.goal, accepted: ctx.target.accepted },
      });
    }
    await ctx.emit(
      'system',
      `run_${status.toLowerCase()}`,
      status === 'FAILED'
        ? `Run failed: ${error}`
        : `Run ${status === 'STOPPED' ? 'stopped' : 'completed'} · ${s.qualified} qualified, ${s.needsContact} need contact, ${s.rejected} rejected, ${s.duplicates} duplicates, ${s.drafts} drafts`,
      { level: status === 'FAILED' ? 'error' : status === 'STOPPED' ? 'warn' : 'success', data: { ...s } },
    );
    this.active = null;
    setAllAgents('idle');
    for (const key of ['linkedin', 'researcher', 'analyst', 'qualifier', 'outreach'] as const) updateAgent(key, { active: null, queued: [] });
    bus.publish({ kind: 'run', payload: { ...serializeRun(run), active: false } });
  }

  private publishTimer: ReturnType<typeof setTimeout> | null = null;

  /** Live counters (e.g. 12 / 20 leads) in the header: republish the run at most twice a second. */
  private publishRunSoon() {
    if (this.publishTimer) return;
    this.publishTimer = setTimeout(() => {
      this.publishTimer = null;
      if (this.active) this.publishRun();
    }, 500);
  }

  private publishRun() {
    const current = this.current();
    if (current) bus.publish({ kind: 'run', payload: { ...current, active: true } });
  }

  async pause() {
    if (!this.active) throw new RunConflictError('No run in progress');
    if (this.active.control.paused) return this.current();
    this.active.control.pause();
    this.active.run = await saveRun(this.active.run, { status: 'PAUSED' });
    setAllAgents('waiting', 'Paused by operator');
    await this.active.ctx.emit('system', 'run_paused', 'Run paused: agents finish their current step and wait', { level: 'warn' });
    this.publishRun();
    return this.current();
  }

  async resume() {
    if (!this.active) throw new RunConflictError('No run in progress');
    this.active.control.resume();
    this.active.run = await saveRun(this.active.run, { status: 'RUNNING' });
    await this.active.ctx.emit('system', 'run_resumed', 'Run resumed', {});
    this.publishRun();
    return this.current();
  }

  async stop() {
    if (!this.active) throw new RunConflictError('No run in progress');
    if (this.active.control.stopped) return this.current(); // already stopping
    this.active.control.stop();
    this.publishRun();
    await this.active.ctx.emit('system', 'run_stopping', 'Stop requested: agents finish their current step, then stop', { level: 'warn' });
    return this.current();
  }

  /** Mark runs left RUNNING by a crashed process as FAILED. */
  async recover() {
    try {
      const stale = await prisma.run.updateMany({
        where: { status: { in: ['RUNNING', 'PAUSED'] } },
        data: { status: 'FAILED', error: 'Server restarted while the run was in progress', endedAt: new Date() },
      });
      await prisma.draft.updateMany({ where: { status: 'GENERATING' }, data: { status: 'FAILED', error: 'Server restarted while drafting' } });
      if (stale.count) logger.warn({ count: stale.count }, 'marked interrupted runs as FAILED');
    } catch (error) {
      // Start anyway: the dashboard then shows the database error instead of the API being unreachable.
      logger.error({ err: errorMessage(error) }, 'database unavailable at startup (is Postgres running and is the disk full?)');
    }
  }

  shutdown() {
    this.active?.control.stop();
  }
}

export const runManager = new RunManager();
