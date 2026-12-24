import { randomUUID } from 'node:crypto';
import { analyzeProspect } from '../agents/analyst.js';
import { attachPost, type JudgedPost } from '../agents/social-posts.js';
import { alignSearches, guardRules } from '../agents/search-guard.js';
import { freshYears, planMoreWebSearches } from '../agents/strategist.js';
import { prisma } from '../lib/db.js';
import { writeDraft } from '../agents/outreach.js';
import { findDuplicate } from '../agents/qualifier.js';
import {
  contactsFromSite,
  findCompanySite,
  hostname,
  localizedQueries,
  readableResult,
  readWebPage,
  spotCandidates,
  type WebCandidate,
} from '../agents/web-hunter.js';
import { config } from '../config.js';
import { updateAgent } from '../events/agents.js';
import { normalizePhone, verifyMx } from '../lib/contact.js';
import { anyCountryName, isoCountry } from '../lib/regions.js';
import { searchWeb } from '../lib/search.js';
import { errorMessage, normalizeName, truncate } from '../lib/util.js';
import { StopSignal } from './control.js';
import type { PipelineHandlers } from './pipeline.js';
import { huntSourceLinks } from './source-links.js';
import { LeadTarget } from './target.js';
import { isFatalError, type Prospect, type RunContext } from './types.js';
import { WorkerPool } from './workers.js';
import { huntBusinessContact } from './contact-hunt.js';

/** Result pages per search (Serper / SearXNG) a run may read while looking for its target. */
const MAX_SEARCH_PAGES = 3;
const RESULTS_PER_SEARCH = 10;
/**
 * A run short of its target asks the AI for new searches, again and again. It ends early only when
 * this many new batches in a row found no new business with an email or phone, or after the cap.
 */
export const MAX_EMPTY_BATCHES = 5;
export const MAX_SEARCH_BATCHES = 40;

export interface WebParams {
  /** The web searches the Source strategist planned (and the operator applied). */
  queries: string[];
  /** Market countries (ISO2); empty = run each search as written. */
  countries: string[];
  /** The only countries the team takes leads from (ISO2); empty = no limit. */
  onlyCountries?: string[];
  maxLeads: number;
  researchers?: number;
  /** Lead scout sub-agents for this run (default SCOUT_CONCURRENCY). */
  scouts?: number;
  /** Phone & email hunter sub-agents (default PHONE_CONCURRENCY). */
  phoneHunters?: number;
}

export function prospectFromCandidate(c: WebCandidate): Prospect {
  return {
    key: randomUUID(),
    leadType: 'business',
    website: c.website,
    jobTitle: c.role,
    author: {
      name: c.person ?? c.company,
      institution: c.company,
      institutionDomain: c.website ? hostname(c.website) : undefined,
      country: c.country,
      correspondingConfirmed: false,
    },
    paper: { title: c.signal, source: 'web', topics: [] },
    isBookAuthor: false,
    sources: [{ url: c.sourceUrl, type: 'SEARCH', title: c.sourceTitle }],
    enrichAttempts: 1,
    ...(c.query ? { sourceQuery: c.query } : {}),
  };
}

/** Find the company's website and the email / phone it prints. Contacts the source page printed count too. */
export async function researchBusiness(p: Prospect, ctx: RunContext, worker: string, candidate?: WebCandidate, socialOnly = false): Promise<void> {
  const company = p.author.institution ?? p.author.name;
  const w = { worker };
  // A contact printed next to the company on the page it was found on.
  if (candidate?.email && !p.email) {
    p.email = { value: candidate.email, raw: candidate.email, method: 'text', sourceUrl: candidate.sourceUrl, sourceType: 'WEB_PAGE', isGeneric: false, verified: false, domainMismatch: false };
  }
  if (candidate?.phone && !p.phone) {
    const n = normalizePhone(candidate.phone, p.author.country);
    if (n?.valid) p.phone = { value: n.e164, raw: candidate.phone, sourceUrl: candidate.sourceUrl, sourceType: 'WEB_PAGE', isGeneric: false };
  }

  let website = p.website;
  if (socialOnly) {
    // The brand switched web search off: no website search, no website visit, only what the post or page printed.
    await ctx.emit('researcher', 'post_contacts', `${company}: web search is off for this brand, so only the email / phone printed on the social post or page is used`, { data: { company, ...w } });
    website = undefined;
  } else if (!website && candidate?.noSiteSearch) {
    await ctx.emit('researcher', 'post_contacts', `${company}: a person's post, so only the email / phone printed in it is used`, { data: { company, ...w } });
  } else if (!website) {
    await ctx.emit('researcher', 'site_search', `Looking for the website of ${company}`, { data: { company, ...w } });
    const found = await findCompanySite({ company, country: p.author.country, signal: '', sourceUrl: '', sourceTitle: '' });
    if (found) {
      website = found.url;
      p.website = website;
      p.author.institutionDomain = hostname(website);
      if (found.query) p.sources.push({ url: website, type: 'SEARCH', title: `Search: ${found.query}` });
    }
  }
  if (!website && (candidate?.noSiteSearch || socialOnly)) {
    // Nothing to read: the post's own contacts are all there is.
  } else if (!website) {
    await ctx.emit('researcher', 'site_not_found', `${company}: no website of its own found`, { level: 'warn', data: { company, ...w } });
  } else {
    await ctx.emit('researcher', 'site_found', `${company}: reading ${hostname(website)}`, { data: { company, website, ...w } });
    const site = await contactsFromSite(website, p.author.country, async (url) => {
      await ctx.emit('researcher', 'page_fetched', `Read ${truncate(url, 90)}`, { data: { url, ...w } });
    });
    p.sources.push(...site.pages);
    if (site.about) p.siteAbout = site.about;
    const emails = [...(p.email ? [p.email] : []), ...site.emails.filter((e) => e.value !== p.email?.value)].slice(0, 3);
    const phones = [...(p.phone ? [p.phone] : []), ...site.phones.filter((ph) => ph.value !== p.phone?.value)].slice(0, 3);
    if (emails.length) {
      p.emails = emails;
      p.email = emails.find((e) => e.verified) ?? emails[0];
    }
    if (phones.length) {
      p.phones = phones;
      p.phone = phones[0];
    }
    for (const e of site.emails) await ctx.emit('researcher', 'email_found', `${company}: email ${e.value}`, { level: 'success', data: { email: e.value, sourceUrl: e.sourceUrl, ...w } });
    for (const ph of site.phones) await ctx.emit('researcher', 'phone_found', `${company}: phone ${ph.raw}`, { level: 'success', data: { phone: ph.value, sourceUrl: ph.sourceUrl, ...w } });
  }
  if (p.email && !p.email.verified && p.email.sourceType === 'WEB_PAGE') {
    p.email.verified = await verifyMx(p.email.value).catch(() => false);
  }
  ctx.stats.enriched += 1;
  if (p.email) ctx.stats.withEmail += 1;
  if (p.phone) ctx.stats.withPhone += 1;
}

/** The country's name when a lead is known to be outside the allowed countries; undefined when it may be kept. */
export function outsideCountries(country: string | undefined | null, only: readonly string[]): string | undefined {
  if (!only.length || !country) return undefined;
  const code = isoCountry(country);
  // Not a country we can place: never a reason to skip a lead.
  if (!code) return undefined;
  return only.includes(code) ? undefined : (anyCountryName(code) ?? code);
}

/**
 * The country of the lead's phones when every number found is outside the allowed countries (and
 * there is at least one); fills in the lead's country from its phone when it had none.
 */
export function phonesOutside(p: Prospect, only: readonly string[]): string | undefined {
  const numbers = [...(p.phones ?? []), ...(p.phone ? [p.phone] : [])];
  const countries = [...new Set(numbers.map((ph) => normalizePhone(ph.value)?.country).filter((c): c is NonNullable<typeof c> => Boolean(c)))];
  if (!p.author.country && countries.length === 1) p.author.country = countries[0];
  if (!only.length || !countries.length) return undefined;
  if (countries.some((c) => only.includes(c))) return undefined;
  return outsideCountries(countries[0], only);
}

/**
 * Hands each spotted business to a researcher: dedupes it (within the run and against the CRM), finds
 * its website and published contacts, and passes it on only when it has an email or phone.
 * `prepare` adds what the finder knows beyond the candidate (the LinkedIn agent adds the profile).
 */
export function businessPursuer(
  ctx: RunContext,
  researchers: WorkerPool,
  target: LeadTarget,
  handOff: (p: Prospect) => void,
  prepare?: (p: Prospect, candidate: WebCandidate) => void,
  onlyCountries: readonly string[] = [],
  /** Web search is off for the brand: keep to the contacts the source printed. */
  socialOnly = false,
) {
  const seen = new Set<string>();
  let handed = 0;
  const leadKey = (c: WebCandidate) => (c.website ? hostname(c.website) : c.noSiteSearch ? c.sourceUrl : normalizeName(c.company));

  const pursue = async (candidate: WebCandidate) => {
    const key = leadKey(candidate);
    if (seen.has(key)) return;
    seen.add(key);
    const elsewhere = outsideCountries(candidate.country, onlyCountries);
    if (elsewhere) {
      ctx.stats.discovered += 1;
      ctx.stats.rejected += 1;
      await ctx.emit('qualifier', 'country_skipped', `Skipped ${candidate.company}: it is in ${elsewhere}, outside ${ctx.brand.name}'s countries`, {
        level: 'warn',
        data: { company: candidate.company, country: candidate.country, stage: 'spotted' },
      });
      return;
    }
    if (!(await target.waitForRoom(ctx.control))) return;
    const p = prospectFromCandidate(candidate);
    prepare?.(p, candidate);
    ctx.stats.discovered += 1;
    const duplicate = await findDuplicate(p, undefined, ctx.brand.id);
    if (duplicate) {
      ctx.stats.duplicates += 1;
      await ctx.emit('qualifier', 'duplicate_skipped', `Duplicate skipped: ${candidate.person ? `${candidate.person}, ` : ''}${candidate.company} (${duplicate.reason})`, {
        level: 'warn',
        leadId: duplicate.lead.id,
        data: { company: candidate.company, reason: duplicate.reason, stage: 'before-enrichment' },
      });
      return;
    }
    await researchers.run(candidate.company, `Finding the contacts of ${candidate.company}`, async (worker) => {
      if (target.reached) return;
      updateAgent('researcher', { status: 'running', currentTask: `${researchers.active} of ${researchers.size} researchers working · latest: ${candidate.company}` });
      try {
        await researchBusiness(p, ctx, worker, candidate, socialOnly);
      } catch (error) {
        if (error instanceof StopSignal || isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('researcher', 'agent_error', `${candidate.company}: ${errorMessage(error)}`, { level: 'error', data: { worker } });
        return;
      }
      // The phone numbers tell where the business really is: one that only has numbers abroad is skipped.
      const phoneElsewhere = phonesOutside(p, onlyCountries);
      if (phoneElsewhere) {
        ctx.stats.rejected += 1;
        await ctx.emit('qualifier', 'country_skipped', `Skipped ${candidate.company}: its phone is in ${phoneElsewhere}, outside ${ctx.brand.name}'s countries`, {
          level: 'warn',
          data: { company: candidate.company, phone: p.phone?.value, stage: 'researched', worker },
        });
        return;
      }
      if (!p.email && !p.phone && candidate.keepWithoutContact) {
        await ctx.emit('researcher', 'post_lead_kept', `${candidate.company}: no email or phone, kept as a lead to answer on the post`, { data: { company: candidate.company, url: candidate.sourceUrl, worker } });
      } else if (!p.email && !p.phone && socialOnly) {
        ctx.stats.noContact += 1;
        await ctx.emit('researcher', 'no_contact_skipped', `Skipped ${candidate.company}: no published email or phone`, { level: 'warn', data: { worker } });
        return;
      } else if (!p.email && !p.phone) {
        // Not skipped yet: the Phone & email hunter searches the web for them.
        p.huntContact = true;
        await ctx.emit('researcher', 'contact_hunt_queued', `${candidate.company}: its site prints no email or phone, handed to the phone & email hunter`, { data: { company: candidate.company, worker } });
      }
      target.start(p.key);
      handOff(p);
      handed += 1;
    });
  };

  return { pursue, handed: () => handed };
}

/**
 * Web lead run: Lead scout sub-agents run the planned searches and read each result page with the
 * model; researcher sub-agents find each spotted business's website and contacts in parallel; the
 * analyst, qualifier and outreach agent then work as in every run.
 */
export function webHandlers(params: WebParams, seeds?: Prospect[]): PipelineHandlers {
  return {
    // Phone & email hunter sub-agents: every business whose own site lacks a phone or an email.
    phoneWorkers: Math.max(1, Math.min(10, params.phoneHunters ?? (config.PHONE_CONCURRENCY || 3))),
    async findPhone(p, ctx, worker) {
      await huntBusinessContact(p, ctx, worker);
    },
    async research(ctx, handOff) {
      const researchers = new WorkerPool('researcher', Math.max(1, Math.min(10, params.researchers ?? config.RESEARCH_CONCURRENCY)));
      if (seeds) {
        for (const p of seeds) {
          await researchers.run(p.author.name, `Re-checking ${p.author.institution ?? p.author.name}`, async (worker) => {
            await researchBusiness(p, ctx, worker);
            handOff(p);
          });
        }
        await researchers.drain();
        return;
      }

      const target = ctx.target ?? new LeadTarget(params.maxLeads);
      const scouts = new WorkerPool('scout', Math.max(1, Math.min(10, params.scouts ?? config.SCOUT_CONCURRENCY)));
      const ownHost = hostname(ctx.brand.websiteUrl);
      const seenPages = new Set<string>();
      const strict = Boolean(params.onlyCountries?.length);
      // Leads only from the team's links ("only on this link"): no AI-planned search runs at all.
      const linksOnly = ctx.brand.linksOnly;
      // The search guard: every planned search must follow the team's instructions before it runs.
      const planned = linksOnly ? [] : await guardSearches(ctx, params.queries, params.onlyCountries?.length ? params.onlyCountries : params.countries);
      const searches = planned.flatMap((q) => localizedQueries(q, params.countries, strict));

      // The links the team gave come first: the scouts look on those sites before the planned searches.
      const linkPosts = new Map<string, JudgedPost>();
      const pursuer = businessPursuer(
        ctx,
        researchers,
        target,
        handOff,
        (p, c) => {
          const post = linkPosts.get(c.sourceUrl);
          if (post) attachPost(p, post);
        },
        params.onlyCountries,
      );
      const pursue = pursuer.pursue;
      const fromLinks = ctx.brand.sourceLinks.length;
      if (linksOnly) {
        updateAgent('phone', { status: 'waiting', currentTask: 'Waiting for leads from your links that lack a phone or email' });
        await ctx.emit('scout', 'links_only', `Only your ${fromLinks} link(s) are searched, as ${ctx.brand.name}'s instructions say: no other web searches. Each link is read page after page.`, {
          data: { links: ctx.brand.sourceLinks },
        });
      }
      if (fromLinks) {
        const result = await huntSourceLinks(ctx, { scouts, target, pursue, posts: linkPosts, only: linksOnly });
        if (linksOnly) {
          await researchers.drain();
          await target.settled(ctx.control);
          if (!result.usable) {
            throw new Error(`None of ${ctx.brand.name}'s links could be used (${result.broken.join('; ')}). The instructions say to search only these links, so nothing else was searched: fix the links under Edit brand.`);
          }
          return;
        }
        if (target.reached) {
          await researchers.drain();
          return;
        }
      }
      if (!searches.length) {
        await ctx.emit(
          'scout',
          'no_results',
          `Every planned search names a place outside ${ctx.brand.name}'s countries (${params.countries.map((c) => anyCountryName(c) ?? c).join(', ')}): press “Analyse again” on Lead sources so the AI writes searches for these countries`,
          { level: fromLinks ? 'warn' : 'error' },
        );
        await researchers.drain();
        return;
      }
      let quiet = true;

      await ctx.emit(
        'system',
        'team_ready',
        `Team for ${ctx.brand.name}: ${scouts.size} scouts on ${searches.length} web searches, ${researchers.size} researchers, ${config.ANALYST_CONCURRENCY} analysts, ${config.OUTREACH_CONCURRENCY} writers`,
        { data: { scouts: scouts.size, researchers: researchers.size, searches: searches.length } },
      );
      updateAgent('phone', { status: 'waiting', currentTask: 'Waiting for businesses whose own site lacks a phone or email' });


      /** One search: read every result page and hand each business spotted on it to the researchers. */
      const runSearch = async (search: { query: string; country?: string; base: string }, page: number, worker: string) => {
        await ctx.emit('scout', 'search_started', `Searching “${search.query}”${page > 1 ? ` (page ${page})` : ''}`, { data: { query: search.query, page, worker } });
        let results;
        try {
          results = await searchWeb(search.query, { max: RESULTS_PER_SEARCH, page, recent: true });
        } catch (error) {
          if (isFatalError(error)) throw error;
          ctx.stats.errors += 1;
          await ctx.emit('scout', 'search_failed', `Search failed: ${errorMessage(error)}`, { level: 'warn', data: { query: search.query, worker } });
          return 0;
        }
        const readable = results.filter((r) => readableResult(r, ownHost) && !seenPages.has(r.url));
        await ctx.emit('scout', 'search_results', `“${truncate(search.query, 60)}”: ${readable.length} pages to read`, {
          data: { query: search.query, results: readable.slice(0, 10).map((r) => ({ title: r.title, url: r.url })), worker },
        });
        let spotted = 0;
        for (const result of readable) {
          if (target.reached || ctx.control.stopped) break;
          await ctx.control.checkpoint();
          seenPages.add(result.url);
          const pageData = await readWebPage(result.url).catch(() => null);
          if (!pageData || pageData.text.length < 200) continue;
          await ctx.emit('scout', 'page_fetched', `Reading “${truncate(pageData.title, 70)}”`, { data: { url: pageData.url, worker } });
          let candidates: WebCandidate[] = [];
          try {
            candidates = await spotCandidates(pageData, ctx.brand);
          } catch (error) {
            if (isFatalError(error)) throw error;
            ctx.stats.errors += 1;
            await ctx.emit('scout', 'agent_error', `Could not read leads from ${hostname(pageData.url)}: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
            continue;
          }
          for (const c of candidates) {
            c.country ??= search.country;
            c.query = search.base;
          }
          if (candidates.length) {
            spotted += candidates.length;
            await ctx.emit('scout', 'leads_spotted', `${candidates.length} possible customer(s) on ${hostname(pageData.url)}: ${candidates.slice(0, 4).map((c) => c.company).join(', ')}`, {
              level: 'success',
              data: { url: pageData.url, companies: candidates.map((c) => ({ company: c.company, signal: c.signal })), worker },
            });
          }
          for (const c of candidates) {
            if (target.reached) break;
            await pursue(c);
          }
        }
        return spotted;
      };

      /** One batch of searches, page after page, until they have nothing new or the target is met. */
      const runBatch = async (batch: typeof searches, batchNo: number) => {
        for (let page = 1; page <= MAX_SEARCH_PAGES && !target.reached; page++) {
          let spottedThisPage = 0;
          updateAgent('scout', {
            status: 'running',
            currentTask: `${batchNo > 1 ? `New searches ${batchNo}, ` : ''}round ${page}: ${batch.length} searches, ${scouts.size} at a time · ${target.accepted}/${target.goal} leads`,
            queued: batch.slice(0, 12).map((s, i) => ({ id: `${batchNo}-${page}-${i}`, label: truncate(s.query, 80) })),
          });
          for (const search of batch) {
            if (!(await target.waitForRoom(ctx.control))) break;
            await scouts.run(search.query, `Searching “${truncate(search.query, 60)}”`, async (worker) => {
              spottedThisPage += await runSearch(search, page, worker);
            });
          }
          await scouts.drain();
          if (spottedThisPage > 0) quiet = false;
          // Page 1 may only repeat pages read earlier in the run: page 2 still gets a look.
          if (spottedThisPage === 0 && page >= 2) break;
        }
      };

      // The run keeps going until the target is met: when the searches run dry, the AI plans new ones.
      const used = [...planned];
      const marketCountries = params.onlyCountries?.length ? params.onlyCountries : params.countries;
      let batch = searches;
      let emptyBatches = 0;
      for (let batchNo = 1; ; batchNo++) {
        const handedBefore = pursuer.handed();
        await runBatch(batch, batchNo);
        // Wait for the researchers and the later agents, so the count is final before deciding.
        updateAgent('scout', { status: 'waiting', currentTask: `Waiting for the team to finish checking the leads found · ${target.accepted}/${target.goal}`, active: null, queued: [] });
        await researchers.drain();
        await target.settled(ctx.control);
        if (target.reached || ctx.control.stopped) break;
        emptyBatches = pursuer.handed() > handedBefore ? 0 : emptyBatches + 1;
        if (emptyBatches >= MAX_EMPTY_BATCHES || batchNo >= MAX_SEARCH_BATCHES) break;

        updateAgent('scout', { status: 'running', currentTask: `${target.accepted}/${target.goal} leads: planning new searches`, active: null, queued: [] });
        await ctx.emit(
          'scout',
          'more_searches',
          `${target.accepted} of ${target.goal} qualified leads so far: the searches ran dry, so the AI is planning new ones to reach the target`,
          { data: { accepted: target.accepted, target: target.goal, batch: batchNo + 1 } },
        );
        let more: string[];
        try {
          more = await planMoreWebSearches(ctx.brand, used, marketCountries);
          more = await guardSearches(ctx, more, marketCountries);
        } catch (error) {
          if (isFatalError(error)) throw error;
          ctx.stats.errors += 1;
          await ctx.emit('scout', 'plan_failed', `Could not plan new searches: ${errorMessage(error)}`, { level: 'warn' });
          break;
        }
        const done = new Set(used.map((q) => q.toLowerCase()));
        more = more.filter((q) => !done.has(q.toLowerCase()));
        if (!more.length) break;
        used.push(...more);
        batch = more.flatMap((q) => localizedQueries(q, params.countries, strict));
        if (!batch.length) break;
        await ctx.emit('scout', 'plan_ready', `${more.length} new searches: “${more.slice(0, 4).join('”, “')}”${more.length > 4 ? ` and ${more.length - 4} more` : ''}`, {
          level: 'success',
          data: { queries: more },
        });
      }
      updateAgent('scout', { status: 'waiting', currentTask: 'Done for this run', active: null, queued: [] });
      await researchers.drain();
      if (pursuer.handed() === 0 && !target.reached) {
        await ctx.emit(
          'scout',
          'no_results',
          quiet ? 'The planned searches found no possible customers: analyse the website again or edit the searches on Lead sources' : 'No new businesses with a published email or phone this time',
          { level: 'warn' },
        );
      }
    },
    analyze: analyzeProspect,
    async draft(lead, ctx) {
      await writeDraft(lead, ctx);
    },
  };
}

/**
 * Holds the run's searches to the team's instructions. Searches that do not follow them are replaced,
 * and the brand's plan in use is updated too, so Lead sources shows what is really searched.
 */
async function guardSearches(ctx: RunContext, queries: string[], countries: readonly string[]): Promise<string[]> {
  if (!queries.length || !guardRules(ctx.brand)) return queries;
  updateAgent('scout', { status: 'running', currentTask: `Checking the ${queries.length} planned searches against ${ctx.brand.name}'s instructions` });
  await ctx.emit('scout', 'search_guard', `Checking the ${queries.length} planned searches against the team's instructions`);
  let result;
  try {
    result = await alignSearches(ctx.brand, queries, countries);
  } catch (error) {
    if (isFatalError(error)) throw error;
    ctx.stats.errors += 1;
    await ctx.emit('scout', 'search_guard_failed', `Could not check the searches against the instructions (${errorMessage(error)}): running the plan as it is`, { level: 'warn' });
    return queries;
  }
  if (!result.dropped.length && !result.added.length) {
    await ctx.emit('scout', 'search_guard', `All ${queries.length} planned searches follow the team's instructions`, { level: 'success' });
    return queries;
  }
  await ctx.emit(
    'scout',
    'search_guard',
    `${result.dropped.length} planned search(es) did not follow the team's instructions and were replaced: now searching “${result.added.slice(0, 4).join('”, “')}”${result.added.length > 4 ? ` and ${result.added.length - 4} more` : ''}`,
    { level: 'warn', data: { dropped: result.dropped, added: result.added } },
  );
  const strategy = await prisma.sourceStrategy.findUnique({ where: { id: ctx.brand.id }, select: { applied: true, appliedQueries: true } });
  if (strategy?.applied) {
    const inUse = new Set(strategy.appliedQueries.map((q) => q.toLowerCase()));
    // Only when this run used the plan in use (not searches typed for this run alone).
    if (queries.every((q) => inUse.has(q.toLowerCase()) || [...inUse].some((u) => freshYears(u).toLowerCase() === q.toLowerCase()))) {
      await prisma.sourceStrategy.update({ where: { id: ctx.brand.id }, data: { appliedQueries: result.queries } });
    }
  }
  return result.queries;
}
