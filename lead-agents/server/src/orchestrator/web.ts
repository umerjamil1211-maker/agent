import { randomUUID } from 'node:crypto';
import { analyzeProspect } from '../agents/analyst.js';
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
import { searchWeb } from '../lib/search.js';
import { errorMessage, normalizeName, truncate } from '../lib/util.js';
import { StopSignal } from './control.js';
import type { PipelineHandlers } from './pipeline.js';
import { LeadTarget } from './target.js';
import { isFatalError, type Prospect, type RunContext } from './types.js';
import { WorkerPool } from './workers.js';

/** Result pages per search (Serper / SearXNG) a run may read while looking for its target. */
const MAX_SEARCH_PAGES = 3;
const RESULTS_PER_SEARCH = 10;

export interface WebParams {
  /** The web searches the Source strategist planned (and the operator applied). */
  queries: string[];
  /** Market countries (ISO2); empty = run each search as written. */
  countries: string[];
  maxLeads: number;
  researchers?: number;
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
export async function researchBusiness(p: Prospect, ctx: RunContext, worker: string, candidate?: WebCandidate): Promise<void> {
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
  if (!website) {
    await ctx.emit('researcher', 'site_search', `Looking for the website of ${company}`, { data: { company, ...w } });
    const found = await findCompanySite({ company, country: p.author.country, signal: '', sourceUrl: '', sourceTitle: '' });
    if (found) {
      website = found.url;
      p.website = website;
      p.author.institutionDomain = hostname(website);
      if (found.query) p.sources.push({ url: website, type: 'SEARCH', title: `Search: ${found.query}` });
    }
  }
  if (!website) {
    await ctx.emit('researcher', 'site_not_found', `${company}: no website of its own found`, { level: 'warn', data: { company, ...w } });
  } else {
    await ctx.emit('researcher', 'site_found', `${company}: reading ${hostname(website)}`, { data: { company, website, ...w } });
    const site = await contactsFromSite(website, p.author.country, async (url) => {
      await ctx.emit('researcher', 'page_fetched', `Read ${truncate(url, 90)}`, { data: { url, ...w } });
    });
    p.sources.push(...site.pages);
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
) {
  const seen = new Set<string>();
  let handed = 0;
  const leadKey = (c: WebCandidate) => (c.website ? hostname(c.website) : normalizeName(c.company));

  const pursue = async (candidate: WebCandidate) => {
    const key = leadKey(candidate);
    if (seen.has(key)) return;
    seen.add(key);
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
        await researchBusiness(p, ctx, worker, candidate);
      } catch (error) {
        if (error instanceof StopSignal || isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('researcher', 'agent_error', `${candidate.company}: ${errorMessage(error)}`, { level: 'error', data: { worker } });
        return;
      }
      if (!p.email && !p.phone) {
        ctx.stats.noContact += 1;
        await ctx.emit('researcher', 'no_contact_skipped', `Skipped ${candidate.company}: no published email or phone`, { level: 'warn', data: { worker } });
        return;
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
    phoneWorkers: 0,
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
      const scouts = new WorkerPool('scout', Math.max(1, config.SCOUT_CONCURRENCY));
      const ownHost = hostname(ctx.brand.websiteUrl);
      const seenPages = new Set<string>();
      const searches = params.queries.flatMap((q) => localizedQueries(q, params.countries));
      let quiet = true;

      await ctx.emit(
        'system',
        'team_ready',
        `Team for ${ctx.brand.name}: ${scouts.size} scouts on ${searches.length} web searches, ${researchers.size} researchers, ${config.ANALYST_CONCURRENCY} analysts, ${config.OUTREACH_CONCURRENCY} writers`,
        { data: { scouts: scouts.size, researchers: researchers.size, searches: searches.length } },
      );
      updateAgent('phone', { status: 'idle', currentTask: 'Off for web leads: researchers read each business’s contact page' });

      const pursuer = businessPursuer(ctx, researchers, target, handOff);
      const pursue = pursuer.pursue;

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

      for (let page = 1; page <= MAX_SEARCH_PAGES && !target.reached; page++) {
        let spottedThisPage = 0;
        updateAgent('scout', {
          status: 'running',
          currentTask: `Round ${page}: ${searches.length} searches, ${scouts.size} at a time · ${target.accepted}/${target.goal} leads`,
          queued: searches.slice(0, 12).map((s, i) => ({ id: `${page}-${i}`, label: truncate(s.query, 80) })),
        });
        for (const search of searches) {
          if (!(await target.waitForRoom(ctx.control))) break;
          await scouts.run(search.query, `Searching “${truncate(search.query, 60)}”`, async (worker) => {
            spottedThisPage += await runSearch(search, page, worker);
          });
        }
        await scouts.drain();
        if (spottedThisPage > 0) quiet = false;
        if (spottedThisPage === 0) break; // the searches have nothing new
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
