import { randomUUID } from 'node:crypto';
import type { Lead, Prisma, Run } from '@prisma/client';
import { classifyEmailDomain, isGenericEmail } from '../lib/contact.js';
import { config, liveReadiness } from '../config.js';
import { demoHandlers, demoSeedFromLead } from '../demo/scenario.js';
import { AGENT_KEYS, idleWorkers, resetAgents, setAllAgents, updateAgent, workerStep } from '../events/agents.js';
import { bus, type AgentKey } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { serializeRun } from '../lib/serialize.js';
import { DEFAULT_TOPICS } from '../lib/services.js';
import { pickSources } from '../agents/researcher/discovery.js';
import { appliedStrategy } from '../agents/strategist.js';
import { errorMessage } from '../lib/util.js';
import { normalizeTargetCountries, runCountries } from '../lib/regions.js';
import { currentBrandId, withBrand } from '../lib/brand-context.js';
import { getBrand, resolveBrandId, type BrandInfo } from '../lib/brands.js';
import { searchConfigured } from '../lib/search.js';
import { socialHandlers, type SocialFind } from './social.js';
import { DEFAULT_NETWORKS, NETWORK_LABEL, normalizeNetworks, type SocialNetwork } from '../lib/socials.js';
import { webHandlers } from './web.js';
import { RunControl, StopSignal } from './control.js';
import { LeadTarget } from './target.js';
import { linkedinHandlers, liveHandlers } from './live.js';
import { linkedinWebHandlers } from './linkedin-web.js';
import { linkedinEnabled } from '../lib/linkedin.js';
import { runPipeline, type PipelineHandlers } from './pipeline.js';
import { emptyStats, type Prospect, type RunContext, type SourceRecord } from './types.js';

export interface StartParams {
  /** The brand to find leads for (default: the first brand). */
  brandId?: string;
  mode?: 'live' | 'demo';
  topics?: string[];
  countries?: string[];
  maxLeads?: number;
  sinceDays?: number;
  /**
   * papers = OpenAlex / Crossref / PubMed (default for a papers brand); linkedin = the LinkedIn agent
   * finds the authors; web = web searches find businesses and people (always, for a web brand).
   */
  source?: 'papers' | 'linkedin' | 'web' | 'social';
  /** Social runs: which networks the Lead scout searches (default: the brand's, else Instagram + Facebook). */
  networks?: SocialNetwork[];
  /** Social runs: buyer posts, business pages, or both (default). */
  find?: SocialFind;
  /** Web brands: the searches to run (default: the applied plan's). */
  queries?: string[];
  /** Sub-agents for this run: parallel researchers and phone hunters. */
  researchers?: number;
  /** Web and social runs: Lead scout sub-agents, each running one search at a time. */
  scouts?: number;
  phoneHunters?: number;
  /** Lead databases to search; default: the applied Source strategy, else all. */
  sources?: string[];
  /**
   * Web brands: the sources to try after this one, in order (e.g. web, then LinkedIn, then social
   * media). When a run ends short of its target, the next source starts with the leads still missing.
   */
  then?: ChainSource[];
}

export type ChainSource = 'web' | 'linkedin' | 'social';

const CHAIN_LABEL: Record<ChainSource, string> = { web: 'web search', linkedin: 'LinkedIn', social: 'social media' };

export class RunConflictError extends Error {}

/** Internal options: how a run that a server restart interrupted is carried on. */
interface LaunchOptions {
  /** The interrupted run this one carries on. */
  continuesRunId?: string;
  /** Start paused: the interrupted run was paused, so nothing runs until the operator resumes. */
  startPaused?: boolean;
  /** The source to run next when this run ends short of its target (web brands, several sources picked). */
  chain?: StartParams;
}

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
  chain?: StartParams;
}

function prospectFromLead(lead: Lead): Prospect {
  const p: Prospect = {
    key: randomUUID(),
    existingLeadId: lead.id,
    leadType: lead.leadType === 'business' ? 'business' : 'author',
    website: lead.website ?? undefined,
    jobTitle: lead.jobTitle ?? undefined,
    sourceQuery: lead.sourceQuery ?? undefined,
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
  // Every other contact found earlier is kept too; re-enrichment adds to the lists.
  const stored = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  const phones = stored<NonNullable<Prospect['phone']>>(lead.phones).filter((ph) => ph.value && ph.sourceUrl && !ph.isGeneric);
  const emails = stored<{ value: string; raw?: string; sourceUrl: string; sourceType: NonNullable<Lead['emailSourceType']>; isGeneric: boolean; verified?: boolean }>(lead.emails)
    .filter((e) => e.value && e.sourceUrl && !e.isGeneric)
    .map((e) => ({ ...e, raw: e.raw ?? e.value, method: 'text' as const, verified: Boolean(e.verified), domainMismatch: classifyEmailDomain(e.value, lead.institutionDomain).mismatch }));
  if (phones.length) p.phones = phones;
  if (emails.length) p.emails = emails;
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

/** The sources still to run after this one, kept in the run's params so the UI can show them. */
function chainParam(options: LaunchOptions): { then?: string[] } {
  const c = options.chain;
  return c?.source ? { then: [c.source, ...(c.then ?? [])] } : {};
}

class RunManager {
  /** One run per brand at a time; runs of different brands work in parallel. */
  private readonly active = new Map<string, ActiveRun>();
  /** Brands whose run is being created (guards against a double click starting two). */
  private readonly starting = new Set<string>();
  /** The process is exiting: active runs keep their RUNNING / PAUSED status so the next start continues them. */
  private exiting = false;

  /** The active run of a brand (default: the brand of the work running now). */
  current(brandId: string | null = currentBrandId()) {
    const active = brandId ? this.active.get(brandId) : undefined;
    if (!active) return null;
    return {
      ...serializeRun(active.run),
      brandId: active.ctx.brand.id,
      brandName: active.ctx.brand.name,
      stats: active.ctx.stats,
      paused: active.control.paused,
      stopping: active.control.stopped,
    };
  }

  /** Every brand's active run. */
  all() {
    return [...this.active.keys()].map((id) => this.current(id)!).filter(Boolean);
  }

  anyActive(): boolean {
    return this.active.size > 0;
  }

  private resolveMode(requested?: 'live' | 'demo'): 'LIVE' | 'DEMO' {
    if (requested === 'demo' || config.DEMO_MODE) return 'DEMO';
    const readiness = liveReadiness();
    if (requested === 'live' && !readiness.ready) {
      throw new RunConfigError(`Live mode is not configured: ${readiness.missing.join(', ')}`);
    }
    return readiness.ready ? 'LIVE' : 'DEMO';
  }

  private claim(brand: BrandInfo) {
    if (this.active.has(brand.id) || this.starting.has(brand.id)) throw new RunConflictError(`A run is already in progress for ${brand.name}`);
    this.starting.add(brand.id);
  }

  async start(params: StartParams, options: LaunchOptions = {}): Promise<ReturnType<RunManager['current']>> {
    const brandId = await resolveBrandId(params.brandId);
    const brand = await getBrand(brandId);
    return withBrand(brandId, async () => {
      this.claim(brand);
      try {
        return await this.startFor(brand, params, options);
      } finally {
        this.starting.delete(brandId);
      }
    });
  }

  private async startFor(brand: BrandInfo, params: StartParams, options: LaunchOptions) {
    const mode = this.resolveMode(params.mode);
    const strategy = await appliedStrategy(brand.id);
    const maxLeads = Math.max(1, Math.min(100, params.maxLeads ?? 20));
    const researchers = Math.max(1, Math.min(10, params.researchers ?? config.RESEARCH_CONCURRENCY));
    const scouts = Math.max(1, Math.min(10, params.scouts ?? config.SCOUT_CONCURRENCY));
    const phoneHunters = Math.max(1, Math.min(10, params.phoneHunters ?? (config.PHONE_CONCURRENCY || 3)));

    // Web search switched off for the brand: every run (by hand or autopilot) is a social media run on
    // the brand's own networks, reading only what the posts and pages print.
    const socialOnly = brand.engine === 'web' && !brand.webSearch;
    if (socialOnly && params.source !== 'social') params = { ...params, source: 'social', networks: [] };

    // Several sources picked: this run is the first, the next starts when it ends short of the target.
    const rest = brand.engine === 'web' ? [...new Set(params.then ?? [])].filter((s) => s !== params.source && !(socialOnly && s !== 'social')) : [];
    if (rest.length && !options.chain) options = { ...options, chain: { ...params, source: rest[0], then: rest.slice(1) } };

    // A service brand's LinkedIn run: decision makers in its customers' niches, planned from its website.
    if (brand.engine === 'web' && params.source === 'linkedin') {
      if (mode !== 'LIVE') throw new RunConfigError('The LinkedIn agent needs live mode: it searches real profiles');
      if (!linkedinEnabled()) throw new RunConfigError('The LinkedIn agent needs web search (SEARCH_PROVIDER with SEARCH_API_KEY, SEARXNG_URL or OPENAI_API_KEY) and LINKEDIN_LOOKUP not false');
      const normalized = {
        niches: [...new Set((params.topics ?? []).map((t) => t.trim()).filter((t) => t.length >= 2))].slice(0, 10),
        countries: runCountries(params.countries, brand.countries, strategy?.countries),
        onlyCountries: brand.countries,
        maxLeads,
        researchers,
        phoneHunters,
      };
      const runParams = { kind: 'discovery', source: 'linkedin', ...normalized, ...chainParam(options), ...(options.continuesRunId ? { continuesRunId: options.continuesRunId } : {}) };
      return this.launch(brand, mode, runParams, linkedinWebHandlers(normalized), maxLeads, options);
    }

    // A service brand's social run: businesses found through their public Instagram / Facebook pages.
    if (brand.engine === 'web' && params.source === 'social') {
      if (mode !== 'LIVE') throw new RunConfigError('The social media search needs live mode: it searches real pages');
      if (!searchConfigured()) throw new RunConfigError('Social media leads need web search: set SEARCH_PROVIDER and SEARCH_API_KEY (or SEARXNG_URL) in server/.env');
      const networks = normalizeNetworks(params.networks);
      // Social only: the run stays on the networks the brand picked.
      const picked = socialOnly && brand.socials.length ? networks.filter((n) => brand.socials.includes(n)) : networks;
      const normalized = {
        niches: [...new Set((params.topics ?? []).map((t) => t.trim()).filter((t) => t.length >= 2))].slice(0, 10),
        networks: picked.length ? picked : brand.socials.length ? brand.socials : DEFAULT_NETWORKS,
        find: params.find ?? 'both',
        socialOnly,
        countries: runCountries(params.countries, brand.countries, strategy?.countries),
        onlyCountries: brand.countries,
        maxLeads,
        researchers,
        scouts,
        phoneHunters,
      };
      const runParams = { kind: 'discovery', source: 'social', ...normalized, ...chainParam(options), ...(options.continuesRunId ? { continuesRunId: options.continuesRunId } : {}) };
      return this.launch(brand, mode, runParams, socialHandlers(normalized), maxLeads, options);
    }

    if (brand.engine === 'web' || params.source === 'web') {
      if (mode !== 'LIVE') throw new RunConfigError('Web lead hunting needs live mode: it searches the real web with the model');
      if (!searchConfigured()) throw new RunConfigError('Web lead hunting needs web search: set SEARCH_PROVIDER and SEARCH_API_KEY (or SEARXNG_URL) in server/.env');
      const queries = [...new Set((params.queries?.length ? params.queries : (strategy?.queries ?? [])).map((q) => q.trim()).filter(Boolean))].slice(0, 20);
      if (!queries.length && !brand.sourceLinks.length) {
        throw new RunConfigError(`No web searches are planned for ${brand.name} yet: open Lead sources, let the AI analyse the website, then press “Use for next runs”`);
      }
      const normalized = {
        queries,
        countries: runCountries(params.countries, brand.countries, strategy?.countries),
        onlyCountries: brand.countries,
        maxLeads,
        researchers,
        scouts,
        phoneHunters,
      };
      const runParams = { kind: 'discovery', source: 'web', ...normalized, ...chainParam(options), ...(options.continuesRunId ? { continuesRunId: options.continuesRunId } : {}) };
      return this.launch(brand, mode, runParams, webHandlers(normalized), maxLeads, options);
    }

    const sources = pickSources(params.sources?.length ? params.sources : strategy?.sources).map((s) => s.key);
    const normalized = {
      topics: (params.topics?.length ? params.topics : strategy?.topics.length ? strategy.topics : DEFAULT_TOPICS).map((t) => t.trim()).filter(Boolean).slice(0, 10),
      countries: normalizeTargetCountries(params.countries?.length ? params.countries : brand.countries),
      maxLeads,
      sinceDays: Math.max(7, Math.min(365, params.sinceDays ?? 60)),
      researchers,
      phoneHunters: Math.max(0, Math.min(10, params.phoneHunters ?? config.PHONE_CONCURRENCY)),
      sources,
    };
    const source = params.source === 'linkedin' ? 'linkedin' : 'papers';
    if (source === 'linkedin') {
      if (mode !== 'LIVE') throw new RunConfigError('The LinkedIn agent needs live mode: it searches real profiles');
      if (!linkedinEnabled()) throw new RunConfigError('The LinkedIn agent needs web search (OPENAI_API_KEY with SEARCH_PROVIDER=openai, or SEARCH_API_KEY) and LINKEDIN_LOOKUP not false');
    }
    const handlers = mode === 'DEMO' ? demoHandlers(normalized.maxLeads) : source === 'linkedin' ? linkedinHandlers(normalized) : liveHandlers(normalized);
    const runParams = { kind: 'discovery', source, ...normalized, ...(options.continuesRunId ? { continuesRunId: options.continuesRunId } : {}) };
    return this.launch(brand, mode, runParams, handlers, mode === 'LIVE' ? normalized.maxLeads : 0, options);
  }

  async reenrich(leadId: string): Promise<ReturnType<RunManager['current']>> {
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) throw new RunConfigError('Lead not found');
    const brand = await getBrand(await resolveBrandId(lead.brandId));
    return withBrand(brand.id, async () => {
      this.claim(brand);
      try {
        if (lead.status !== 'NEEDS_CONTACT') throw new RunConfigError('Only NEEDS_CONTACT leads can be re-enriched');
        const seed = prospectFromLead(lead);
        let handlers: PipelineHandlers;
        let mode: 'LIVE' | 'DEMO';
        if (lead.isDemo) {
          mode = 'DEMO';
          handlers = demoHandlers(1, [demoSeedFromLead(lead, seed)]);
        } else if (seed.leadType === 'business') {
          mode = this.resolveMode('live');
          handlers = webHandlers({ queries: [], countries: [], maxLeads: 1, researchers: 1 }, [seed]);
        } else {
          mode = this.resolveMode('live');
          handlers = liveHandlers({ topics: [], countries: [], maxLeads: 1, sinceDays: 60 }, [seed]);
        }
        return await this.launch(brand, mode, { kind: 'reenrich', leadId, name: lead.name }, handlers);
      } finally {
        this.starting.delete(brand.id);
      }
    });
  }

  private async launch(brand: BrandInfo, mode: 'LIVE' | 'DEMO', params: Record<string, unknown>, handlers: PipelineHandlers, targetLeads = 0, options: LaunchOptions = {}) {
    const run = await prisma.run.create({
      data: { brandId: brand.id, mode, params: params as Prisma.InputJsonValue, ...(options.startPaused ? { status: 'PAUSED' as const } : {}) },
    });
    const control = new RunControl();
    if (options.startPaused) control.pause();
    const stats = emptyStats(targetLeads);
    const ctx: RunContext = {
      runId: run.id,
      brand,
      demo: mode === 'DEMO',
      fatalError: null,
      target: targetLeads
        ? new LeadTarget(targetLeads, (accepted) => {
            if (accepted !== targetLeads) return;
            void ctx.emit('system', 'target_reached', `Target reached: ${accepted} leads (qualified or need contact). Agents finish their current step and stop.`, {
              level: 'success',
              data: { target: targetLeads, accepted },
            });
          })
        : undefined,
      control,
      stats,
      emit: async (agent: AgentKey | 'system', type, message, options = {}) => {
        const isDemo = mode === 'DEMO';
        // A step of one sub-agent: show it on that worker's live card too.
        const worker = options.data?.worker;
        if (agent !== 'system' && typeof worker === 'string') workerStep(agent, worker, type, message, options.level);
        await bus.event({
          brandId: brand.id,
          runId: run.id,
          agent,
          type,
          message,
          level: options.level,
          leadId: options.leadId,
          data: isDemo ? { ...options.data, demo: true } : options.data,
        });
        this.publishRunSoon(brand.id);
      },
    };
    this.active.set(brand.id, { run, control, ctx, chain: options.chain });
    resetAgents('waiting');
    // The LinkedIn agent only works in LinkedIn runs: in any other run it stays off.
    if (params.source !== 'linkedin') {
      updateAgent('linkedin', {
        status: 'idle',
        currentTask: brand.engine === 'web' ? 'Off for this run: pick LinkedIn in Run settings to find decision makers' : 'Off for this run: pick LinkedIn under “Find authors on” to use it',
      });
    }
    this.publishRun(brand.id);

    const queries = Array.isArray(params.queries) ? (params.queries as string[]) : [];
    await ctx.emit(
      'system',
      'run_started',
      options.continuesRunId
        ? `${brand.name}: run continued after a server restart · target ${String(params.maxLeads)} more qualified leads · leads already found are skipped`
        : params.kind === 'reenrich'
        ? `${brand.name}: re-enrich run started for ${String(params.name)} (${mode === 'DEMO' ? 'demo' : 'live'})`
        : params.source === 'social'
          ? `${brand.name}: social media lead hunt started on ${normalizeNetworks(params.networks as string[]).map((n) => NETWORK_LABEL[n]).join(', ')} · ${params.find === 'pages' ? 'business pages' : params.find === 'posts' ? 'posts asking for the service' : 'posts asking for the service, then business pages'}${(params.niches as string[]).length ? ` · your “${(params.niches as string[]).join('”, “')}” first` : ''} · target ${String(params.maxLeads)} leads with an email or phone`
          : params.source === 'web'
          ? `${brand.name}: web lead hunt started · ${brand.linksOnly ? `only your ${brand.sourceLinks.length} link(s), no other searches (as the instructions say)` : `${brand.sourceLinks.length ? `your ${brand.sourceLinks.length} link(s) first, then ` : ''}${queries.length} AI-planned searches`} · target ${String(params.maxLeads)} leads with an email or phone`
          : params.source === 'linkedin' && Array.isArray(params.niches)
          ? `${brand.name}: LinkedIn run started · the LinkedIn agent plans buyer searches from the website${(params.niches as string[]).length ? ` and your niches “${(params.niches as string[]).join('”, “')}”` : ''} · target ${String(params.maxLeads)} leads with an email or phone`
          : params.source === 'linkedin'
          ? `${brand.name}: LinkedIn run started · the LinkedIn agent searches “${(params.topics as string[]).join('”, “')}” · target ${String(params.maxLeads)} qualified leads`
          : mode === 'LIVE'
          ? `${brand.name}: live run started on ${pickSources(params.sources as string[] | undefined).map((s) => s.label).join(', ')} · target ${String(params.maxLeads)} leads with an email or phone · last ${String(params.sinceDays)} days`
          : `${brand.name}: demo run started · up to ${String(params.maxLeads)} leads`,
      { level: 'info', data: params },
    );

    if (options.startPaused) {
      setAllAgents('waiting', 'Paused by operator');
      await ctx.emit('system', 'run_paused', 'Run paused, as it was before the server restarted: press Resume to carry on', { level: 'warn' });
    }
    void this.execute(ctx, handlers);
    return this.current(brand.id);
  }

  private async execute(ctx: RunContext, handlers: PipelineHandlers) {
    const brandId = ctx.brand.id;
    let status: 'COMPLETED' | 'STOPPED' | 'FAILED' = 'COMPLETED';
    let error: string | null = null;
    try {
      // A run started paused (continued after a restart) does nothing until the operator resumes.
      await ctx.control.checkpoint();
      await runPipeline(ctx, handlers);
      if (ctx.control.stopped) status = 'STOPPED';
    } catch (err) {
      if (ctx.fatalError) status = 'FAILED';
      else if (err instanceof StopSignal || ctx.control.stopped) status = 'STOPPED';
      else {
        status = 'FAILED';
        error = errorMessage(err);
        logger.error({ err, brandId }, 'run failed');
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
    if (this.exiting) return;
    const active = this.active.get(brandId);
    const base = active?.run ?? ({ id: ctx.runId } as Run);
    const run = await saveRun(base, { status, error, endedAt: new Date(), stats: ctx.stats as unknown as Prisma.InputJsonValue });
    if (active) active.run = run;
    const s = ctx.stats;
    if (ctx.target && status === 'COMPLETED' && !ctx.target.reached) {
      await ctx.emit(
        'system',
        'target_short',
        ctx.brand.linksOnly
          ? `Your links gave ${ctx.target.accepted} of ${ctx.target.goal} leads: the scout read their pages round after round and ran new searches on them until they gave no new customers (or hit the page limit). The instructions say to search only these links: add more links, or take “only on this link” out of the instructions to let the AI search the web too.`
          : ctx.brand.engine === 'web'
          ? `Ran out of new leads: ${ctx.target.accepted} of ${ctx.target.goal} found, even after the AI planned new searches, and the last ones found no new business with an email or phone. Add your own searches or links on Lead sources, or more countries.`
          : `Ran out of new authors: ${ctx.target.accepted} of ${ctx.target.goal} leads found. Try more topics, more countries or a longer date range.`,
        { level: 'warn', data: { target: ctx.target.goal, accepted: ctx.target.accepted } },
      );
    }
    await ctx.emit(
      'system',
      `run_${status.toLowerCase()}`,
      status === 'FAILED'
        ? `Run failed: ${error}`
        : `Run ${status === 'STOPPED' ? 'stopped' : 'completed'} · ${s.qualified} qualified, ${s.needsContact} need contact, ${s.rejected} rejected, ${s.duplicates} duplicates, ${s.drafts} drafts`,
      { level: status === 'FAILED' ? 'error' : status === 'STOPPED' ? 'warn' : 'success', data: { ...s } },
    );
    this.active.delete(brandId);
    setAllAgents('idle');
    idleWorkers();
    for (const key of AGENT_KEYS) updateAgent(key, { active: null, queued: [] });
    bus.publish({ kind: 'run', payload: { ...serializeRun(run), brandId, active: false }, brandId });

    // Several sources picked: the next one goes after the leads this one did not find.
    const chain = active?.chain;
    const missing = ctx.target ? ctx.target.goal - ctx.target.accepted : 0;
    if (chain?.source && missing > 0 && status !== 'STOPPED' && !ctx.fatalError) {
      const next = chain.source as ChainSource;
      await ctx.emit('system', 'next_source', `${ctx.target!.accepted} of ${ctx.target!.goal} leads so far: now looking on ${CHAIN_LABEL[next]} for the ${missing} still missing`, {
        level: 'info',
        data: { next, missing, after: chain.then ?? [] },
      });
      try {
        await this.start({ ...chain, maxLeads: missing });
      } catch (err) {
        await bus.event({ brandId, runId: ctx.runId, agent: 'system', type: 'next_source_failed', message: `Could not start ${CHAIN_LABEL[next]}: ${errorMessage(err)}`, level: 'error' });
      }
    }
  }

  private readonly publishTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Live counters (e.g. 12 / 20 leads) in the header: republish the run at most twice a second. */
  private publishRunSoon(brandId: string) {
    if (this.publishTimers.has(brandId)) return;
    this.publishTimers.set(
      brandId,
      setTimeout(() => {
        this.publishTimers.delete(brandId);
        if (this.active.has(brandId)) this.publishRun(brandId);
      }, 500),
    );
  }

  private publishRun(brandId: string) {
    const current = this.current(brandId);
    if (current) bus.publish({ kind: 'run', payload: { ...current, active: true }, brandId });
  }

  private activeFor(brandId: string): ActiveRun {
    const active = this.active.get(brandId);
    if (!active) throw new RunConflictError('No run in progress for this brand');
    return active;
  }

  async pause(brandId: string) {
    return withBrand(brandId, async () => {
      const active = this.activeFor(brandId);
      if (active.control.paused) return this.current(brandId);
      active.control.pause();
      active.run = await saveRun(active.run, { status: 'PAUSED' });
      setAllAgents('waiting', 'Paused by operator');
      await active.ctx.emit('system', 'run_paused', 'Run paused: agents finish their current step and wait', { level: 'warn' });
      this.publishRun(brandId);
      return this.current(brandId);
    });
  }

  async resume(brandId: string) {
    return withBrand(brandId, async () => {
      const active = this.activeFor(brandId);
      active.control.resume();
      active.run = await saveRun(active.run, { status: 'RUNNING' });
      await active.ctx.emit('system', 'run_resumed', 'Run resumed', {});
      this.publishRun(brandId);
      return this.current(brandId);
    });
  }

  async stop(brandId: string) {
    return withBrand(brandId, async () => {
      const active = this.activeFor(brandId);
      if (active.control.stopped) return this.current(brandId); // already stopping
      active.control.stop();
      this.publishRun(brandId);
      await active.ctx.emit('system', 'run_stopping', 'Stop requested: agents finish their current step, then stop', { level: 'warn' });
      return this.current(brandId);
    });
  }

  /**
   * After a restart, close runs the old process left RUNNING or PAUSED and carry the latest one of
   * each brand on. A restart is not a failure of the run: leads found so far are saved, so the run is
   * closed as STOPPED with its counts, and a discovery run with leads still to find continues as a new
   * run (paused if it was paused). Leads already saved are skipped by the duplicate check.
   */
  async recover() {
    let interrupted: Run[] = [];
    const qualifiedSoFar = new Map<string, number>();
    try {
      interrupted = await prisma.run.findMany({ where: { status: { in: ['RUNNING', 'PAUSED'] } }, orderBy: { startedAt: 'desc' } });
      for (const run of interrupted) {
        const counts = await prisma.lead.groupBy({ by: ['status'], where: { runId: run.id }, _count: { _all: true } });
        const count = (...statuses: string[]) => counts.filter((c) => statuses.includes(c.status)).reduce((n, c) => n + c._count._all, 0);
        const saved = (run.stats ?? {}) as Record<string, unknown>;
        const stats = { ...saved, qualified: count('QUALIFIED', 'CONTACTED'), needsContact: count('NEEDS_CONTACT'), rejected: count('REJECTED') };
        qualifiedSoFar.set(run.id, stats.qualified + stats.needsContact);
        await prisma.run.update({
          where: { id: run.id },
          data: { status: 'STOPPED', error: null, endedAt: new Date(), stats: stats as Prisma.InputJsonValue },
        });
        await bus.event({
          brandId: run.brandId,
          runId: run.id,
          agent: 'system',
          type: 'run_interrupted',
          level: 'warn',
          message: `The server restarted while this run was ${run.status === 'PAUSED' ? 'paused' : 'in progress'}: ${stats.qualified} qualified leads so far are saved`,
          data: stats,
        });
      }
      await prisma.draft.updateMany({ where: { status: 'GENERATING' }, data: { status: 'FAILED', error: 'Server restarted while drafting' } });
      if (interrupted.length) logger.warn({ count: interrupted.length }, 'closed runs interrupted by a restart');
    } catch (error) {
      // Start anyway: the dashboard then shows the database error instead of the API being unreachable.
      logger.error({ err: errorMessage(error) }, 'database unavailable at startup (is Postgres running and is the disk full?)');
      return;
    }

    // The latest interrupted run of every brand carries on.
    const latest = new Map<string, Run>();
    for (const run of interrupted) {
      const key = run.brandId ?? '';
      if (!latest.has(key)) latest.set(key, run);
    }
    for (const run of latest.values()) await this.continueInterrupted(run, qualifiedSoFar.get(run.id) ?? 0);
  }

  /** Start a new run with an interrupted discovery run's settings and the leads it still had to find. */
  private async continueInterrupted(old: Run, qualified: number) {
    const params = (old.params ?? {}) as Record<string, unknown>;
    if (params.kind !== 'discovery' || old.mode !== 'LIVE') return;
    const remaining = Number(params.maxLeads ?? 0) - qualified;
    if (remaining < 1) return;
    try {
      await this.start(
        {
          brandId: old.brandId ?? undefined,
          mode: 'live',
          topics: (params.topics ?? params.niches) as string[] | undefined,
          countries: params.countries as string[] | undefined,
          maxLeads: remaining,
          sinceDays: params.sinceDays as number | undefined,
          source: params.source === 'linkedin' ? 'linkedin' : params.source === 'web' ? 'web' : params.source === 'social' ? 'social' : 'papers',
          networks: Array.isArray(params.networks) ? normalizeNetworks(params.networks as string[]) : undefined,
          find: params.find === 'posts' || params.find === 'pages' ? params.find : undefined,
          researchers: typeof params.researchers === 'number' ? params.researchers : undefined,
          scouts: typeof params.scouts === 'number' ? params.scouts : undefined,
          phoneHunters: typeof params.phoneHunters === 'number' ? params.phoneHunters : undefined,
          sources: Array.isArray(params.sources) ? (params.sources as string[]) : undefined,
          queries: Array.isArray(params.queries) ? (params.queries as string[]) : undefined,
        },
        { continuesRunId: old.id, startPaused: old.status === 'PAUSED' },
      );
      logger.info({ runId: old.id, brandId: old.brandId, remaining, paused: old.status === 'PAUSED' }, 'continued the run interrupted by the restart');
    } catch (error) {
      logger.error({ err: errorMessage(error), runId: old.id }, 'could not continue the interrupted run');
      await bus.event({
        brandId: old.brandId,
        runId: old.id,
        agent: 'system',
        type: 'run_continue_failed',
        level: 'error',
        message: `Could not continue the run after the restart: ${errorMessage(error)}. Start a new run from the dashboard.`,
      });
    }
  }

  shutdown() {
    this.exiting = true;
    for (const active of this.active.values()) active.control.stop();
  }
}

export const runManager = new RunManager();
