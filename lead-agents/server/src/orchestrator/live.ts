import { analyzeProspect } from '../agents/analyst.js';
import { writeDraft } from '../agents/outreach.js';
import { findDuplicate, recentlyNoContact, rememberNoContact } from '../agents/qualifier.js';
import { discoverTopic } from '../agents/researcher/discovery.js';
import { enrichProspect } from '../agents/researcher/enrich.js';
import { newNicheProfiles, prospectFromProfile } from '../agents/linkedin/scout.js';
import { countryLabel } from '../lib/linkedin.js';
import { updateAgent } from '../events/agents.js';
import { config } from '../config.js';
import { errorMessage, TaskPool, truncate } from '../lib/util.js';
import { StopSignal } from './control.js';
import type { PipelineHandlers } from './pipeline.js';
import { LeadTarget } from './target.js';
import { isFatalError, prospectLabel, type Prospect, type RunContext } from './types.js';

/** How many result pages per topic a run may read while looking for its lead target. */
const MAX_DISCOVERY_PAGES = 4;

export interface LiveParams {
  topics: string[];
  countries: string[];
  maxLeads: number;
  sinceDays: number;
}

export async function enrichOne(p: Prospect, ctx: RunContext, rest: Prospect[], parallel = 1): Promise<void> {
  updateAgent('researcher', {
    status: 'running',
    currentTask: parallel > 1 ? `Finding published contacts for ${parallel} authors in parallel (latest: ${p.author.name})` : `Finding published contacts for ${p.author.name}`,
    active: { id: p.key, label: truncate(prospectLabel(p), 80) },
    queued: rest.slice(0, 12).map((r) => ({ id: r.key, label: truncate(prospectLabel(r), 80) })),
  });
  try {
    await enrichProspect(p, ctx);
  } catch (error) {
    if (error instanceof StopSignal || isFatalError(error)) throw error;
    ctx.stats.errors += 1;
    await ctx.emit('researcher', 'agent_error', `Enrichment for ${p.author.name} stopped early: ${errorMessage(error)}`, {
      level: 'error',
      data: { author: p.author.name },
    });
  }
  ctx.stats.enriched += 1;
  if (p.email) ctx.stats.withEmail += 1;
  if (p.phone) ctx.stats.withPhone += 1;
}

export function liveHandlers(params: LiveParams, seeds?: Prospect[]): PipelineHandlers {
  return {
    async research(ctx, handOff) {
      if (seeds) {
        for (const [i, p] of seeds.entries()) {
          await ctx.control.checkpoint();
          await ctx.emit('researcher', 'reenrich_started', `Re-enriching ${p.author.name} (attempt ${p.enrichAttempts})`, {
            leadId: p.existingLeadId,
            data: { missing: { email: !p.email, phone: !p.phone } },
          });
          await enrichOne(p, ctx, seeds.slice(i + 1));
          handOff(p);
        }
        return;
      }

      // Keep discovering (topic by topic, page by page) until `maxLeads` qualified leads exist,
      // each with a published email or phone. Authors with neither are skipped, not saved.
      const target = ctx.target ?? new LeadTarget(params.maxLeads);
      const seen = new Set<string>();
      const perSource = Math.min(25, Math.max(10, params.maxLeads));
      let handed = 0;
      // Authors are enriched in parallel (RESEARCH_CONCURRENCY at a time): each one mostly waits on slow
      // searches and pages, so several at once is what makes a run fast. The next topic is searched
      // while earlier authors are still being enriched.
      const pool = new TaskPool(config.RESEARCH_CONCURRENCY);
      for (let page = 1; page <= MAX_DISCOVERY_PAGES && !target.reached; page++) {
        let newAuthors = 0;
        for (const topic of params.topics) {
          if (!(await target.waitForRoom(ctx.control))) break;
          updateAgent('researcher', {
            status: 'running',
            currentTask: `Searching OpenAlex, Crossref and PubMed for “${topic}” · ${target.accepted}/${target.goal} leads`,
            active: null,
          });
          const found = await discoverTopic(
            topic,
            { topics: params.topics, countries: params.countries, sinceDays: params.sinceDays, perSource, page },
            ctx,
            seen,
          );
          ctx.stats.discovered += found.length;
          // Confirmed corresponding authors first: their email is usually printed on the paper or in PubMed.
          found.sort((a, b) => Number(b.author.correspondingConfirmed) - Number(a.author.correspondingConfirmed));
          newAuthors += found.length;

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
            if (await recentlyNoContact(p)) {
              ctx.stats.noContact += 1;
              await ctx.emit('researcher', 'no_contact_known', `Skipped ${p.author.name}: searched in an earlier run, no published email or phone`, {
                data: { author: p.author.name },
              });
              continue;
            }
            await pool.run(async () => {
              if (target.reached) return;
              await enrichOne(p, ctx, found.slice(i + 1), pool.active);
              if (!p.email && !p.phone) {
                ctx.stats.noContact += 1;
                // Not after a cut-short search (target reached or run stopping): that author was not fully searched.
                if (!target.reached && !ctx.control.stopped) await rememberNoContact(p);
                await ctx.emit('researcher', 'no_contact_skipped', `Skipped ${p.author.name}: no published email or phone found`, {
                  level: 'warn',
                  data: { author: p.author.name },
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
        if (newAuthors === 0) break; // every source is exhausted for these topics and dates
      }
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
  return {
    async research(ctx, handOff) {
      const target = ctx.target ?? new LeadTarget(params.maxLeads);
      const seen = new Set<string>();
      const countries: (string | undefined)[] = params.countries.length ? params.countries : [undefined];
      let handed = 0;
      let processed = 0;
      updateAgent('researcher', { status: 'waiting', currentTask: 'Waiting for authors from the LinkedIn agent' });

      for (let page = 1; page <= MAX_LINKEDIN_PAGES && !target.reached; page++) {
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
              await enrichOne(p, ctx, []);
              updateAgent('researcher', { status: 'waiting', currentTask: 'Waiting for authors from the LinkedIn agent', active: null });
              target.start(p.key);
              handOff(p);
              handed += 1;
            }
          }
        }
        if (found === 0) break; // the search index has nothing new for these niches
      }
      updateAgent('linkedin', { status: 'waiting', currentTask: 'Done for this run', active: null, queued: [] });
      if (handed === 0 && !target.reached) {
        await ctx.emit('linkedin', 'no_results', 'No new LinkedIn authors with a matching publication record for these niches', { level: 'warn' });
      }
    },
    analyze: analyzeProspect,
    async draft(lead, ctx) {
      await writeDraft(lead, ctx);
    },
  };
}
