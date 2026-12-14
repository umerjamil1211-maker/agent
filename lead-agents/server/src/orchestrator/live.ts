import { analyzeProspect } from '../agents/analyst.js';
import { writeDraft } from '../agents/outreach.js';
import { findDuplicate, recentlyNoContact, rememberNoContact } from '../agents/qualifier.js';
import { LeadScout } from '../agents/scout.js';
import { sourceLabel } from '../agents/researcher/discovery.js';
import { enrichProspect, type EnrichMode } from '../agents/researcher/enrich.js';
import { newNicheProfiles, prospectFromProfile } from '../agents/linkedin/scout.js';
import { countryLabel } from '../lib/linkedin.js';
import { updateAgent } from '../events/agents.js';
import { config } from '../config.js';
import { errorMessage, truncate } from '../lib/util.js';
import { QuotaExceededError } from '../lib/fetcher.js';
import { StopSignal } from './control.js';
import type { PipelineHandlers } from './pipeline.js';
import { LeadTarget } from './target.js';
import { WorkerPool } from './workers.js';
import { isFatalError, prospectLabel, type Prospect, type RunContext } from './types.js';

/** How many result pages per topic a run may read while looking for its lead target. */
const MAX_DISCOVERY_PAGES = 6;

export interface LiveParams {
  topics: string[];
  countries: string[];
  maxLeads: number;
  sinceDays: number;
  /** Researcher sub-agents working in parallel (default RESEARCH_CONCURRENCY). */
  researchers?: number;
  /** Phone hunter sub-agents (default PHONE_CONCURRENCY; 0 = the researcher hunts phones itself). */
  phoneHunters?: number;
  /** Lead databases the scout searches (default: all). */
  sources?: string[];
}

const researcherCount = (params: Pick<LiveParams, 'researchers'>) => Math.max(1, Math.min(10, params.researchers ?? config.RESEARCH_CONCURRENCY));
const phoneHunterCount = (params: Pick<LiveParams, 'phoneHunters'>) => Math.max(0, Math.min(10, params.phoneHunters ?? config.PHONE_CONCURRENCY));

/** The Phone hunter stage, shared by every live run. */
function phoneStage(params: LiveParams) {
  const phoneWorkers = phoneHunterCount(params);
  return {
    phoneWorkers,
    mode: (phoneWorkers > 0 ? 'contact' : 'full') as EnrichMode,
    findPhone:
      phoneWorkers > 0
        ? async (p: Prospect, ctx: RunContext, worker: string) => {
            await enrichProspect(p, ctx, { mode: 'phone', worker });
          }
        : undefined,
  };
}

export async function enrichOne(p: Prospect, ctx: RunContext, rest: Prospect[], pool: WorkerPool, worker: string, mode: EnrichMode): Promise<void> {
  updateAgent('researcher', {
    status: 'running',
    currentTask: pool.size > 1 ? `${pool.active} of ${pool.size} researchers working · latest: ${p.author.name}` : `Finding published contacts for ${p.author.name}`,
    active: { id: p.key, label: truncate(prospectLabel(p), 80) },
    queued: rest.slice(0, 12).map((r) => ({ id: r.key, label: truncate(prospectLabel(r), 80) })),
  });
  try {
    await enrichProspect(p, ctx, { mode, worker });
  } catch (error) {
    if (error instanceof StopSignal || isFatalError(error)) throw error;
    ctx.stats.errors += 1;
    await ctx.emit('researcher', 'agent_error', `Enrichment for ${p.author.name} stopped early: ${errorMessage(error)}`, {
      level: 'error',
      data: { author: p.author.name, worker },
    });
  }
  ctx.stats.enriched += 1;
  if (p.email) ctx.stats.withEmail += 1;
  if (p.phone) ctx.stats.withPhone += 1;
}

export function liveHandlers(params: LiveParams, seeds?: Prospect[]): PipelineHandlers {
  const phone = phoneStage(params);
  return {
    phoneWorkers: phone.phoneWorkers,
    findPhone: phone.findPhone,
    async research(ctx, handOff) {
      if (seeds) {
        const pool = new WorkerPool('researcher', 1);
        for (const [i, p] of seeds.entries()) {
          await ctx.control.checkpoint();
          await ctx.emit('researcher', 'reenrich_started', `Re-enriching ${p.author.name} (attempt ${p.enrichAttempts})`, {
            leadId: p.existingLeadId,
            data: { missing: { email: !p.email, phone: !p.phone } },
          });
          await pool.run(p.author.name, `Re-enriching ${p.author.name}`, async (worker) => {
            await enrichOne(p, ctx, seeds.slice(i + 1), pool, worker, phone.mode);
            handOff(p);
          });
        }
        await pool.drain();
        return;
      }

      // Keep discovering (topic by topic, page by page) until `maxLeads` qualified leads exist,
      // each with a published email or phone. Authors with neither are skipped, not saved.
      const target = ctx.target ?? new LeadTarget(params.maxLeads);
      const perSource = Math.min(25, Math.max(10, params.maxLeads));
      let handed = 0;
      // Researcher sub-agents enrich authors in parallel: each one mostly waits on slow searches and
      // pages, so several at once is what makes a run fast. The next topic is searched while earlier
      // authors are still being enriched, and each author with an email goes on to the Phone hunter.
      const pool = new WorkerPool('researcher', researcherCount(params));
      const scout = new LeadScout({ topics: params.topics, countries: params.countries, sinceDays: params.sinceDays, perSource, sources: params.sources }, ctx, config.SCOUT_CONCURRENCY);
      await ctx.emit(
        'system',
        'team_ready',
        `Team for this run: ${scout.pool.size} scouts, ${pool.size} researcher sub-agents${phone.phoneWorkers ? `, ${phone.phoneWorkers} phone hunters` : ' (they hunt phones themselves)'}, ${config.ANALYST_CONCURRENCY} analysts, ${config.OUTREACH_CONCURRENCY} writers`,
        {
          data: { scouts: scout.pool.size, researchers: pool.size, phoneHunters: phone.phoneWorkers, analysts: config.ANALYST_CONCURRENCY, writers: config.OUTREACH_CONCURRENCY },
        },
      );

      // The scout searches the next page while this one is being researched, so researchers never wait on discovery.
      const prefetch = (page: number) => {
        const promise = scout.page(page);
        promise.catch(() => undefined); // an unused prefetch must not become an unhandled rejection
        return promise;
      };
      let next: Promise<Prospect[]> | null = prefetch(1);
      for (let page = 1; page <= MAX_DISCOVERY_PAGES && next && !target.reached; page++) {
        const found: Prospect[] = await next;
        next = page < MAX_DISCOVERY_PAGES && found.length > 0 ? prefetch(page + 1) : null;
        ctx.stats.discovered += found.length;
        if (found.length === 0) break; // every source is exhausted for these topics and dates

        for (const [i, p] of found.entries()) {
          if (!(await target.waitForRoom(ctx.control))) break;
          // Cheap early check so no page is fetched for an author already in the CRM.
          const duplicate = await findDuplicate(p);
          if (duplicate) {
            ctx.stats.duplicates += 1;
            await ctx.emit('qualifier', 'duplicate_skipped', `Duplicate skipped before enrichment: ${p.author.name} (${duplicate.reason})`, {
              level: 'warn',
              leadId: duplicate.lead.id,
              data: { author: p.author.name, matchedLeadId: duplicate.lead.id, reason: duplicate.reason, stage: 'before-enrichment' },
            });
            continue;
          }
          if (!p.email && (await recentlyNoContact(p))) {
            ctx.stats.noContact += 1;
            await ctx.emit('researcher', 'no_contact_known', `Skipped ${p.author.name}: searched in an earlier run, no published email or phone`, {
              data: { author: p.author.name },
            });
            continue;
          }
          // Fast lane: the paper record already printed a verified email, so no researcher is needed.
          // With Phone hunters on, the author goes straight to them; otherwise a researcher still hunts the phone.
          if (p.fastLane && phone.phoneWorkers > 0) {
            ctx.stats.enriched += 1;
            ctx.stats.withEmail += 1;
            ctx.stats.fastLane += 1;
            await ctx.emit('scout', 'fast_lane', `${p.author.name}: email ${p.email!.value} printed in ${sourceLabel(p.paper.source)}${p.phone ? ` with phone ${p.phone.value}` : ''}, straight to the ${p.phone ? 'analyst' : 'Phone hunter'}`, {
              level: 'success',
              data: { author: p.author.name, email: p.email!.value, sourceUrl: p.email!.sourceUrl },
            });
            target.start(p.key);
            handOff(p);
            handed += 1;
            continue;
          }
          await pool.run(p.author.name, p.fastLane ? `Phone search for ${p.author.name}` : `Picking up ${p.author.name}`, async (worker) => {
            if (target.reached) return;
            await enrichOne(p, ctx, found.slice(i + 1), pool, worker, phone.mode);
            if (!p.email && !p.phone) {
              ctx.stats.noContact += 1;
              // Not after a cut-short search (target reached or run stopping): that author was not fully searched.
              if (!target.reached && !ctx.control.stopped) await rememberNoContact(p);
              await ctx.emit('researcher', 'no_contact_skipped', `Skipped ${p.author.name}: no published email or phone found`, {
                level: 'warn',
                data: { author: p.author.name, worker },
              });
              return;
            }
            // LinkedIn is used only when the operator picks it as the source (linkedinHandlers below);
            // a papers run stays on OpenAlex / Crossref / PubMed and the open web.
            target.start(p.key);
            handOff(p);
            handed += 1;
          });
        }
      }
      // Target reached or sources exhausted: a page searched ahead is not needed any more.
      scout.cancel();
      await next?.catch(() => undefined);
      scout.done();
      await pool.drain();
      if (handed === 0 && !target.reached) {
        await ctx.emit('researcher', 'no_results', 'No new authors with a published email or phone for these topics and dates', { level: 'warn' });
      }
    },
    analyze: analyzeProspect,
    async draft(lead, ctx) {
      await writeDraft(lead, ctx);
    },
  };
}

/** How many result pages per niche + country the LinkedIn agent may read while looking for its target. */
const MAX_LINKEDIN_PAGES = 6;

/**
 * LinkedIn run: the LinkedIn agent finds authors in the niche on LinkedIn (search index only),
 * ties each to their OpenAlex publication record, then hands them to the usual team: the
 * researcher finds a published email / phone, the analyst scores fit, the qualifier saves the lead.
 * Every matched author is saved to the CRM, with or without a contact (NEEDS_CONTACT can be re-enriched).
 */
export function linkedinHandlers(params: LiveParams): PipelineHandlers {
  const phone = phoneStage(params);
  return {
    phoneWorkers: phone.phoneWorkers,
    findPhone: phone.findPhone,
    async research(ctx, handOff) {
      const pool = new WorkerPool('researcher', researcherCount(params));
      const target = ctx.target ?? new LeadTarget(params.maxLeads);
      const seen = new Set<string>();
      const countries: (string | undefined)[] = params.countries.length ? params.countries : [undefined];
      let handed = 0;
      let processed = 0;
      updateAgent('researcher', { status: 'waiting', currentTask: 'Waiting for authors from the LinkedIn agent' });

      let quota: QuotaExceededError | null = null;
      discovery: for (let page = 1; page <= MAX_LINKEDIN_PAGES && !target.reached; page++) {
        let found = 0;
        for (const topic of params.topics) {
          for (const country of countries) {
            if (!(await target.waitForRoom(ctx.control))) break;
            const where = country ? ` in ${countryLabel(country) ?? country}` : '';
            updateAgent('linkedin', {
              status: 'running',
              currentTask: `Searching LinkedIn for “${topic}”${where} · ${target.accepted}/${target.goal} leads`,
              active: null,
            });
            await ctx.emit('linkedin', 'search_started', `Searching LinkedIn profiles for “${topic}”${where}${page > 1 ? ` (page ${page})` : ''}`, {
              data: { source: 'linkedin', topic, country, page },
            });
            let profiles;
            try {
              profiles = await newNicheProfiles(topic, country, page, seen);
            } catch (error) {
              if (isFatalError(error)) throw error;
              ctx.stats.errors += 1;
              await ctx.emit('linkedin', 'search_failed', `LinkedIn search failed: ${errorMessage(error)}`, { level: 'warn', data: { topic, country } });
              continue;
            }
            found += profiles.length;
            await ctx.emit('linkedin', 'search_results', `LinkedIn: ${profiles.length} new academic profiles for “${topic}”${where}`, {
              data: { source: 'linkedin', topic, profiles: profiles.slice(0, 10).map((p) => ({ name: p.name, headline: p.headline, url: p.url })) },
            });
            updateAgent('linkedin', { queued: profiles.slice(0, 12).map((p) => ({ id: p.url, label: truncate(`${p.name}${p.headline ? ` · ${p.headline}` : ''}`, 80) })) });

            for (const [i, profile] of profiles.entries()) {
              if (!(await target.waitForRoom(ctx.control))) break;
              updateAgent('linkedin', {
                status: 'running',
                currentTask: `Matching ${profile.name} to a publication record`,
                active: { id: profile.url, label: truncate(`${profile.name}${profile.headline ? ` · ${profile.headline}` : ''}`, 80) },
                queued: profiles.slice(i + 1, i + 13).map((p) => ({ id: p.url, label: truncate(p.name, 80) })),
              });
              let result;
              try {
                result = await prospectFromProfile(profile, topic, country, params.sinceDays);
              } catch (error) {
                if (isFatalError(error)) throw error;
                ctx.stats.errors += 1;
                if (error instanceof QuotaExceededError) {
                  // Every further profile would fail the same way: stop searching, finish the authors in hand.
                  quota = error;
                  break discovery;
                }
                await ctx.emit('linkedin', 'agent_error', `${profile.name}: ${errorMessage(error)}`, { level: 'warn', data: { url: profile.url } });
                continue;
              } finally {
                processed += 1;
                updateAgent('linkedin', { processed, active: null });
              }
              const p = result.prospect;
              if (!p) {
                await ctx.emit('linkedin', 'profile_skipped', `Skipped ${profile.name}: ${result.skipped}`, {
                  data: { name: profile.name, headline: profile.headline, url: profile.url, reason: result.skipped },
                });
                continue;
              }
              ctx.stats.discovered += 1;
              await ctx.emit('linkedin', 'profile_matched', `${p.author.name} matched: ${p.linkedin?.headline ?? 'LinkedIn profile'} · paper “${truncate(p.paper.title, 70)}”`, {
                level: 'success',
                data: { author: p.author.name, url: p.linkedin?.url, headline: p.linkedin?.headline, institution: p.author.institution, paper: p.paper.title, reasons: p.linkedin?.reasons },
              });

              const duplicate = await findDuplicate(p);
              if (duplicate) {
                ctx.stats.duplicates += 1;
                await ctx.emit('qualifier', 'duplicate_skipped', `Duplicate skipped before enrichment: ${p.author.name} (${duplicate.reason})`, {
                  level: 'warn',
                  leadId: duplicate.lead.id,
                  data: { author: p.author.name, matchedLeadId: duplicate.lead.id, reason: duplicate.reason, stage: 'before-enrichment' },
                });
                continue;
              }
              // Researchers enrich in parallel while the LinkedIn agent matches the next profile.
              target.start(p.key);
              handed += 1;
              await pool.run(p.author.name, `Picking up ${p.author.name}`, async (worker) => {
                await enrichOne(p, ctx, [], pool, worker, phone.mode);
                if (!pool.active || pool.active <= 1) updateAgent('researcher', { status: 'waiting', currentTask: 'Waiting for authors from the LinkedIn agent', active: null });
                handOff(p);
              });
            }
          }
        }
        if (found === 0) break; // the search index has nothing new for these niches
      }
      if (quota) {
        await ctx.emit(
          'linkedin',
          'source_quota',
          `OpenAlex daily limit used up (${quota.message.replace(/^.*?: /, '')}), so LinkedIn profiles cannot be matched to papers. ` +
            `Authors already found are still being finished. Add a free OPENALEX_API_KEY (openalex.org/settings/api) to server/.env for a 100x larger daily budget, or run with the Papers source.`,
          { level: 'error', data: { host: quota.host, until: quota.until.toISOString() } },
        );
      }
      await pool.drain();
      updateAgent('linkedin', { status: 'waiting', currentTask: quota ? 'Stopped: OpenAlex daily limit used up' : 'Done for this run', active: null, queued: [] });
      if (handed === 0 && !target.reached && !quota) {
        await ctx.emit('linkedin', 'no_results', 'No new LinkedIn authors with a matching publication record for these niches', { level: 'warn' });
      }
    },
    analyze: analyzeProspect,
    async draft(lead, ctx) {
      await writeDraft(lead, ctx);
    },
  };
}
