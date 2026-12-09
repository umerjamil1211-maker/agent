import { analyzeProspect } from '../agents/analyst.js';
import { writeDraft } from '../agents/outreach.js';
import { findDuplicate } from '../agents/qualifier.js';
import { discoverTopic } from '../agents/researcher/discovery.js';
import { enrichProspect } from '../agents/researcher/enrich.js';
import { updateAgent } from '../events/agents.js';
import { errorMessage, truncate } from '../lib/util.js';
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

async function enrichOne(p: Prospect, ctx: RunContext, rest: Prospect[]): Promise<void> {
  updateAgent('researcher', {
    status: 'running',
    currentTask: `Finding published contacts for ${p.author.name}`,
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
            await enrichOne(p, ctx, found.slice(i + 1));
            if (!p.email && !p.phone) {
              ctx.stats.noContact += 1;
              await ctx.emit('researcher', 'no_contact_skipped', `Skipped ${p.author.name}: no published email or phone found`, {
                level: 'warn',
                data: { author: p.author.name },
              });
              continue;
            }
            target.start(p.key);
            handOff(p);
            handed += 1;
          }
        }
        if (newAuthors === 0) break; // every source is exhausted for these topics and dates
      }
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
