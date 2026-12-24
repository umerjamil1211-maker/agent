import { alignSearches, guardRules } from './search-guard.js';
import { load, type CheerioAPI } from 'cheerio';
import { z } from 'zod';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { fetcher, type FetchedPage } from '../lib/fetcher.js';
import { logger } from '../lib/logger.js';
import { instructionsBlock, type InstructionSource } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { anyCountryName, TARGET_COUNTRY_CODES } from '../lib/regions.js';
import { forgetBrand, getBrand, parseServices, type BrandInfo } from '../lib/brands.js';
import { withBrand } from '../lib/brand-context.js';
import { searchConfigured, searchWeb } from '../lib/search.js';
import { errorMessage, truncate } from '../lib/util.js';
import { SOURCE_KEYS, SOURCES } from './researcher/discovery.js';

/**
 * The Source strategist.
 *
 * Reads the client's public website (home page plus the service / about pages it links to), works out
 * what the business sells and who buys it, and then decides, with the local model, how its customers
 * are found: academic authors through the paper databases (which databases, which topics), anyone
 * else through web searches, each tried on the search engine first ("connected") so only searches
 * that return pages are kept. It also suggests further public sources. The operator reviews the plan and applies it
 * to the next runs. Only public pages are read (robots.txt honoured, no login pages).
 */


/** Pages read besides the home page, and how much of the site's text goes to the model. */
const MAX_EXTRA_PAGES = 5;
const MAX_CHARS_PER_PAGE = 2500;
const MAX_SITE_CHARS = 10_000;

const LINK_HINTS =
  /(service|solution|product|offer|about|what-we-do|who-we-are|pricing|package|edit|proofread|publish|journal|book|translat|writ|author|research|consult|course|training|program|visa|immigra|study|develop|design|software|app|web|export|import|trade|industr|client|portfolio|case-stud)/i;
const SKIP_LINKS = /(login|signin|sign-in|register|cart|checkout|account|privacy|terms|cookie|policy|wp-admin|\.pdf$|\.jpe?g$|\.png$|#)/i;

export interface SitePage {
  url: string;
  title: string;
  text: string;
  /** Images the page marks as its logo, best first (not yet checked to load). */
  logos?: string[];
}

const RASTER = /\.(png|jpe?g|webp|gif)$/i;

/**
 * Candidates for the brand's logo on top of its emails, best first: the schema.org logo, images
 * marked as the logo in the header, then any image marked as the logo. Mail apps do not show SVG,
 * so only raster images.
 */
export function findLogos($: CheerioAPI, url: string): string[] {
  const absolute = (src: string | undefined): string | undefined => {
    if (!src || src.startsWith('data:')) return undefined;
    try {
      const resolved = new URL(src.trim(), url);
      return /^https?:$/.test(resolved.protocol) && RASTER.test(resolved.pathname) ? resolved.toString() : undefined;
    } catch {
      return undefined;
    }
  };
  const found: (string | undefined)[] = [];
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    const match = $(el).text().match(/"logo"\s*:\s*(?:\{[^}]*?"url"\s*:\s*)?"([^"]+)"/);
    found.push(absolute(match?.[1]?.replace(/\\\//g, '/')));
  }
  const marked = (scope: string) =>
    $(`${scope} img`)
      .toArray()
      .map((el) => {
        const img = $(el);
        const hint = `${img.attr('alt') ?? ''} ${img.attr('class') ?? ''} ${img.attr('id') ?? ''} ${img.attr('src') ?? ''} ${img.parent().attr('class') ?? ''}`;
        return /logo/i.test(hint) ? absolute(img.attr('src') ?? img.attr('data-src')) : undefined;
      });
  found.push(...marked('header, nav, [class*="header"], [id*="header"]'), ...marked('body'));
  return [...new Set(found.filter((u): u is string => Boolean(u)))].slice(0, 6);
}

/** The best logo candidate, without checking that it loads. */
export function findLogo($: CheerioAPI, url: string): string | undefined {
  return findLogos($, url)[0];
}

/**
 * The first candidate that really is a logo-sized image: sites often link a logo that no longer
 * exists, or mark a 1-pixel spacer as part of the logo.
 */
export async function firstWorkingImage(urls: string[], timeoutMs = 8000): Promise<string | undefined> {
  for (const url of urls) {
    try {
      const response = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; LeadAgents logo check)' }, signal: AbortSignal.timeout(timeoutMs) });
      const type = response.headers.get('content-type') ?? '';
      if (!response.ok || !/^image\/(png|jpe?g|webp|gif)/i.test(type)) {
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      const bytes = (await response.arrayBuffer()).byteLength;
      if (bytes >= 1000 && bytes <= 2_000_000) return url;
    } catch {
      // Unreachable: try the next one.
    }
  }
  return undefined;
}

/** Visible text of a page (headings, paragraphs, list items), and its same-site links worth reading. */
export function readSitePage(html: string, url: string): { page: SitePage; links: string[] } {
  const $ = load(html);
  const logos = findLogos($, url);
  $('script, style, noscript, svg, iframe').remove();
  const title = $('title').first().text().trim() || url;
  const description = $('meta[name="description"]').attr('content')?.trim() ?? '';
  const parts: string[] = description ? [description] : [];
  const seen = new Set<string>();
  $('h1, h2, h3, h4, p, li').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text.length < 3 || text.length > 600 || seen.has(text)) return;
    seen.add(text);
    parts.push(/^h\d$/i.test(el.tagName) ? `## ${text}` : text);
  });
  const base = new URL(url);
  const links = new Map<string, number>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    let target: URL;
    try {
      target = new URL(href, base);
    } catch {
      return;
    }
    if (target.hostname.replace(/^www\./, '') !== base.hostname.replace(/^www\./, '')) return;
    target.hash = '';
    const clean = target.toString();
    if (clean === base.toString() || SKIP_LINKS.test(clean)) return;
    const label = `${$(el).text()} ${target.pathname}`;
    if (!LINK_HINTS.test(label)) return;
    links.set(clean, (links.get(clean) ?? 0) + 1);
  });
  const ordered = [...links.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u);
  return { page: { url, title, text: truncate(parts.join('\n'), MAX_CHARS_PER_PAGE), ...(logos.length ? { logos } : {}) }, links: ordered };
}

async function getPage(url: string): Promise<FetchedPage> {
  const page = await fetcher.page(url);
  // Many marketing sites render their text with JavaScript: read those with the browser.
  if (page.ok && load(page.body)('p, li, h1, h2').length > 3) return page;
  const rendered = await fetcher.rendered(url).catch(() => null);
  return rendered?.ok ? rendered : page;
}

/** The home page and up to MAX_EXTRA_PAGES service / about pages of the site. */
export async function crawlSite(website: string, onPage: (page: SitePage) => Promise<void>): Promise<SitePage[]> {
  const home = await getPage(website);
  if (!home.ok) throw new Error(`Could not read ${website}: ${home.reason ?? `HTTP ${home.status}`}`);
  const first = readSitePage(home.body, home.finalUrl);
  const pages = [first.page];
  await onPage(first.page);
  for (const link of first.links.slice(0, MAX_EXTRA_PAGES)) {
    const fetched = await getPage(link).catch(() => null);
    if (!fetched?.ok) continue;
    const { page } = readSitePage(fetched.body, fetched.finalUrl);
    if (page.text.length < 80) continue;
    pages.push(page);
    await onPage(page);
  }
  return pages;
}

// ---------------------------------------------------------------- the model's plan

/** Step 1: what the business is, and how its customers are best found. */
const ProfileSchema = z.object({
  businessName: z.string(),
  summary: z.string(),
  offerings: z.array(z.string()),
  idealCustomers: z.array(z.string()),
  buyingSignals: z.array(z.string()),
  countries: z.array(z.string()),
  engine: z.enum(['papers', 'web']),
  engineReason: z.string(),
  address: z.string(),
});

/** Step 2a (papers): which paper databases and research topics. */
const PapersPlanSchema = z.object({
  topics: z.array(z.string()),
  sources: z.array(z.object({ key: z.enum(SOURCE_KEYS), use: z.boolean(), priority: z.number(), reason: z.string() })),
  ideas: z.array(z.object({ name: z.string(), url: z.string(), why: z.string(), leads: z.string() })),
});

/** Step 2b (web): the web searches that surface this business's customers. */
const WebPlanSchema = z.object({
  queries: z.array(z.object({ query: z.string(), why: z.string() })),
  ideas: z.array(z.object({ name: z.string(), url: z.string(), why: z.string(), leads: z.string() })),
});

export interface PlannedQuery {
  query: string;
  why: string;
  /** Results the search engine returned when the strategist tried it (connected), null when not tried. */
  results: number | null;
  sample: { title: string; url: string }[];
}

export interface StrategyPlan {
  address?: string;
  businessName: string;
  summary: string;
  offerings: string[];
  idealCustomers: string[];
  buyingSignals: string[];
  countries: string[];
  engine: 'papers' | 'web';
  engineReason: string;
  topics: string[];
  sources: { key: (typeof SOURCE_KEYS)[number]; use: boolean; priority: number; reason: string }[];
  queries: PlannedQuery[];
  ideas: { name: string; url: string; why: string; leads: string }[];
}

const PROFILE_PROMPT = `You are the Source strategist of a B2B lead-generation team. You read a client's website and work out who buys from this client and how to find them, using public data only.

Return:
- businessName, summary (2-3 sentences: what the client sells and to whom).
- offerings: the client's services or products, short names (2-5 words each), at most 8.
- idealCustomers: the kinds of organisations or people who buy them, concrete (e.g. "restaurants opening a second branch in Dubai", "students applying to UK universities", "PhD researchers in non-English-speaking countries").
- buyingSignals: what makes a customer likely to need the client NOW (e.g. "just raised funding", "opened a new branch", "published a paper in the last 3 months").
- countries: ISO-2 codes of the markets the site serves or names. Empty when the site names no market.
- engine: "papers" ONLY when the ideal customers are academic researchers or authors who publish papers (they are found in research-paper databases). Otherwise "web" (businesses, students, travellers, any other customers, found with web searches).
- engineReason: one sentence.
- address: the client's postal address exactly as printed on the site (it goes in the footer of its emails), else "".

Base everything on the website text you are given; do not invent services the site does not mention.`;

const PAPERS_PROMPT = `You are the Source strategist. The client's customers are academic authors. Decide WHERE to find them.

Lead databases the team can search today (use these keys):
${SOURCES.map((s) => `- ${s.key} (${s.label}): ${s.description} Best for: ${s.bestFor} Contacts: ${s.contacts}`).join('\n')}

Return:
- topics: 6 to 10 RESEARCH SUBJECT FIELDS (1-3 words each) whose authors are this client's ideal customers, most promising first, e.g. "public health", "oncology", "dentistry", "civil engineering", "education research". They are searched in paper titles and abstracts, so they must be subjects. NEVER a document type or stage ("manuscript", "preprint", "case report", "systematic review", "meta analysis", "research article", "book chapter", "clinical trial") and never marketing words.
- sources: one entry for EVERY database key above: use (true/false), priority 1 (best) to 5, and a one-sentence reason tied to this client's customers.
- ideas: 3 to 6 FURTHER public sources this team does not search yet that would find this client's customers (official registries, open APIs, public conference programmes, public society member directories, grant databases, preprint servers). name, url (homepage, or "" if unsure), why it fits, and leads (what a lead from it carries).

Rules: public data only, from official APIs or public pages whose terms allow it. Never suggest LinkedIn, Google Scholar, ResearchGate or Academia.edu scraping, bought lists, or anything behind a login.`;

const WEB_PROMPT = `You are the Source strategist. The client's customers are found on the public web. Plan the web searches (Google) that a lead hunter will run to find PROSPECTIVE CUSTOMERS of this client: organisations or people who show a buying signal, with a public website or contact page.

Return:
- queries: 8 to 12 Google search queries, each with "why" (one sentence: which customers it finds and what signal). Good queries find:
  - customers showing a buying signal: new openings, launches, expansions, funding, tenders and RFPs for the client's kind of service, events, admissions;
  - public business directories and member lists of the customer type, with site: (e.g. "site:yellowpages.ae restaurants Dubai", "chamber of commerce members list Riyadh construction");
  - news of the customer type in the client's markets.
  Write each query as a person would type it into Google, in English, 3-10 words, with the country or city in it when the client has markets. Use quotes or site: only when they help.
  NEVER queries that find the client itself, its competitors (other agencies or consultants offering the same service), job seekers, or how-to articles. Never search linkedin.com, facebook.com or instagram.com.
  NEVER job posts, salary surveys or "hiring developers / engineers" searches for the work the client itself does: they find companies in the client's own line of work (for a software client: software houses and IT firms), who are competitors, not customers. Never search for companies by the client's own service words ("ERP company", "software house", "IT solutions"): that finds sellers, not buyers. Search for the BUYERS' industries and their signals instead.
- ideas: 3 to 6 further public sources (business registries, open data portals, tender portals, public directories, trade-show exhibitor lists) that would find this client's customers: name, url (homepage, or "" if unsure), why it fits, and leads (what a lead from it carries).

Rules: public data only. Never bought lists, scraped social networks, or anything behind a login.`;

/** Document types and stages, not subjects: searching titles for them finds papers at random. */
const NOT_A_SUBJECT =
  /^(manuscripts?|preprints?|case reports?|(systematic )?reviews?|meta[- ]?analys[ie]s|research articles?|original research|articles?|papers?|book chapters?|chapters?|books?|edited volumes?|clinical trials?|theses|thesis|dissertations?|publications?|journals?|research)$/i;

/** Sites whose terms forbid scraping, or that need a login: never proposed as a source or searched. */
const NOT_A_PUBLIC_SOURCE = /linkedin|scholar\.google|researchgate|academia\.edu|facebook\.com|instagram\.com|google\.[a-z.]+\/search|bing\.com\/search/i;

function cleanIdeas(ideas: StrategyPlan['ideas']): StrategyPlan['ideas'] {
  return ideas
    .filter((i) => i.name.trim() && !NOT_A_PUBLIC_SOURCE.test(`${i.name} ${i.url}`))
    .map((i) => {
      const first = i.url.split(/[\s,]+/).find((u) => /^https?:\/\//i.test(u)) ?? '';
      return { ...i, url: first.replace(/[.;)]+$/, '') };
    })
    .slice(0, 6);
}

/** Web searches: trimmed, deduplicated, never on a social network or the client's own site. */
/** A search pinned to a past year finds old news: move it to this year. */
export function freshYears(query: string, now = new Date()): string {
  const year = now.getFullYear();
  return query.replace(/(?<![\d-])(20[0-9]{2})(?![\d-])/g, (y) => (Number(y) < year && Number(y) >= year - 10 ? String(year) : y));
}

export function cleanQueries(queries: { query: string; why: string }[], ownHost?: string): { query: string; why: string }[] {
  const own = ownHost?.replace(/^www\./, '').toLowerCase();
  const seen = new Set<string>();
  const out: { query: string; why: string }[] = [];
  for (const q of queries) {
    const query = freshYears(q.query).replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
    const key = query.toLowerCase();
    if (query.length < 4 || query.length > 160 || seen.has(key)) continue;
    if (NOT_A_PUBLIC_SOURCE.test(query) || /site:\s*(linkedin|facebook|instagram|twitter|x)\.com/i.test(query)) continue;
    if (own && key.includes(own)) continue;
    seen.add(key);
    out.push({ query, why: q.why.trim() });
  }
  return out.slice(0, 14);
}

export function cleanPlan(plan: Omit<StrategyPlan, 'queries'> & { queries?: { query: string; why: string }[] }, ownHost?: string): StrategyPlan {
  const topics = [
    ...new Set(
      plan.topics
        .map((t) => t.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().toLowerCase())
        .filter((t) => t.length >= 2 && t.length <= 80 && !NOT_A_SUBJECT.test(t)),
    ),
  ].slice(0, 10);
  const codes = [...new Set(plan.countries.map((c) => c.trim().toUpperCase()))];
  // Paper searches only cover the Gulf; a web brand may sell anywhere.
  const countries = plan.engine === 'papers' ? codes.filter((c) => TARGET_COUNTRY_CODES.includes(c)) : codes.filter((c) => anyCountryName(c)).slice(0, 12);
  const byKey = new Map(plan.sources.map((s) => [s.key, s]));
  // Every database gets a verdict, in the order the model ranked them.
  const sources = SOURCES.map(
    (s) => byKey.get(s.key) ?? { key: s.key, use: false, priority: 5, reason: 'Not assessed by the model.' },
  )
    .map((s) => ({ ...s, priority: Math.max(1, Math.min(5, Math.round(s.priority) || 3)) }))
    .sort((a, b) => Number(b.use) - Number(a.use) || a.priority - b.priority);
  if (plan.engine === 'papers' && !sources.some((s) => s.use)) sources[0]!.use = true; // a plan that searches nothing is no plan
  const queries = cleanQueries(plan.queries ?? [], ownHost).map((q) => ({ ...q, results: null, sample: [] }));
  const offerings = [...new Set(plan.offerings.map((o) => o.trim()).filter((o) => o.length >= 2 && o.length <= 80))].slice(0, 8);
  return { ...plan, offerings, topics, countries, sources, queries, ideas: cleanIdeas(plan.ideas) };
}

function siteText(pages: SitePage[]): string {
  let budget = MAX_SITE_CHARS;
  return pages
    .map((p) => {
      const text = p.text.slice(0, Math.max(0, budget));
      budget -= text.length;
      return text ? `# ${p.title} (${p.url})\n${text}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
}

async function ask<T extends z.ZodTypeAny>(schema: T, name: string, system: string, user: string): Promise<z.infer<T>> {
  return parseStructured(schema, name, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]);
}

/** The strategist's system prompts for a brand, as the model gets them: who the client is, then where its leads are. */
export function strategistPrompts(brand: InstructionSource & { engine: 'papers' | 'web' }): { profile: string; plan: string } {
  const extra = instructionsBlock(brand, 'strategist');
  return { profile: PROFILE_PROMPT + extra, plan: (brand.engine === 'papers' ? PAPERS_PROMPT : WEB_PROMPT) + extra };
}

/**
 * Two short questions to the model rather than one long one (a small local model answers each far
 * more reliably): who the customers are, then where to find them.
 */
export async function planFromSite(
  website: string,
  pages: SitePage[],
  onStep: (message: string) => Promise<void> = async () => undefined,
  forceEngine?: 'papers' | 'web',
  brand?: InstructionSource & { countries?: string[] },
): Promise<StrategyPlan> {
  const extra = brand ? instructionsBlock(brand, 'strategist') : '';
  const only = brand?.countries ?? [];
  const today = new Date().toISOString().slice(0, 10);
  const site = `Today is ${today}: searches must find current news, so use this year, never an earlier one.\nClient website: ${website}\n\n${siteText(pages)}`;
  const profile = await ask(ProfileSchema, 'client_profile', PROFILE_PROMPT + extra, site);
  const engine = forceEngine ?? profile.engine;
  await onStep(
    `${profile.businessName || 'The client'} sells ${profile.offerings.slice(0, 3).join(', ') || 'its services'} · customers: ${profile.idealCustomers.slice(0, 2).join('; ') || 'not clear'} · leads come from ${engine === 'papers' ? 'research-paper databases' : 'web searches'}`,
  );
  const brief = `${site}\n\nWhat we know about the client:\n${JSON.stringify(
    { summary: profile.summary, offerings: profile.offerings, idealCustomers: profile.idealCustomers, buyingSignals: profile.buyingSignals, markets: profile.countries },
    null,
    2,
  )}${onlyCountriesNote(only)}`;
  const ownHost = (() => {
    try {
      return new URL(website).hostname;
    } catch {
      return undefined;
    }
  })();
  if (engine === 'papers') {
    const papers = await ask(PapersPlanSchema, 'papers_plan', PAPERS_PROMPT + extra, brief);
    return cleanPlan({ ...profile, engine, ...papers, queries: [], countries: only.length ? only : profile.countries }, ownHost);
  }
  const web = await ask(WebPlanSchema, 'web_plan', WEB_PROMPT + extra, brief);
  return cleanPlan({ ...profile, engine, topics: [], sources: [], ideas: web.ideas, queries: web.queries, countries: only.length ? only : profile.countries }, ownHost);
}

/**
 * More web searches for a run that is still short of its target: new searches that reach other
 * customers than the ones this run already searched for.
 */
export async function planMoreWebSearches(brand: BrandInfo, used: readonly string[], only: readonly string[] = []): Promise<string[]> {
  const today = new Date().toISOString().slice(0, 10);
  const brief = [
    `Today is ${today}: searches must find current news, so use this year, never an earlier one.`,
    `Client: ${brand.name} (${brand.websiteUrl})`,
    brand.summary ? `What it does: ${brand.summary}` : '',
    `It sells: ${brand.services.map((s) => s.name).join(', ')}`,
    brand.idealCustomers.length ? `Its customers: ${brand.idealCustomers.join('; ')}` : '',
    brand.buyingSignals.length ? `Signs a customer needs it now: ${brand.buyingSignals.join('; ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const ask_ = `${brief}${onlyCountriesNote(only)}\n\nThese searches already ran in this run, and the team still needs more customers:\n- ${used.slice(-40).join('\n- ')}\n\nWrite 8 to 12 NEW searches that reach DIFFERENT customers: other buyer industries, other cities, other directories and member lists, other buying signals. Never repeat or merely reword a search above. Leave "ideas" empty.`;
  const web = await ask(WebPlanSchema, 'web_plan_more', WEB_PROMPT + instructionsBlock(brand, 'strategist'), ask_);
  const ownHost = (() => {
    try {
      return new URL(brand.websiteUrl).hostname;
    } catch {
      return undefined;
    }
  })();
  const done = new Set(used.map((q) => q.toLowerCase()));
  return cleanQueries(web.queries, ownHost)
    .map((q) => q.query)
    .filter((q) => !done.has(q.toLowerCase()));
}

/** Tells the planner the team wants leads from these countries only. */
export function onlyCountriesNote(only: readonly string[]): string {
  if (!only.length) return '';
  const names = only.map((c) => anyCountryName(c) ?? c).join(', ');
  return `\n\nThe team wants customers ONLY in these countries: ${names}. Every search must look for customers in one of them (name the country or one of its cities); write no search for any other place, even if the website names other markets.`;
}

/**
 * "Connect" the planned web searches: run each one on the search engine and keep those that return
 * pages, with a sample of what they find, so the operator sees real results before a run.
 */
export async function connectQueries(
  queries: PlannedQuery[],
  onResult: (query: PlannedQuery) => Promise<void> = async () => undefined,
): Promise<PlannedQuery[]> {
  if (!searchConfigured()) return queries;
  const out: PlannedQuery[] = [];
  for (const q of queries) {
    try {
      const results = (await searchWeb(q.query, { max: 8 })).filter((r) => !NOT_A_PUBLIC_SOURCE.test(r.url));
      const tested = { ...q, results: results.length, sample: results.slice(0, 3).map((r) => ({ title: truncate(r.title, 90), url: r.url })) };
      out.push(tested);
      await onResult(tested);
    } catch (error) {
      logger.warn({ err: errorMessage(error), query: q.query }, 'strategist test search failed');
      out.push(q);
    }
  }
  // Searches that found nothing are dropped; untested ones (search error) are kept.
  return out.filter((q) => q.results !== 0);
}

// ---------------------------------------------------------------- the job

export function normalizeWebsite(input: string): string {
  const raw = input.trim();
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) throw new Error('Enter a website address such as example.com');
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

/** The brand's strategy row (id = brand id), created on first use from the brand's website. */
export async function getStrategy(brandId: string) {
  const existing = await prisma.sourceStrategy.findUnique({ where: { id: brandId } });
  if (existing) return existing;
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { websiteUrl: true, engine: true } });
  return prisma.sourceStrategy.upsert({
    where: { id: brandId },
    create: { id: brandId, websiteUrl: brand?.websiteUrl ?? '', engine: brand?.engine ?? null },
    update: {},
  });
}

/** Brands whose website is being analysed now (several brands may be analysed at once). */
const running = new Set<string>();

export function strategistBusy(brandId: string): boolean {
  return running.has(brandId);
}

const emit = (brandId: string, type: string, message: string, level: 'info' | 'success' | 'warn' | 'error' = 'info', data?: Record<string, unknown>) =>
  bus.event({ brandId, agent: 'system', type, message, level, data: { strategist: true, ...data } });

/** Start reading the brand's site and planning in the background; the row's status tells the outcome. */
/**
 * `reapply`: the team's instructions changed, so a plan the team already uses is replaced by the new
 * one at once (the same searches would otherwise run on, written for the old instructions).
 */
export async function startStrategy(brandId: string, websiteInput?: string, options: { engine?: 'papers' | 'web'; reapply?: boolean } = {}): Promise<void> {
  if (running.has(brandId)) throw new Error('The Source strategist is already analysing this brand’s website');
  const brand = await getBrand(brandId);
  const website = normalizeWebsite(websiteInput || brand.websiteUrl);
  const existing = await getStrategy(brandId);
  // The model picks papers or web search on the first analysis; after that the brand keeps its engine
  // unless the operator switches it.
  const engine = options.engine ?? (existing.engine ? brand.engine : undefined);
  running.add(brandId);
  const where = { id: brandId };
  await prisma.sourceStrategy.update({ where, data: { websiteUrl: website, status: 'running', error: null, startedAt: new Date(), pagesRead: [] } });
  if (website !== brand.websiteUrl) {
    await prisma.brand.update({ where: { id: brandId }, data: { websiteUrl: website } });
    forgetBrand(brandId);
  }
  void withBrand(brandId, async () => {
    try {
      await emit(brandId, 'strategy_started', `Source strategist: reading ${website} to plan lead sources for ${brand.name}`, 'info', { website });
      const read: { url: string; title: string }[] = [];
      const pages = await crawlSite(website, async (page) => {
        read.push({ url: page.url, title: page.title });
        await prisma.sourceStrategy.update({ where, data: { pagesRead: read } });
        await emit(brandId, 'strategy_page_read', `Source strategist read “${truncate(page.title, 70)}”`, 'info', { url: page.url });
      });
      await emit(brandId, 'strategy_thinking', `Source strategist: ${pages.length} page(s) read, the model is working out who buys and where to find them`);
      const plan = await planFromSite(website, pages, async (message) => void (await emit(brandId, 'strategy_profile', `Source strategist: ${message}`)), engine, brand);

      let queries = plan.queries;
      // The searches must follow the team's instructions: those that do not are replaced before testing.
      if (plan.engine === 'web' && queries.length && guardRules(brand)) {
        try {
          const guarded = await alignSearches(brand, queries.map((q) => q.query), brand.countries);
          if (guarded.dropped.length || guarded.added.length) {
            const why = new Map(queries.map((q) => [q.query, q.why]));
            queries = guarded.queries.map((query) => ({ query, why: why.get(query) ?? 'Written to follow the team’s instructions', results: null, sample: [] }));
            await emit(brandId, 'strategy_guard', `Source strategist: ${guarded.dropped.length} search(es) did not follow the team's instructions and were replaced`, 'warn', { dropped: guarded.dropped, added: guarded.added });
          }
        } catch (error) {
          logger.warn({ err: errorMessage(error), brandId }, 'search guard failed during planning');
        }
      }
      if (plan.engine === 'web' && queries.length) {
        await emit(brandId, 'strategy_connecting', `Source strategist: trying ${queries.length} web searches to connect the ones that find customers`);
        let tried = 0;
        queries = await connectQueries(queries, async (q) => {
          tried += 1;
          await emit(brandId, 'strategy_query_tested', `Search ${tried}/${plan.queries.length} “${truncate(q.query, 60)}”: ${q.results ?? 0} result(s)`, q.results ? 'info' : 'warn', {
            query: q.query,
            results: q.results,
          });
        });
      }

      const profile = {
        businessName: plan.businessName,
        summary: plan.summary,
        offerings: plan.offerings,
        idealCustomers: plan.idealCustomers,
        buyingSignals: plan.buyingSignals,
        engineReason: plan.engineReason,
      };
      await prisma.sourceStrategy.update({
        where,
        data: {
          status: 'ready',
          engine: plan.engine,
          profile,
          topics: plan.topics,
          countries: plan.countries,
          sources: plan.engine === 'papers' ? plan.sources : [],
          queries: queries as unknown as object[],
          ideas: plan.ideas,
          analyzedAt: new Date(),
          ...(options.reapply && existing.applied
            ? plan.engine === 'web'
              ? queries.length
                ? { appliedQueries: queries.map((q) => q.query) }
                : {}
              : { appliedTopics: plan.topics, appliedSources: plan.sources.filter((s) => s.use).map((s) => s.key) }
            : {}),
        },
      });
      if (options.reapply && existing.applied) {
        await emit(brandId, 'strategy_applied', `Source strategist: the new plan follows the changed instructions and is used from the next run`, 'success');
      }
      // The brand learns what it sells (when it had no list yet) and how its leads are found.
      const current = await prisma.brand.findUnique({ where: { id: brandId } });
      if (current) {
        const services = parseServices(current.services);
        const logo = current.logoUrl ? undefined : await firstWorkingImage(pages[0]?.logos ?? []);
        await prisma.brand.update({
          where: { id: brandId },
          data: {
            engine: plan.engine,
            ...(services.length ? {} : { services: parseServices(plan.offerings) as unknown as object[] }),
            ...(current.description ? {} : { description: truncate(plan.summary, 300) }),
            ...(current.address || !plan.address?.trim() ? {} : { address: truncate(plan.address.trim(), 200) }),
            ...(logo ? { logoUrl: logo } : {}),
          },
        });
        forgetBrand(brandId);
      }
      const what =
        plan.engine === 'papers'
          ? `${plan.sources.filter((s) => s.use).map((s) => SOURCES.find((x) => x.key === s.key)?.label ?? s.key).join(', ')} · ${plan.topics.length} topics`
          : `${queries.length} connected web searches`;
      await emit(brandId, 'strategy_ready', `Source strategist: plan ready for ${plan.businessName || brand.name} · ${what} · ${plan.ideas.length} new source ideas`, 'success');
    } catch (error) {
      logger.warn({ err: errorMessage(error), website, brandId }, 'source strategy failed');
      await prisma.sourceStrategy.update({ where, data: { status: 'failed', error: errorMessage(error) } }).catch(() => undefined);
      await emit(brandId, 'strategy_failed', `Source strategist could not plan for ${website}: ${errorMessage(error)}`, 'error');
    } finally {
      running.delete(brandId);
    }
  });
}

export interface AppliedStrategy {
  sources: string[];
  topics: string[];
  queries: string[];
  countries: string[];
}

/** The applied plan of a brand for runs, or null when none is applied. */
export async function appliedStrategy(brandId: string): Promise<AppliedStrategy | null> {
  const row = await prisma.sourceStrategy.findUnique({ where: { id: brandId } });
  if (!row?.applied) return null;
  return { sources: row.appliedSources, topics: row.appliedTopics, queries: [...new Set(row.appliedQueries.map((q) => freshYears(q)))], countries: row.countries };
}

/** A row left "running" by a restart is not running any more. */
export async function recoverStrategy(): Promise<void> {
  await prisma.sourceStrategy
    .updateMany({ where: { status: 'running' }, data: { status: 'failed', error: 'The server restarted during the analysis: run it again' } })
    .catch(() => undefined);
}
