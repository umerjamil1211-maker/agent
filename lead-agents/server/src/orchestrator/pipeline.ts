import type { Lead } from '@prisma/client';
import { qualifyProspect } from '../agents/qualifier.js';
import { outsideAllowedCountries, prospectCountry } from '../lib/country-gate.js';
import { configureWorkers, updateAgent, workerEnd, workerStart, type Assignment } from '../events/agents.js';
import { config } from '../config.js';
import type { AgentKey } from '../events/bus.js';
import { errorMessage, truncate } from '../lib/util.js';
import { StopSignal } from './control.js';
import { AsyncQueue } from './queue.js';
import { isFatalError, prospectLabel, type Analysis, type Prospect, type RunContext } from './types.js';

/** End the run at once on a fatal error (bad API key): every later step would fail the same way. */
export function failRun(ctx: RunContext, error: unknown): void {
  if (ctx.fatalError) return;
  ctx.fatalError = errorMessage(error);
  ctx.control.stop();
}

/**
 * What differs between a live run and a demo run. Qualification (dedupe + rules + DB write)
 * is always the real implementation.
 */
export interface PipelineHandlers {
  /** Agent 1: discover authors (or take seeds) and enrich each; call `handOff` per prospect. */
  research(ctx: RunContext, handOff: (p: Prospect) => void): Promise<void>;
  /**
   * Phone hunter, between the researcher and the analyst: a dedicated phone search for every author
   * who has no personal phone yet. Optional (demo runs have none).
   */
  findPhone?(p: Prospect, ctx: RunContext, worker: string): Promise<void>;
  /** How many Phone hunter sub-agents work in parallel (default PHONE_CONCURRENCY). */
  phoneWorkers?: number;
  /** Send every prospect through `findPhone`, not only those without a phone (social runs: LinkedIn lookup too). */
  followUpAll?: boolean;
  /** Agent 2 */
  analyze(p: Prospect, ctx: RunContext): Promise<Analysis>;
  /** Agent 4 */
  draft(lead: Lead, ctx: RunContext): Promise<void>;
}

function assignments<T>(items: readonly T[], label: (item: T) => string, id: (item: T) => string): Assignment[] {
  return items.slice(0, 12).map((item) => ({ id: id(item), label: truncate(label(item), 80) }));
}

/** The author has no personal phone yet: the Phone hunter searches for one. */
export function needsPhone(p: Prospect): boolean {
  return !p.phone || p.phone.isGeneric;
}

/**
 * Drain a queue with an agent's sub-agents: `size` workers take items from the same queue in parallel,
 * each on its own live card. The agent card (status, task, assignments) stays current.
 */
async function consume<T>(
  agent: AgentKey,
  queue: AsyncQueue<T>,
  ctx: RunContext,
  size: number,
  describe: (item: T) => { id: string; label: string; task: string },
  handle: (item: T, worker: string | undefined) => Promise<void>,
): Promise<void> {
  let processed = 0;
  let errors = 0;
  let busy = 0;
  const workers = size > 1 ? Array.from({ length: size }, (_, i) => `${agent}-${i + 1}`) : [undefined];
  if (size > 1) configureWorkers(agent, size);
  updateAgent(agent, { status: 'waiting', currentTask: 'Waiting for work from the previous agent' });

  const idleTask = () => (queue.pending.length ? 'Picking up the next item' : busy ? `${busy} of ${size} sub-agents working` : 'Waiting for work from the previous agent');

  const loop = async (worker: string | undefined) => {
    for await (const item of queue) {
      await ctx.control.checkpoint();
      const d = describe(item);
      busy += 1;
      if (worker) workerStart(agent, worker, d.label, d.task);
      updateAgent(agent, {
        status: 'running',
        currentTask: size > 1 ? `${busy} of ${size} sub-agents working · ${d.task}` : d.task,
        active: { id: d.id, label: d.label },
      });
      try {
        await handle(item, worker);
        processed += 1;
        busy -= 1;
        updateAgent(agent, { status: busy || queue.pending.length ? 'running' : 'waiting', currentTask: idleTask(), active: null, processed });
      } catch (error) {
        busy -= 1;
        if (error instanceof StopSignal) throw error;
        if (isFatalError(error)) {
          updateAgent(agent, { status: 'error', currentTask: 'Stopped: OpenAI key rejected or out of credits', active: null, lastError: errorMessage(error) });
          failRun(ctx, error);
          throw new StopSignal();
        }
        errors += 1;
        ctx.stats.errors += 1;
        updateAgent(agent, { status: 'error', currentTask: `Failed on ${d.label}`, active: null, errors, lastError: errorMessage(error) });
        await ctx.emit(agent, 'agent_error', `${d.label}: ${errorMessage(error)}`, { level: 'error', data: { item: d.label, ...(worker ? { worker } : {}) } });
      } finally {
        if (worker) workerEnd(agent, worker);
      }
    }
  };

  const results = await Promise.allSettled(workers.map(loop));
  const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failure) throw failure.reason;
  updateAgent(agent, { status: 'waiting', currentTask: 'Done for this run', active: null, queued: [] });
}

export async function runPipeline(ctx: RunContext, handlers: PipelineHandlers): Promise<void> {
  const phoneWorkers = handlers.findPhone ? (handlers.phoneWorkers ?? config.PHONE_CONCURRENCY) : 0;
  const prospectInfo = (p: Prospect) => ({ id: p.key, label: prospectLabel(p) });
  const toPhone = new AsyncQueue<Prospect>((items) => updateAgent('phone', { queued: assignments(items, prospectLabel, (p) => p.key) }));
  const toAnalyst = new AsyncQueue<Prospect>((items) => updateAgent('analyst', { queued: assignments(items, prospectLabel, (p) => p.key) }));
  const toQualifier = new AsyncQueue<Prospect>((items) => updateAgent('qualifier', { queued: assignments(items, prospectLabel, (p) => p.key) }));
  const toOutreach = new AsyncQueue<Lead>((items) => updateAgent('outreach', { queued: assignments(items, (l) => l.name, (l) => l.id) }));
  const queues = [toPhone, toAnalyst, toQualifier, toOutreach];
  ctx.control.onStop(() => queues.forEach((q) => q.close()));

  const research = (async () => {
    updateAgent('researcher', { status: 'running', currentTask: 'Starting discovery' });
    try {
      await handlers.research(ctx, (p) => {
        // No personal phone yet: the Phone hunter searches for it while the researcher moves on.
        // A business lead with no email yet goes to the hunter too: it searches phones and emails.
        if (phoneWorkers > 0 && (handlers.followUpAll || needsPhone(p) || p.huntContact || (p.leadType === 'business' && !p.email))) toPhone.push(p);
        else toAnalyst.push(p);
      });
      updateAgent('researcher', { status: 'waiting', currentTask: 'Done for this run', active: null, queued: [] });
    } catch (error) {
      if (isFatalError(error)) failRun(ctx, error);
      else if (!(error instanceof StopSignal)) {
        ctx.stats.errors += 1;
        updateAgent('researcher', { status: 'error', currentTask: 'Discovery failed', lastError: errorMessage(error) });
        await ctx.emit('researcher', 'agent_error', `Research failed: ${errorMessage(error)}`, { level: 'error' });
      }
      throw error;
    } finally {
      toPhone.close();
    }
  })();

  const phoneHunter = (
    phoneWorkers > 0
      ? consume(
          'phone',
          toPhone,
          ctx,
          phoneWorkers,
          (p) => ({ ...prospectInfo(p), task: p.leadType === 'business' ? `Hunting the phone and email of ${p.author.institution ?? p.author.name}` : `Hunting the phone of ${p.author.name}` }),
          async (p, worker) => {
            try {
              const hadPhone = !needsPhone(p);
              await handlers.findPhone!(p, ctx, worker ?? 'phone-1');
              if (!hadPhone && !needsPhone(p)) ctx.stats.withPhone += 1;
            } catch (error) {
              if (error instanceof StopSignal || isFatalError(error)) throw error;
              // The phone is a bonus: the author goes on with their email whatever happened here.
              ctx.stats.errors += 1;
              await ctx.emit('phone', 'agent_error', `Phone hunt for ${p.author.name} stopped early: ${errorMessage(error)}`, {
                level: 'warn',
                data: { author: p.author.name, ...(worker ? { worker } : {}) },
              });
            }
            // Its own site printed nothing and the hunter found nothing either: no way to reach it.
            if (p.huntContact && !p.email && !p.phone) {
              ctx.stats.noContact += 1;
              ctx.target?.settle(p.key, false);
              await ctx.emit('phone', 'no_contact_skipped', `Skipped ${p.author.institution ?? p.author.name}: no published email or phone, on its site or anywhere on the web`, {
                level: 'warn',
                data: { author: p.author.name, ...(worker ? { worker } : {}) },
              });
              return;
            }
            toAnalyst.push(p);
          },
        )
      : (async () => {
          updateAgent('phone', { status: 'idle', currentTask: 'Off for this run: the researcher hunts phones itself' });
          for await (const p of toPhone) toAnalyst.push(p);
        })()
  ).finally(() => toAnalyst.close());

  const analyst = consume(
    'analyst',
    toAnalyst,
    ctx,
    config.ANALYST_CONCURRENCY,
    (p) => ({ ...prospectInfo(p), task: `Matching services for ${p.author.name}` }),
    async (p, worker) => {
      const w = worker ? { worker } : {};
      await ctx.emit('analyst', 'analysis_started', `Analysing fit for ${p.author.name}`, { data: { author: p.author.name, paper: p.paper.title, ...w } });
      try {
        p.analysis = await handlers.analyze(p, ctx);
      } catch (error) {
        ctx.target?.settle(p.key, false);
        throw error;
      }
      await ctx.emit(
        'analyst',
        'analysis_done',
        `${p.author.name}: fit ${p.analysis.fitScore} · ${p.analysis.relevantServices.join(', ') || 'no service fits'}`,
        { level: 'success', data: { author: p.author.name, ...p.analysis, ...w } },
      );
      toQualifier.push(p);
    },
  ).finally(() => toQualifier.close());

  // One qualifier only: dedupe must see every earlier lead before it saves the next.
  const qualifier = consume(
    'qualifier',
    toQualifier,
    ctx,
    1,
    (p) => ({ ...prospectInfo(p), task: `Dedupe and qualify ${p.author.name}` }),
    async (p) => {
      // The brand only takes leads from its countries: the last check sees the phones, site and
      // LinkedIn location every agent added, whatever found the lead.
      const elsewhere = outsideAllowedCountries(p, ctx.brand?.countries ?? []);
      if (elsewhere) {
        ctx.target?.settle(p.key, false);
        ctx.stats.rejected += 1;
        await ctx.emit('qualifier', 'country_skipped', `Skipped ${p.author.name}: in ${elsewhere}, outside ${ctx.brand.name}'s countries`, {
          level: 'warn',
          data: { author: p.author.name, stage: 'before-save' },
        });
        return;
      }
      // The country shown in the leads table: an author's comes from their institution; a business's
      // from its phones, site and profile before the country the search ran in.
      if (p.leadType === 'business' || !p.author.country) p.author.country = prospectCountry(p, ctx.brand?.countries ?? []) ?? p.author.country;
      let lead: Lead | null = null;
      try {
        lead = await qualifyProspect(p, ctx);
      } finally {
        // Qualified and need-contact leads count toward the target; rejected ones are saved to the CRM but do not.
        ctx.target?.settle(p.key, lead?.status === 'QUALIFIED' || lead?.status === 'NEEDS_CONTACT');
      }
      if (lead?.status !== 'QUALIFIED') return;
      // Draft only to a personal, MX-valid email: a lead qualified on its phone may still carry an info@ address.
      const draftable = Boolean(lead.email && lead.emailVerified && !lead.missingFields.includes('personal_email'));
      if (draftable) toOutreach.push(lead);
      else {
        await ctx.emit('outreach', 'draft_skipped', `No personal email for ${lead.name}: no draft written (phone outreach needs an opt-in first)`, {
          leadId: lead.id,
          data: { phone: lead.phone },
        });
      }
    },
  ).finally(() => toOutreach.close());

  const outreach = consume(
    'outreach',
    toOutreach,
    ctx,
    config.OUTREACH_CONCURRENCY,
    (lead) => ({ id: lead.id, label: lead.name, task: `Writing a draft for ${lead.name}` }),
    (lead) => handlers.draft(lead, ctx),
  );

  const results = await Promise.allSettled([research, phoneHunter, analyst, qualifier, outreach]);
  const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failure) throw failure.reason;
}
