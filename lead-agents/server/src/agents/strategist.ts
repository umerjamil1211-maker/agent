import { load } from 'cheerio';
import { zodResponseFormat } from 'openai/helpers/zod';
import { z } from 'zod';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { fetcher, type FetchedPage } from '../lib/fetcher.js';
import { logger } from '../lib/logger.js';
import { llm, localExtras } from '../lib/llm.js';
import { TARGET_COUNTRY_CODES } from '../lib/regions.js';
import { errorMessage, truncate } from '../lib/util.js';
import { SOURCE_KEYS, SOURCES } from './researcher/discovery.js';

/**
 * The Source strategist.
 *
 * Reads the client's public website (home page plus the service / about pages it links to), works out
 * what the business sells and who buys it, and then decides, with the local model, which of the
 * public lead databases the Lead scout can search fit that market, which search topics to use, and
 * which further public sources would be worth adding. The operator reviews the plan and applies it
 * to the next runs. Only public pages are read (robots.txt honoured, no login pages).
 */

export const DEFAULT_WEBSITE = 'https://macwillpublishers.com';

/** Pages read besides the home page, and how much of the site's text goes to the model. */
const MAX_EXTRA_PAGES = 5;
const MAX_CHARS_PER_PAGE = 2500;
const MAX_SITE_CHARS = 10_000;

const LINK_HINTS =
  /(service|solution|product|offer|about|what-we-do|who-we-are|pricing|package|edit|proofread|publish|journal|book|translat|writ|author|research|consult|course|training|program)/i;
const SKIP_LINKS = /(login|signin|sign-in|register|cart|checkout|account|privacy|terms|cookie|policy|wp-admin|\.pdf$|\.jpe?g$|\.png$|#)/i;

export interface SitePage {
  url: string;
  title: string;
  text: string;
}

/** Visible text of a page (headings, paragraphs, list items), and its same-site links worth reading. */
export function readSitePage(html: string, url: string): { page: SitePage; links: string[] } {
  const $ = load(html);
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
  return { page: { url, title, text: truncate(parts.join('\n'), MAX_CHARS_PER_PAGE) }, links: ordered };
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

const PlanSchema = z.object({
  businessName: z.string(),
  summary: z.string(),
  offerings: z.array(z.string()),
  idealCustomers: z.array(z.string()),
  buyingSignals: z.array(z.string()),
  topics: z.array(z.string()),
  countries: z.array(z.string()),
  sources: z.array(z.object({ key: z.enum(SOURCE_KEYS), use: z.boolean(), priority: z.number(), reason: z.string() })),
  ideas: z.array(z.object({ name: z.string(), url: z.string(), why: z.string(), leads: z.string() })),
});

export type StrategyPlan = z.infer<typeof PlanSchema>;

const SYSTEM_PROMPT = `You are the Source strategist of a B2B lead-generation team. You read a client's website and decide WHERE to find people who are likely to buy from this client, using public data only.

Lead databases the team can search today (use these keys):
${SOURCES.map((s) => `- ${s.key} (${s.label}): ${s.description} Best for: ${s.bestFor} Contacts: ${s.contacts}`).join('\n')}

Return:
- businessName, summary (2-3 sentences: what the client sells and to whom).
- offerings: the client's services or products, short.
- idealCustomers: the kinds of people who buy them (e.g. "PhD researchers in non-English-speaking countries").
- buyingSignals: what makes a person likely to need the client NOW (e.g. "published a paper in the last 3 months").
- topics: 6 to 10 RESEARCH SUBJECT FIELDS (1-3 words each) whose authors are this client's ideal customers, most promising first, e.g. "public health", "oncology", "dentistry", "civil engineering", "education research". They are searched in paper titles and abstracts, so they must be subjects. NEVER a document type or stage ("manuscript", "preprint", "case report", "systematic review", "meta analysis", "research article", "book chapter", "clinical trial") and never marketing words.
- countries: ISO-2 codes of the client's markets, chosen ONLY from: ${TARGET_COUNTRY_CODES.join(', ')}. Empty when the site names no market.
- sources: one entry for EVERY database key above: use (true/false), priority 1 (best) to 5, and a one-sentence reason tied to this client's customers.
- ideas: 3 to 6 FURTHER public sources this team does not search yet that would find this client's customers (official registries, open APIs, public conference programmes, society member directories that are public, grant databases, preprint servers). name, url (homepage, or "" if unsure), why it fits, and leads (what a lead from it carries).

Rules:
- Public data only, from official APIs or public pages whose terms allow it. Never suggest LinkedIn, Google Scholar, ResearchGate or Academia.edu scraping, bought lists, or anything behind a login.
- Base everything on the website text you are given; do not invent services the site does not mention.`;

/** Document types and stages, not subjects: searching titles for them finds papers at random. */
const NOT_A_SUBJECT =
  /^(manuscripts?|preprints?|case reports?|(systematic )?reviews?|meta[- ]?analys[ie]s|research articles?|original research|articles?|papers?|book chapters?|chapters?|books?|edited volumes?|clinical trials?|theses|thesis|dissertations?|publications?|journals?|research)$/i;

/** Sites whose terms forbid scraping, or that need a login: never proposed as a source. */
const NOT_A_PUBLIC_SOURCE = /linkedin|scholar\.google|researchgate|academia\.edu|google\.[a-z.]+\/search|bing\.com\/search/i;

export function cleanPlan(plan: StrategyPlan): StrategyPlan {
  const topics = [
    ...new Set(
      plan.topics
        .map((t) => t.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().toLowerCase())
        .filter((t) => t.length >= 2 && t.length <= 80 && !NOT_A_SUBJECT.test(t)),
    ),
  ].slice(0, 10);
  const countries = [...new Set(plan.countries.map((c) => c.trim().toUpperCase()))].filter((c) => TARGET_COUNTRY_CODES.includes(c));
  const byKey = new Map(plan.sources.map((s) => [s.key, s]));
  // Every database gets a verdict, in the order the model ranked them.
  const sources = SOURCES.map(
    (s) => byKey.get(s.key) ?? { key: s.key, use: false, priority: 5, reason: 'Not assessed by the model.' },
  )
    .map((s) => ({ ...s, priority: Math.max(1, Math.min(5, Math.round(s.priority) || 3)) }))
    .sort((a, b) => Number(b.use) - Number(a.use) || a.priority - b.priority);
  if (!sources.some((s) => s.use)) sources[0]!.use = true; // a plan that searches nothing is no plan
  const ideas = plan.ideas
    .filter((i) => i.name.trim() && !NOT_A_PUBLIC_SOURCE.test(`${i.name} ${i.url}`))
    .map((i) => {
      const first = i.url.split(/[\s,]+/).find((u) => /^https?:\/\//i.test(u)) ?? '';
      return { ...i, url: first.replace(/[.;)]+$/, '') };
    })
    .slice(0, 6);
  return { ...plan, topics, countries, sources, ideas };
}

export async function planFromSite(website: string, pages: SitePage[]): Promise<StrategyPlan> {
  const { client, model } = llm();
  let budget = MAX_SITE_CHARS;
  const site = pages
    .map((p) => {
      const text = p.text.slice(0, Math.max(0, budget));
      budget -= text.length;
      return text ? `# ${p.title} (${p.url})\n${text}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
  const completion = await client.chat.completions.parse({
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `Client website: ${website}\n\n${site}` },
    ],
    response_format: zodResponseFormat(PlanSchema, 'source_strategy'),
    ...localExtras(),
  });
  const parsed = completion.choices[0]?.message.parsed;
  if (!parsed) throw new Error(completion.choices[0]?.message.refusal ?? 'the model returned no plan');
  return cleanPlan(parsed);
}

// ---------------------------------------------------------------- the job

export function normalizeWebsite(input: string): string {
  const raw = input.trim();
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) throw new Error('Enter a website address such as example.com');
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

export async function getStrategy() {
  return prisma.sourceStrategy.upsert({ where: { id: 'default' }, create: { websiteUrl: DEFAULT_WEBSITE }, update: {} });
}

let running: Promise<void> | null = null;

export function strategistBusy(): boolean {
  return running !== null;
}

const emit = (type: string, message: string, level: 'info' | 'success' | 'warn' | 'error' = 'info', data?: Record<string, unknown>) =>
  bus.event({ agent: 'system', type, message, level, data: { strategist: true, ...data } });

/** Start reading the site and planning in the background; the row's status tells the outcome. */
export async function startStrategy(websiteInput: string): Promise<void> {
  if (running) throw new Error('The Source strategist is already analysing a website');
  const website = normalizeWebsite(websiteInput);
  await getStrategy();
  await prisma.sourceStrategy.update({ where: { id: 'default' }, data: { websiteUrl: website, status: 'running', error: null, startedAt: new Date(), pagesRead: [] } });
  running = (async () => {
    try {
      await emit('strategy_started', `Source strategist: reading ${website} to plan lead sources`, 'info', { website });
      const read: { url: string; title: string }[] = [];
      const pages = await crawlSite(website, async (page) => {
        read.push({ url: page.url, title: page.title });
        await prisma.sourceStrategy.update({ where: { id: 'default' }, data: { pagesRead: read } });
        await emit('strategy_page_read', `Source strategist read “${truncate(page.title, 70)}”`, 'info', { url: page.url });
      });
      await emit('strategy_thinking', `Source strategist: ${pages.length} page(s) read, the model is choosing sources and topics`);
      const plan = await planFromSite(website, pages);
      await prisma.sourceStrategy.update({
        where: { id: 'default' },
        data: {
          status: 'ready',
          profile: {
            businessName: plan.businessName,
            summary: plan.summary,
            offerings: plan.offerings,
            idealCustomers: plan.idealCustomers,
            buyingSignals: plan.buyingSignals,
          },
          topics: plan.topics,
          countries: plan.countries,
          sources: plan.sources,
          ideas: plan.ideas,
          analyzedAt: new Date(),
        },
      });
      const used = plan.sources.filter((s) => s.use).map((s) => SOURCES.find((x) => x.key === s.key)?.label ?? s.key);
      await emit('strategy_ready', `Source strategist: plan ready for ${plan.businessName || website} · ${used.join(', ')} · ${plan.topics.length} topics · ${plan.ideas.length} new source ideas`, 'success');
    } catch (error) {
      logger.warn({ err: errorMessage(error), website }, 'source strategy failed');
      await prisma.sourceStrategy.update({ where: { id: 'default' }, data: { status: 'failed', error: errorMessage(error) } }).catch(() => undefined);
      await emit('strategy_failed', `Source strategist could not plan for ${website}: ${errorMessage(error)}`, 'error');
    } finally {
      running = null;
    }
  })();
}

/** The applied plan for runs: sources and topics, or null when none is applied. */
export async function appliedStrategy(): Promise<{ sources: string[]; topics: string[] } | null> {
  const row = await prisma.sourceStrategy.findUnique({ where: { id: 'default' } });
  if (!row?.applied) return null;
  return { sources: row.appliedSources, topics: row.appliedTopics };
}

/** A row left "running" by a restart is not running any more. */
export async function recoverStrategy(): Promise<void> {
  await prisma.sourceStrategy
    .updateMany({ where: { status: 'running' }, data: { status: 'failed', error: 'The server restarted during the analysis: run it again' } })
    .catch(() => undefined);
}
