import { planLinkSearches } from '../agents/link-scout.js';
import { candidateFromPost, isSellerAd, judgePosts, postLeadName, postsFromResults, reachablePost, type JudgedPost } from '../agents/social-posts.js';
import { planSite, SectionYield, sectionOf, summarizeSections, type SitePlan } from '../agents/site-mapper.js';
import { hostname, readSitePage, spotCandidates, type WebCandidate, type WebPage } from '../agents/web-hunter.js';
import { updateAgent } from '../events/agents.js';
import { fetcher } from '../lib/fetcher.js';
import { searchWeb } from '../lib/search.js';
import { classifySourceLink, type SourceLink } from '../lib/source-links.js';
import { NETWORK_LABEL } from '../lib/socials.js';
import { errorMessage, truncate } from '../lib/util.js';
import type { LeadTarget } from './target.js';
import { isFatalError, type RunContext } from './types.js';
import type { WorkerPool } from './workers.js';

/** Pages of one website link read when the AI may also search the web (the planned searches go on after). */
const MAX_PAGES_PER_LINK = 150;
/**
 * Links-only run: no page limit short of the whole site. The scout reads until the target is met,
 * the site's pages run out or it stops giving new customers; this is only a safety stop.
 */
export const MAX_ONLY_PAGES = 20_000;
const MAX_SEARCH_ROUNDS = 2_000;
const CRAWL_BATCH = 24;
const CRAWL_PARALLEL = 4;
/** Search rounds in a row that found no new page of the site before searching stops (reading goes on). */
const DEAD_SEARCH_ROUNDS = 3;
/** Rounds in a row that found no new customer before the site counts as used up. */
const DRY_ROUNDS = 3;

/** Same-site pages that never list customers: logins, carts, legal pages, files. */
const SKIP_PATH =
  /(log-?in|sign-?in|sign-?up|register|account|basket|cart|checkout|wishlist|privacy|cookie|terms|legal|disclaimer|accessibility|sitemap|careers|jobs|vacanc|subscribe|newsletter|unsubscribe|password|\/feed\/?$|\/rss|\.(jpe?g|png|gif|webp|svg|ico|pdf|zip|mp3|mp4|css|js|xml|json)$)/i;
/** The site's own corporate pages: about the publisher itself, never its customers. */
const CORPORATE_PATH = /(\/about\b|about-|company-article|corporate|press-release|investor|sustainab|campaign|promotion|promoted|internal-tag)/i;
/** Same-site pages likely to name many people or businesses: author, member and company pages, lists. */
const RICH_PATH =
  /(author|writer|contributor|people|person|profile|member|directory|compan|business|listing|exhibitor|speaker|team|partner|client|customer|vendor|supplier|store|shop|brand|book|title|categor|genre|new|latest|recent|archive|events?|news|blog|series|imprint|award|list)/i;

/**
 * The same-site links worth reading next, best first: pages that list people or businesses
 * before menus, and short paths before deep ones. Logins, carts, legal pages and files are dropped.
 */
export function rankInternalLinks(links: readonly { text: string; href: string }[]): { href: string; score: number }[] {
  const out: { href: string; score: number }[] = [];
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.href);
    } catch {
      continue;
    }
    const path = url.pathname.toLowerCase();
    if (SKIP_PATH.test(path) || SKIP_PATH.test(link.text)) continue;
    const depth = path.split('/').filter(Boolean).length;
    let score = 0;
    if (RICH_PATH.test(path)) score += 3;
    if (RICH_PATH.test(link.text)) score += 2;
    // A named page (an author, a business) has a slug; the page itself is often a lead.
    if (/[a-z]+-[a-z]+/.test(path.split('/').pop() ?? '')) score += 1;
    if (url.search) score -= 1;
    if (CORPORATE_PATH.test(path)) score -= 5;
    score -= Math.max(0, depth - 3) * 0.5;
    out.push({ href: url.toString(), score });
  }
  return out.sort((a, b) => b.score - a.score);
}
const RESULTS_PER_SEARCH = 10;
const JUDGE_BATCH = 10;

export interface LinkHunt {
  scouts: WorkerPool;
  target: LeadTarget;
  pursue: (candidate: WebCandidate) => Promise<void>;
  /** Buyer posts found on social links, so the pursuer can attach the post to its prospect. */
  posts: Map<string, JudgedPost>;
  /** True once the run has enough leads; `answerByHand` = buyers found here to answer on their post (social runs count them). */
  goalMet?: (answerByHand: number) => boolean;
  /** Web search is off for the brand: only the social links are searched, websites are not read. */
  socialOnly?: boolean;
  /** Leads only from these links (the team said so): each link is read deeper, page after page. */
  only?: boolean;
}

export interface LinkHuntResult {
  /** Buyers found here who printed no email or phone (kept to answer on their post). */
  answerByHand: number;
  /** Possible customers the links gave. */
  spotted: number;
  /** Links that could not be used: "url: why". */
  broken: string[];
  /** Links that opened (or, for social links, were searched). */
  usable: number;
  /** Pages of the website links read in a links-only run. */
  pagesRead?: number;
}

/** The <loc> addresses in a sitemap or sitemap index. */
export function parseSitemap(xml: string): { sitemaps: string[]; pages: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => (m[1] ?? '').replace(/&amp;/g, '&'));
  return /<sitemapindex[\s>]/i.test(xml) ? { sitemaps: locs, pages: [] } : { sitemaps: [], pages: locs };
}

/** Sub-sitemaps that list people or businesses first; image and video sitemaps never. */
function sitemapScore(url: string): number {
  if (/(image|video|media|attachment|tag|internal)/i.test(url) || CORPORATE_PATH.test(url)) return -5;
  return /(author|profile|people|person|member|contributor|compan|business|listing|directory|exhibitor|speaker|vendor|supplier|store)/i.test(url) ? 3 : /(post|article|event|news|blog|book|product)/i.test(url) ? 1 : 0;
}

const MAX_SITEMAPS = 60;
const MAX_SITEMAP_PAGES = 20_000;
/** Pages taken from one sub-sitemap, so one long list (all posts) does not crowd out the author pages. */
const MAX_PER_SITEMAP = 5000;

/**
 * Every page a site lists in its sitemap (robots.txt "Sitemap:" lines, else /sitemap_index.xml and
 * /sitemap.xml). Sites that build their menus with JavaScript still list their author, member and
 * company pages here.
 */
export async function siteMapPages(siteUrl: string): Promise<string[]> {
  let origin: string;
  try {
    origin = new URL(siteUrl).origin;
  } catch {
    return [];
  }
  const read = async (url: string) => {
    const page = await fetcher.page(url).catch(() => null);
    return page?.ok ? page.body : '';
  };
  const robots = await read(`${origin}/robots.txt`);
  const declared = [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1] ?? '');
  const queue = declared.length ? declared : [`${origin}/sitemap_index.xml`, `${origin}/sitemap.xml`];
  const visited = new Set<string>();
  const pages: string[] = [];
  while (queue.length && visited.size < MAX_SITEMAPS && pages.length < MAX_SITEMAP_PAGES) {
    queue.sort((a, b) => sitemapScore(b) - sitemapScore(a));
    const next = queue.shift()!;
    if (visited.has(next) || sitemapScore(next) < 0) continue;
    visited.add(next);
    const xml = await read(next);
    if (!/<(urlset|sitemapindex)[\s>]/i.test(xml)) continue;
    const found = parseSitemap(xml);
    queue.push(...found.sitemaps.filter((u) => !visited.has(u)));
    pages.push(...found.pages.slice(0, MAX_PER_SITEMAP));
  }
  return pages.slice(0, MAX_SITEMAP_PAGES);
}

/** Listing pages of one link read in a links-only run (the link, then "Next" page after page). */
export const MAX_LINK_LISTING_PAGES = 40;

/** The next page of a listing when it shows no "Next" link: its page number in the address, or `page=2` on a search address. */
export function guessNextPage(url: string, pageNo: number): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const key = ['page', 'p', 'pg', 'paged', 'pagenum'].find((k) => parsed.searchParams.has(k));
  if (key) parsed.searchParams.set(key, String(pageNo));
  else if (parsed.search) parsed.searchParams.set('page', String(pageNo));
  else return undefined;
  return parsed.toString();
}

/** A listing page with entries on it (a store's empty "page 40" has only menus left). */
export function hasListing(page: { text: string }): boolean {
  return page.text.length >= 3500;
}

/** Store search orders that show other entries of the same search (Amazon's sort options). */
const STORE_SORTS: { host: RegExp; param: string; sorts: [string, string][] }[] = [
  {
    host: /(^|\.)amazon\.[a-z.]+$/i,
    param: 's',
    sorts: [
      ['date-desc-rank', 'newest first'],
      ['review-count-rank', 'by most reviews'],
      ['price-asc-rank', 'by price, low to high'],
      ['price-desc-rank', 'by price, high to low'],
      ['exact-aware-popularity-rank', 'by best sellers'],
    ],
  },
];

/** The same link in its other orders, when the site is a store whose search can be sorted. */
export function listingVariants(url: string): { url: string; label: string }[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  const store = STORE_SORTS.find((s) => s.host.test(parsed.hostname));
  if (!store || !parsed.search) return [];
  const current = parsed.searchParams.get(store.param);
  return store.sorts
    .filter(([value]) => value !== current)
    .map(([value, label]) => {
      const u = new URL(parsed.toString());
      u.searchParams.set(store.param, value);
      u.searchParams.delete('page');
      return { url: u.toString(), label };
    });
}

/** Why a link cannot be used, or null when it opens with readable text. */
export function linkProblem(page: { ok: boolean; status: number; reason?: string; body: string }, textLength: number): string | null {
  if (!page.ok) {
    if (page.status === 404 || page.status === 410) return `the page does not exist (HTTP ${page.status}): the link is wrong`;
    if (page.status === 401 || page.status === 403) return `the site refused the page (HTTP ${page.status}): it needs a login or blocks robots`;
    if (page.status >= 400) return `the site answered with an error (HTTP ${page.status})`;
    return page.reason ? `${page.reason}: the link is wrong or the site is down` : 'the page could not be opened: the link is wrong or the site is down';
  }
  if (textLength < 200) return 'the page opened but is almost empty: the link may be wrong, or the page needs a login or JavaScript';
  return null;
}

/**
 * The links the team gave the brand, searched before anything else: on each site the scout looks for
 * customers the way the team's instructions say. Returns how many buyers printed no email or phone
 * (kept as leads to answer on their post).
 */
export async function huntSourceLinks(ctx: RunContext, hunt: LinkHunt): Promise<LinkHuntResult> {
  const broken: string[] = [];
  const links: SourceLink[] = [];
  for (const raw of ctx.brand.sourceLinks) {
    const link = classifySourceLink(raw);
    if (!link) {
      broken.push(`${raw}: not a valid web address`);
      await ctx.emit('scout', 'link_broken', `Wrong link: “${truncate(raw, 120)}” is not a web address. Fix it under Edit brand → Links to find leads on`, { level: 'error', data: { url: raw } });
      continue;
    }
    if (!hunt.socialOnly || link.kind === 'social') links.push(link);
  }
  let answerByHand = 0;
  let spotted = 0;
  let usable = 0;
  let pagesRead = 0;
  if (!links.length) return { answerByHand, spotted, broken, usable, pagesRead };
  const done = () => hunt.goalMet?.(answerByHand) ?? hunt.target.reached;
  const parts = 4;
  // Every link is read deeply; when the team also lets the AI search the web, a link gives way to
  // the planned searches sooner.
  const maxPages = hunt.only ? MAX_ONLY_PAGES : MAX_PAGES_PER_LINK;

  await ctx.emit('scout', 'links_started', `Looking on the ${links.length} link(s) the team gave first: ${links.map((l) => l.label).join(', ')}`, {
    data: { links: links.map((l) => ({ url: l.url, label: l.label, kind: l.kind })) },
  });
  updateAgent('scout', {
    status: 'running',
    currentTask: `Your links: ${links.length} site(s), ${hunt.scouts.size} scouts at a time`,
    queued: links.map((l, i) => ({ id: `link-${i}`, label: truncate(l.label, 80) })),
  });

  const searches = async (link: SourceLink, worker: string, pageTitle?: string, avoid: readonly string[] = []) => {
    try {
      const planned = await planLinkSearches(ctx.brand, link, pageTitle, avoid);
      if (!planned.length) return [];
      await ctx.emit('scout', 'link_plan', `${link.label}: searching for “${planned.join('”, “')}”`, { data: { url: link.url, searches: planned, worker } });
      return planned;
    } catch (error) {
      if (isFatalError(error)) throw error;
      ctx.stats.errors += 1;
      await ctx.emit('scout', 'plan_failed', `${link.label}: could not plan the searches (${errorMessage(error)}), searching for the brand's services`, { level: 'warn', data: { worker } });
      return ctx.brand.services.map((s) => s.name).filter((n) => !avoid.includes(n)).slice(0, 3);
    }
  };

  /**
   * A website, read like a person would: the link itself and its listing pages, then the site's own
   * pages (its sitemap and links) in the order the site mapper says customers are, and searches
   * inside the site, round after round until the target is met or the site gives no new customers.
   */
  const huntWebsite = async (link: Extract<SourceLink, { kind: 'web' }>, worker: string) => {
    const seen = new Set<string>();
    const texts = new Set<string>();
    // Same-site pages found so far (sitemap and links on every page read), waiting to be read.
    const frontier = new Map<string, number>();
    const yields = new SectionYield();
    let plan: SitePlan | null = null;
    const linkPath = new URL(link.url).pathname.replace(/\/+$/, '');
    const onSite = (url: string) => {
      const host = hostname(url);
      return host === link.host || host.endsWith(`.${link.host}`) || link.host.endsWith(`.${host}`);
    };
    const addToFrontier = (links: { text: string; href: string }[]) => {
      for (const { href, score } of rankInternalLinks(links)) {
        if (seen.has(href) || !onSite(href)) continue;
        // A deep link (a category, a members list): its own pages first.
        const under = linkPath && new URL(href).pathname.startsWith(linkPath) ? 3 : 0;
        frontier.set(href, Math.max(frontier.get(href) ?? -Infinity, score + under));
      }
    };
    /** The frontier's best pages now: the mapper's sections first, then what each section gave so far. */
    const nextBatch = (size: number) => {
      const scored = [...frontier.entries()].map(([href, base]) => {
        const p = plan?.priority.get(sectionOf(href));
        const mapped = p === undefined ? 0 : p === 0 ? -20 : p * 1.5;
        return [href, base + mapped + yields.adjust(href)] as const;
      });
      return scored
        .filter(([, score]) => score > -15)
        .sort((a, b) => b[1] - a[1])
        .slice(0, size)
        .map(([href]) => href);
    };

    const readPage = async (url: string, query: string) => {
      if (seen.size >= maxPages || seen.has(url) || done() || ctx.control.stopped) return null;
      seen.add(url);
      frontier.delete(url);
      await ctx.control.checkpoint();
      const page = await readSitePage(url).catch(() => null);
      if (!page || page.text.length < 200) {
        yields.record(url, 0);
        return page;
      }
      // The same listing again (a page number past the last page): nothing new to read.
      const key = page.text;
      if (texts.has(key)) return null;
      texts.add(key);
      await ctx.emit('scout', 'page_fetched', `Reading “${truncate(page.title, 70)}”`, { data: { url: page.url, worker } });
      addToFrontier(page.internal ?? []);
      const found = await spotOn(page, query, worker);
      yields.record(url, found);
      return page;
    };

    // The link is checked first: a wrong or broken link is an error the team sees, not a silent skip.
    const opened = await fetcher.page(link.url).catch((error: unknown) => ({ ok: false, status: 0, reason: errorMessage(error), body: '' }));
    const firstText = opened.ok || opened.status === 401 || opened.status === 403 ? await readSitePage(link.url).catch(() => null) : null;
    const problem = firstText && firstText.text.length >= 200 ? null : linkProblem(opened, firstText?.text.length ?? 0);
    if (problem) {
      broken.push(`${link.url}: ${problem}`);
      await ctx.emit('scout', 'link_broken', `Link problem: ${link.label}: ${problem}. Searching inside the site instead${hunt.only ? ', and fix the link under Edit brand → Links to find leads on' : ''}`, {
        level: hunt.only ? 'error' : 'warn',
        data: { url: link.url, status: opened.status, reason: problem, worker },
      });
      // A dead site or a wrong page: searching inside it finds nothing the team asked for.
      if (!opened.ok && opened.status !== 401 && opened.status !== 403) return;
    } else {
      usable += 1;
      await ctx.emit('scout', 'link_ok', `Link works: ${link.label} opened (“${truncate(firstText?.title ?? link.label, 70)}”)`, { level: 'success', data: { url: link.url, worker } });
    }

    const first = await readPage(link.url, `Your link: ${link.label}`);
    // A listing is read page after page ("Next" link, or the page number in its address), until
    // its pages run out (empty or repeating).
    const readListing = async (start: WebPage | null, startUrl: string, how: string) => {
      let current = start;
      for (let pageNo = 2; current && pageNo <= MAX_LINK_LISTING_PAGES && !done() && !ctx.control.stopped; pageNo++) {
        if (!hasListing(current)) break;
        const next = current.next ?? guessNextPage(startUrl, pageNo);
        if (!next) break;
        await ctx.emit('scout', 'link_next_page', `${link.label}${how}: reading page ${pageNo}`, { data: { url: next, page: pageNo, worker } });
        current = await readPage(next, `Your link: ${link.label}${how} · page ${pageNo}`);
      }
    };
    await readListing(first, link.url, '');
    // The same list in its other orders (newest first, most reviewed ...): other entries of the very same link.
    for (const variant of listingVariants(link.url)) {
      if (done() || ctx.control.stopped) break;
      await ctx.emit('scout', 'link_variant', `${link.label}: the same list sorted ${variant.label}, for more entries`, { data: { url: variant.url, worker } });
      const start = await readPage(variant.url, `Your link: ${link.label} · ${variant.label}`);
      await readListing(start, variant.url, ` (${variant.label})`);
    }
    if (done()) return;

    // The whole site: its sitemap lists the pages its menus may build with JavaScript.
    const fromMap = (await siteMapPages(link.url).catch(() => [] as string[])).filter(onSite);
    addToFrontier(fromMap.map((href) => ({ text: '', href })));
    if (fromMap.length) {
      await ctx.emit('scout', 'link_sitemap', `${link.label}: its sitemap lists ${fromMap.length} pages`, { data: { url: link.url, pages: fromMap.length, worker } });
    }

    // The site mapper: which sections of this site name the brand's customers.
    const mapSite = async (again: boolean) => {
      const sections = summarizeSections(frontier.keys());
      if (sections.length < 2) return;
      try {
        plan = await planSite(ctx.brand, { url: link.url, title: first?.title }, sections, again ? yields : undefined);
        const best = [...plan.priority.entries()].sort((a, b) => b[1] - a[1]).filter(([, p]) => p >= 6).slice(0, 4).map(([s]) => s);
        await ctx.emit('scout', 'link_map', `${link.label}${again ? ' (planned again from what each part gave)' : ''}: ${plan.summary}${best.length ? ` · reading ${best.join(', ')} first` : ''}`, {
          level: 'success',
          data: { url: link.url, sections: Object.fromEntries(plan.priority), worker },
        });
      } catch (error) {
        if (isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('scout', 'plan_failed', `${link.label}: could not map the site (${errorMessage(error)}), reading its pages by their addresses`, { level: 'warn', data: { worker } });
      }
    };
    await mapSite(false);

    const ran: string[] = [];
    /** Runs one search inside the site; returns how many new pages of the site it found. */
    const runSearch = async (search: string): Promise<number> => {
      let found = 0;
      if (done() || seen.size >= maxPages) return found;
      ran.push(search);
      await ctx.emit('scout', 'search_started', `Searching ${link.site} for “${search}”`, { data: { query: search, site: link.site, worker } });
      for (const resultPage of [1, 2]) {
        if (done() || seen.size >= maxPages) return found;
        let results;
        try {
          results = await searchWeb(search, { domain: link.site, max: RESULTS_PER_SEARCH, page: resultPage });
        } catch (error) {
          if (isFatalError(error)) throw error;
          ctx.stats.errors += 1;
          await ctx.emit('scout', 'search_failed', `Search failed: ${errorMessage(error)}`, { level: 'warn', data: { query: search, worker } });
          return found;
        }
        const fresh = results.filter((r) => onSite(r.url) && !seen.has(r.url));
        found += fresh.length;
        await ctx.emit('scout', 'search_results', `${link.site} · “${search}”${resultPage > 1 ? ` (results page ${resultPage})` : ''}: ${fresh.length} pages to read`, {
          data: { query: search, results: fresh.slice(0, 10).map((r) => ({ title: r.title, url: r.url })), worker },
        });
        if (!fresh.length) return found;
        for (const result of fresh) {
          if (done() || seen.size >= maxPages) return found;
          await readPage(result.url, `Your link: ${link.label} · “${search}”`);
        }
      }
      return found;
    };

    // Round after round: the best pages of the site, then new searches inside it, until the target
    // is met, the site's pages run out or it gives no new customers. After two empty rounds the
    // mapper plans again from what each section gave. Searches that keep finding nothing new stop;
    // reading the site's own pages goes on.
    let dry = 0;
    let deadSearches = 0;
    let replanned = false;
    for (let round = 1; round <= MAX_SEARCH_ROUNDS && dry < DRY_ROUNDS && !done() && !ctx.control.stopped && seen.size < maxPages; round++) {
      const before = spotted;
      const batch = nextBatch(CRAWL_BATCH);
      if (batch.length) {
        updateAgent('scout', { status: 'running', currentTask: `${link.label}: round ${round}, reading ${batch.length} pages · ${seen.size} read · ${hunt.target.accepted}/${hunt.target.goal} leads` });
        await ctx.emit('scout', 'link_crawl', `${link.label}: round ${round}, reading ${batch.length} more pages of the site (${seen.size} read so far, ${frontier.size} left to read)`, {
          data: { url: link.url, round, pages: batch.length, read: seen.size, worker },
        });
        for (let i = 0; i < batch.length && !done() && !ctx.control.stopped; i += CRAWL_PARALLEL) {
          await Promise.all(batch.slice(i, i + CRAWL_PARALLEL).map((href) => readPage(href, `Your link: ${link.label} · site page`)));
        }
      }
      if (done() || seen.size >= maxPages) break;
      // While the site still has pages to read, searching every third round is enough.
      const searchNow = deadSearches < DEAD_SEARCH_ROUNDS && (round <= 3 || round % 3 === 0 || !frontier.size);
      const more = searchNow ? await searches(link, worker, first?.title, ran) : [];
      if (searchNow) {
        let fresh = 0;
        for (const search of more) fresh += await runSearch(search);
        deadSearches = fresh ? 0 : deadSearches + 1;
      }
      dry = spotted > before ? 0 : dry + 1;
      if (dry === DRY_ROUNDS - 1 && !replanned && frontier.size) {
        replanned = true;
        await mapSite(true);
      }
      // Nothing left to read and no search found anything new: the site is used up.
      if (!batch.length && !frontier.size && (!searchNow || !more.length || deadSearches >= DEAD_SEARCH_ROUNDS)) break;
    }
    pagesRead += seen.size;
    const best = yields.rows().filter((r) => r.leads > 0).slice(0, 3);
    await ctx.emit('scout', 'link_done', `${link.label}: read ${seen.size} pages${best.length ? ` · customers came from ${best.map((r) => `${r.section} (${r.leads})`).join(', ')}` : ' · no customers found on its pages'}${seen.size >= maxPages ? ' · page limit reached' : ''}`, {
      level: best.length ? 'success' : 'warn',
      data: { url: link.url, pages: seen.size, sections: yields.rows().slice(0, 15), worker },
    });
  };

  /** Reads the possible customers on a page and pursues them; returns how many it found. */
  const spotOn = async (page: WebPage, query: string, worker: string): Promise<number> => {
    let candidates: WebCandidate[];
    try {
      candidates = await spotCandidates(page, ctx.brand, { parts, teamList: hunt.only });
    } catch (error) {
      if (isFatalError(error)) throw error;
      ctx.stats.errors += 1;
      await ctx.emit('scout', 'agent_error', `Could not read leads from ${hostname(page.url)}: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
      return 0;
    }
    if (!candidates.length) return 0;
    spotted += candidates.length;
    await ctx.emit('scout', 'leads_spotted', `${candidates.length} possible customer(s) on ${hostname(page.url)}: ${candidates.slice(0, 4).map((c) => c.company).join(', ')}`, {
      level: 'success',
      data: { url: page.url, companies: candidates.map((c) => ({ company: c.company, signal: c.signal })), worker },
    });
    for (const c of candidates) {
      if (done()) break;
      c.query = query;
      await hunt.pursue(c);
    }
    return candidates.length;
  };

  /** A group, page, hashtag or account on a social network: only its posts in the search engine's index. */
  const huntSocial = async (link: Extract<SourceLink, { kind: 'social' }>, worker: string) => {
    const seen = new Set<string>();
    const network = NETWORK_LABEL[link.network];
    usable += 1;
    for (const search of await searches(link, worker)) {
      if (done()) break;
      const query = link.term ? `${search} ${link.term}` : search;
      await ctx.emit('scout', 'search_started', `Searching ${link.label} for “${search}”`, { data: { query, site: link.site, network: link.network, worker } });
      let results;
      try {
        results = await searchWeb(query, { domain: link.site, max: RESULTS_PER_SEARCH, recent: true });
      } catch (error) {
        if (isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('scout', 'search_failed', `${network} search failed: ${errorMessage(error)}`, { level: 'warn', data: { query, worker } });
        continue;
      }
      const posts = postsFromResults(results, query, undefined, link.network).filter((p) => !seen.has(p.url));
      posts.forEach((p) => seen.add(p.url));
      const fresh = posts.filter((p) => !isSellerAd(p));
      await ctx.emit('scout', 'search_results', `${link.label} · “${search}”: ${fresh.length} post(s)`, {
        data: { source: link.network, query, results: fresh.slice(0, 10).map((p) => ({ title: truncate(p.title, 100), url: p.url })), worker },
      });
      for (let i = 0; i < fresh.length && !done(); i += JUDGE_BATCH) {
        await ctx.control.checkpoint();
        const batch = fresh.slice(i, i + JUDGE_BATCH);
        await ctx.emit('scout', 'judging', `Reading ${batch.length} posts from ${link.label}: who wants to buy?`, { data: { worker } });
        let buyers: JudgedPost[];
        try {
          buyers = await judgePosts(batch, ctx.brand);
        } catch (error) {
          if (isFatalError(error)) throw error;
          ctx.stats.errors += 1;
          await ctx.emit('scout', 'agent_error', `Could not read ${network} posts: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
          continue;
        }
        if (batch.length > buyers.length) {
          await ctx.emit('scout', 'posts_dropped', `${batch.length - buyers.length} of ${batch.length} posts were sellers, job seekers or not about ${ctx.brand.name}'s services`, { data: { worker } });
        }
        // A post without a country is kept here: the team picked this group / page, so it is their market.
        for (const post of buyers) {
          if (done()) break;
          spotted += 1;
          const contactless = !reachablePost(post);
          if (contactless) answerByHand += 1;
          hunt.posts.set(post.url, post);
          const who = post.business || post.poster || (post.handle ? `@${post.handle}` : 'Someone');
          await ctx.emit('scout', 'leads_spotted', `${who} asked in ${link.label} for ${post.need} · fit ${post.fit}${contactless ? ' · no contact in the post: reply on it' : ''}`, {
            level: 'success',
            data: { company: postLeadName(post), url: post.url, network: post.network, fit: post.fit, need: post.need, reason: post.reason, worker },
          });
          const candidate = candidateFromPost(post);
          candidate.query = `Your link: ${link.label} · “${search}”`;
          await hunt.pursue(candidate);
        }
      }
    }
  };

  for (const link of links) {
    if (done() || !(await hunt.target.waitForRoom(ctx.control))) break;
    await hunt.scouts.run(link.label, `Looking on ${truncate(link.label, 60)}`, async (worker) => {
      if (done()) return;
      if (link.kind === 'web') await huntWebsite(link, worker);
      else await huntSocial(link, worker);
    });
  }
  await hunt.scouts.drain();
  updateAgent('scout', { queued: [] });
  const after = hunt.only ? 'only your links are searched, as the instructions say' : 'the planned searches go on';
  await ctx.emit('scout', 'links_done', spotted ? `Your links gave ${spotted} possible customer(s)${pagesRead ? ` from ${pagesRead} pages read` : ''}${broken.length ? ` · ${broken.length} link(s) did not work` : ''}` : `Your links gave no possible customers this time: ${after}`, {
    level: spotted ? 'success' : 'warn',
    data: { spotted, broken, pagesRead },
  });
  return { answerByHand, spotted, broken, usable, pagesRead };
}
