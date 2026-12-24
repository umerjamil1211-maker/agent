import { analyzeProspect } from '../agents/analyst.js';
import {
  attachProfile,
  candidateFromProfile,
  judgeProfiles,
  planLinkedInSearches,
  searchBusinessProfiles,
  type BusinessProfile,
  type JudgedProfile,
  type LinkedInSearchPlan,
} from '../agents/linkedin/prospector.js';
import { writeDraft } from '../agents/outreach.js';
import { config } from '../config.js';
import { updateAgent } from '../events/agents.js';
import { prisma } from '../lib/db.js';
import { countryLabel } from '../lib/linkedin.js';
import { errorMessage, normalizeText, truncate } from '../lib/util.js';
import type { PipelineHandlers } from './pipeline.js';
import { LeadTarget } from './target.js';
import { isFatalError } from './types.js';
import { businessPursuer, MAX_EMPTY_BATCHES, MAX_SEARCH_BATCHES } from './web.js';
import { WorkerPool } from './workers.js';
import { huntBusinessContact } from './contact-hunt.js';

/** Search rounds per niche + country (each round reaches different titles / result pages). */
const MAX_ROUNDS = 4;
/** Profiles the model judges in one call. */
const JUDGE_BATCH = 10;

export interface LinkedInWebParams {
  /** Niches the operator typed; the model plans the rest from the brand's website. */
  niches: string[];
  /** Market countries (ISO2); empty = worldwide. */
  countries: string[];
  /** The only countries the team takes leads from (ISO2); empty = no limit. */
  onlyCountries?: string[];
  maxLeads: number;
  researchers?: number;
  /** Phone & email hunter sub-agents (default PHONE_CONCURRENCY). */
  phoneHunters?: number;
}

/**
 * LinkedIn run for a service brand: the LinkedIn agent plans searches for the brand's buyers from
 * its website analysis, reads the public search index of LinkedIn profiles, keeps the decision makers
 * the model rates a good fit, and researchers find each one's company website and published contacts.
 * The analyst, qualifier and outreach agent then work as in every run.
 */
export function linkedinWebHandlers(params: LinkedInWebParams): PipelineHandlers {
  return {
    // Phone & email hunter sub-agents: every company whose own site lacks a phone or an email.
    phoneWorkers: Math.max(1, Math.min(10, params.phoneHunters ?? (config.PHONE_CONCURRENCY || 3))),
    async findPhone(p, ctx, worker) {
      await huntBusinessContact(p, ctx, worker);
    },
    async research(ctx, handOff) {
      const target = ctx.target ?? new LeadTarget(params.maxLeads);
      const researchers = new WorkerPool('researcher', Math.max(1, Math.min(10, params.researchers ?? config.RESEARCH_CONCURRENCY)));
      const judged = new Map<string, JudgedProfile>();
      const pursuer = businessPursuer(ctx, researchers, target, handOff, (p, c) => {
        const profile = judged.get(c.sourceUrl);
        if (profile) attachProfile(p, profile);
      }, params.onlyCountries);
      const seenProfiles = new Set<string>();
      const countries: (string | undefined)[] = params.countries.length ? params.countries : [undefined];
      updateAgent('phone', { status: 'waiting', currentTask: 'Waiting for companies whose own site lacks a phone or email' });
      updateAgent('scout', { status: 'idle', currentTask: 'Off for this run: the LinkedIn agent finds the leads' });
      updateAgent('researcher', { status: 'waiting', currentTask: 'Waiting for decision makers from the LinkedIn agent' });

      // 1. Plan the searches from what the brand sells and who buys it.
      if (!ctx.brand.summary && !ctx.brand.idealCustomers.length) {
        await ctx.emit(
          'linkedin',
          'plan_thin',
          `${ctx.brand.name}'s website has not been analysed yet, so the LinkedIn agent plans from the service names only. Run the Source strategist on Lead sources for sharper niches.`,
          { level: 'warn' },
        );
      }
      updateAgent('linkedin', { status: 'running', currentTask: `Reading ${ctx.brand.name}'s profile to plan LinkedIn searches`, active: null });
      let plans: LinkedInSearchPlan[];
      try {
        plans = await planLinkedInSearches(ctx.brand, params.niches);
      } catch (error) {
        if (isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('linkedin', 'plan_failed', `Could not plan LinkedIn searches: ${errorMessage(error)}`, { level: 'error' });
        plans = params.niches.map((niche) => ({ niche, roles: ['founder', 'owner', 'CEO', 'managing director'], why: 'Niche chosen by the team' }));
      }
      if (!plans.length) {
        updateAgent('linkedin', { status: 'waiting', currentTask: 'No searches planned', active: null });
        await ctx.emit('linkedin', 'no_results', 'No LinkedIn searches could be planned: type a few niches in Run settings or analyse the website on Lead sources', { level: 'warn' });
        return;
      }
      await ctx.emit(
        'linkedin',
        'plan_ready',
        `LinkedIn plan for ${ctx.brand.name}: ${plans.length} buyer niches · ${plans.slice(0, 4).map((p) => `${p.roles[0]} in ${p.niche}`).join(', ')}${plans.length > 4 ? '…' : ''}`,
        { level: 'success', data: { plans } },
      );

      // 2-4. Search, judge, hand each good fit to a researcher.
      let processed = 0;
      // The run keeps going until the target is met: when the searches run dry, the AI plans new niches.
      const usedNiches = plans.map((p) => p.niche);
      let emptyBatches = 0;
      for (let batchNo = 1; ; batchNo++) {
        const handedBefore = pursuer.handed();
        for (let round = 1; round <= MAX_ROUNDS && !target.reached; round++) {
          let fresh = 0;
          for (const plan of plans) {
            for (const country of countries) {
              if (!(await target.waitForRoom(ctx.control))) break;
              await ctx.control.checkpoint();
              const where = country ? ` in ${countryLabel(country) ?? country}` : '';
              updateAgent('linkedin', {
                status: 'running',
                currentTask: `Round ${round}: ${plan.roles[0]}s in ${plan.niche}${where} · ${target.accepted}/${target.goal} leads`,
                active: null,
              });
              let found: { query: string; profiles: BusinessProfile[] };
              try {
                found = await searchBusinessProfiles(plan, country, round);
              } catch (error) {
                if (isFatalError(error)) throw error;
                ctx.stats.errors += 1;
                await ctx.emit('linkedin', 'search_failed', `LinkedIn search failed: ${errorMessage(error)}`, { level: 'warn', data: { niche: plan.niche, country } });
                continue;
              }
              const profiles = await notYetSeen(found.profiles, seenProfiles, ctx.brand.id);
              fresh += profiles.length;
              await ctx.emit('linkedin', 'search_results', `${found.query}: ${profiles.length} new profile(s)`, {
                data: { source: 'linkedin', query: found.query, round, profiles: profiles.slice(0, 10).map((p) => ({ name: p.name, headline: p.headline, url: p.url })) },
              });
              if (!profiles.length) continue;
              updateAgent('linkedin', { queued: profiles.slice(0, 12).map((p) => ({ id: p.url, label: truncate(`${p.name}${p.headline ? ` · ${p.headline}` : ''}`, 80) })) });

              for (let i = 0; i < profiles.length && !target.reached; i += JUDGE_BATCH) {
                const batch = profiles.slice(i, i + JUDGE_BATCH);
                updateAgent('linkedin', { status: 'running', currentTask: `Rating ${batch.length} profiles in ${plan.niche} against ${ctx.brand.name}` });
                let good: JudgedProfile[];
                try {
                  good = await judgeProfiles(batch, ctx.brand);
                } catch (error) {
                  if (isFatalError(error)) throw error;
                  ctx.stats.errors += 1;
                  await ctx.emit('linkedin', 'agent_error', `Could not rate profiles: ${errorMessage(error)}`, { level: 'warn' });
                  continue;
                }
                processed += batch.length;
                updateAgent('linkedin', { processed, queued: [] });
                const kept = new Set(good.map((g) => g.url));
                const dropped = batch.filter((b) => !kept.has(b.url));
                if (dropped.length) {
                  await ctx.emit('linkedin', 'profiles_dropped', `Not a fit for ${ctx.brand.name}: ${dropped.slice(0, 5).map((d) => d.name).join(', ')}${dropped.length > 5 ? ` and ${dropped.length - 5} more` : ''}`, {
                    data: { profiles: dropped.map((d) => ({ name: d.name, headline: d.headline, url: d.url })) },
                  });
                }
                for (const profile of good) {
                  if (target.reached) break;
                  judged.set(profile.url, profile);
                  await ctx.emit('linkedin', 'profile_matched', `${profile.name} · ${profile.role ?? 'decision maker'} at ${profile.company} · fit ${profile.fit}: ${truncate(profile.reason, 110)}`, {
                    level: 'success',
                    data: { name: profile.name, company: profile.company, role: profile.role, url: profile.url, fit: profile.fit, reason: profile.reason },
                  });
                  await pursuer.pursue(candidateFromProfile(profile));
                }
              }
            }
          }
          if (fresh === 0) break; // the index has nothing new for these niches
        }
        updateAgent('linkedin', { status: 'waiting', currentTask: `Waiting for the team to finish checking the leads found · ${target.accepted}/${target.goal}`, active: null, queued: [] });
        await researchers.drain();
        await target.settled(ctx.control);
        if (target.reached || ctx.control.stopped) break;
        emptyBatches = pursuer.handed() > handedBefore ? 0 : emptyBatches + 1;
        if (emptyBatches >= MAX_EMPTY_BATCHES || batchNo >= MAX_SEARCH_BATCHES) break;
        await ctx.emit(
          'linkedin',
          'more_searches',
          `${target.accepted} of ${target.goal} leads so far: the searches ran dry, so the LinkedIn agent is planning new niches to reach the target`,
          { data: { accepted: target.accepted, target: target.goal, batch: batchNo + 1 } },
        );
        updateAgent('linkedin', { status: 'running', currentTask: `${target.accepted}/${target.goal} leads: planning new niches`, active: null });
        try {
          const done = new Set(usedNiches.map((n) => normalizeText(n)));
          plans = (await planLinkedInSearches(ctx.brand, [], usedNiches)).filter((p) => !done.has(normalizeText(p.niche)));
        } catch (error) {
          if (isFatalError(error)) throw error;
          ctx.stats.errors += 1;
          await ctx.emit('linkedin', 'plan_failed', `Could not plan new LinkedIn searches: ${errorMessage(error)}`, { level: 'warn' });
          break;
        }
        if (!plans.length) break;
        usedNiches.push(...plans.map((p) => p.niche));
        await ctx.emit('linkedin', 'plan_ready', `New LinkedIn niches: ${plans.slice(0, 4).map((p) => `${p.roles[0]} in ${p.niche}`).join(', ')}${plans.length > 4 ? '…' : ''}`, {
          level: 'success',
          data: { plans },
        });
      }

      updateAgent('linkedin', { status: 'waiting', currentTask: 'Done for this run', active: null, queued: [] });
      await researchers.drain();
      if (pursuer.handed() === 0 && !target.reached) {
        await ctx.emit('linkedin', 'no_results', 'No new decision makers with a published company email or phone this time: try other niches or more countries', { level: 'warn' });
      }
    },
    analyze: analyzeProspect,
    async draft(lead, ctx) {
      await writeDraft(lead, ctx);
    },
  };
}

/** Drop profiles already seen this run or already a lead of this brand. */
async function notYetSeen(profiles: BusinessProfile[], seen: Set<string>, brandId: string): Promise<BusinessProfile[]> {
  const fresh = profiles.filter((p) => !seen.has(p.url));
  fresh.forEach((p) => seen.add(p.url));
  if (!fresh.length) return [];
  const known = await prisma.lead.findMany({ where: { brandId, linkedinUrl: { in: fresh.map((p) => p.url) } }, select: { linkedinUrl: true } });
  const knownSet = new Set(known.map((k) => k.linkedinUrl));
  return fresh.filter((p) => !knownSet.has(p.url));
}
