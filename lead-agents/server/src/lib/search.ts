import { fetch } from 'undici';
import { z } from 'zod';
import { config } from '../config.js';
import { isBlockedHost, looksLikeLogin } from './fetcher.js';
import { llm } from './llm.js';
import { sleep } from './util.js';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const tavilyResponse = z.object({
  results: z.array(z.object({ title: z.string().default(''), url: z.string(), content: z.string().default('') })).default([]),
});

const serperResponse = z.object({
  organic: z.array(z.object({ title: z.string().default(''), link: z.string(), snippet: z.string().default('') })).default([]),
});

export function searchConfigured(): boolean {
  if (config.SEARCH_PROVIDER === 'openai') return Boolean(config.OPENAI_API_KEY && config.OPENAI_MODEL && !config.OPENAI_BASE_URL);
  if (config.SEARCH_PROVIDER === 'searxng') return Boolean(config.SEARXNG_URL);
  return Boolean(config.SEARCH_API_KEY);
}

const searxngResponse = z.object({
  results: z.array(z.object({ title: z.string().default(''), url: z.string(), content: z.string().default('') })).default([]),
});

/** SearXNG: a free metasearch engine you run yourself (Docker). Needs `json` in its search.formats setting. */
async function searchSearxng(query: string, max: number, page = 1, recent = false): Promise<SearchResult[]> {
  const url = new URL('/search', config.SEARXNG_URL);
  url.searchParams.set('q', query);
  if (recent) url.searchParams.set('time_range', 'year');
  if (page > 1) url.searchParams.set('pageno', String(page));
  url.searchParams.set('format', 'json');
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`SearXNG search failed: HTTP ${response.status}${response.status === 403 ? ' (enable the json format in settings.yml)' : ''}`);
  const data = searxngResponse.parse(await response.json());
  return data.results.slice(0, max * 2).map((r) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 400) }));
}

/**
 * OpenAI built-in web search. Only URLs the search tool itself cited are returned, so every
 * result is a real page the search found (the model cannot add URLs of its own).
 */
const OPENAI_SEARCH_INSTRUCTIONS =
  'You run a web search and list the most relevant result pages, one per line, as "- <title>: <one-line description>" with a citation for each. Never list Google Scholar or LinkedIn pages.';

async function searchOpenAI(query: string, domain: string | undefined, max: number, instructions = OPENAI_SEARCH_INSTRUCTIONS): Promise<SearchResult[]> {
  const { client, model } = llm();
  const response = await client.responses.create({
    model,
    tools: [{ type: 'web_search', ...(domain ? { filters: { allowed_domains: [domain] } } : {}) }],
    tool_choice: 'required',
    max_output_tokens: 1200,
    instructions,
    input: domain ? `${query} (only pages on ${domain})` : query,
  });
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const item of response.output) {
    if (item.type !== 'message') continue;
    for (const part of item.content) {
      if (part.type !== 'output_text') continue;
      for (const a of part.annotations) {
        if (a.type !== 'url_citation') continue;
        const url = cleanCitationUrl(a.url);
        if (seen.has(url)) continue;
        seen.add(url);
        const lineStart = part.text.lastIndexOf('\n', a.start_index) + 1;
        const line = part.text.slice(Math.max(0, lineStart), a.start_index).replace(/^[-*\s]+/, '');
        results.push({ title: a.title, url, snippet: line.slice(0, 300) });
      }
    }
  }
  return results.slice(0, max);
}

/**
 * Web search through Tavily, Serper, SearXNG or OpenAI. `domain` restricts results to that site;
 * `page` (Serper and SearXNG) reads further result pages of the same search.
 */
/**
 * The search account has no credits left: every further search fails the same way, so the run
 * stops at once with a clear message instead of failing search after search.
 */
export class SearchCreditsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchCreditsError';
  }
}

/** The error for a failed Serper call: no credits, a bad key, or another HTTP error with Serper's own words. */
export async function serperError(response: Response): Promise<Error> {
  const body = await response.text().catch(() => '');
  let message = '';
  try {
    message = String((JSON.parse(body) as { message?: unknown }).message ?? '');
  } catch {
    message = body.slice(0, 200);
  }
  if (/not enough credits|no credits|insufficient credits|quota/i.test(message) || response.status === 402) return new SearchCreditsError('Web search credits are used up (Serper says “not enough credits”): top up at serper.dev or put a new SEARCH_API_KEY in server/.env, then start the run again');
  if (response.status === 401 || response.status === 403) return new SearchCreditsError('Web search key was refused by Serper: put a valid SEARCH_API_KEY in server/.env, then start the run again');
  return new Error(`Serper search failed: HTTP ${response.status}${message ? ` (${message})` : ''}`);
}

/** Serper keys in order of use: the main key, then the backup. */
function serperKeys(): string[] {
  return [config.SEARCH_API_KEY, config.SEARCH_API_KEY_2].filter((k): k is string => Boolean(k));
}

/** Keys that ran out of credits or were refused in this server process: skipped until a restart. */
const deadSerperKeys = new Set<string>();

/**
 * One Serper search. When a key has no credits left or is refused, the next key is tried at once
 * and the dead key is skipped from then on; only when every key is used up does the run stop.
 */
/** Serper allows 5 searches a second: every search in the process waits for its slot (4 a second). */
const SERPER_GAP_MS = 250;
let serperNext = 0;
async function serperSlot(): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, serperNext);
  serperNext = at + SERPER_GAP_MS;
  if (at > now) await sleep(at - now);
}

/** Quotes and "@" removed: the plain words, for a free Serper account that refuses some query patterns. */
export function plainQuery(q: string): string {
  return q.replace(/["“”]/g, '').replace(/(^|\s)@(?=\S)/g, '$1').replace(/\s+/g, ' ').trim();
}

const MAX_RATE_RETRIES = 4;

async function serperSearch(body: Record<string, unknown>): Promise<z.infer<typeof serperResponse>> {
  const keys = serperKeys();
  let lastError: Error | undefined;
  for (const [i, key] of keys.entries()) {
    if (deadSerperKeys.has(key)) continue;
    let request = body;
    let response: Awaited<ReturnType<typeof fetch>>;
    for (let attempt = 0; ; attempt++) {
      await serperSlot();
      response = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) return serperResponse.parse(await response.json());
      // Too many searches at once: wait and try again instead of losing the search.
      if (response.status === 429 && attempt < MAX_RATE_RETRIES) {
        await response.text().catch(() => '');
        await sleep(1000 * (attempt + 1));
        continue;
      }
      // "Query pattern not allowed for free accounts": the same words without quotes or "@".
      if (response.status === 400 && typeof request.q === 'string' && plainQuery(request.q) !== request.q) {
        const text = await response.clone().text().catch(() => '');
        if (/pattern not allowed|not allowed for free/i.test(text)) {
          request = { ...request, q: plainQuery(request.q) };
          continue;
        }
      }
      break;
    }
    const error = await serperError(response);
    if (!(error instanceof SearchCreditsError)) throw error;
    deadSerperKeys.add(key);
    lastError = error;
    if (i < keys.length - 1) console.warn(`[search] Serper key ${i + 1} is out of credits or refused: switching to the backup key`);
  }
  throw lastError ?? new SearchCreditsError('Every Serper key is out of credits or refused: top up at serper.dev or put new keys in SEARCH_API_KEY / SEARCH_API_KEY_2 in server/.env, then restart the server');
}

export async function searchWeb(query: string, options: { domain?: string; max?: number; page?: number; recent?: boolean } = {}): Promise<SearchResult[]> {
  const max = options.max ?? 6;
  const page = Math.max(1, options.page ?? 1);
  let results: SearchResult[];

  if (config.SEARCH_PROVIDER === 'openai') {
    results = await searchOpenAI(query, options.domain, max);
  } else if (config.SEARCH_PROVIDER === 'searxng') {
    results = (await searchSearxng(options.domain ? `${query} site:${options.domain}` : query, max, page, options.recent)).filter(
      (r) => !options.domain || hostOf(r.url).endsWith(options.domain.replace(/^www\./, '')),
    );
  } else if (!config.SEARCH_API_KEY) {
    throw new Error('web search is not configured (set SEARCH_API_KEY)');
  } else if (config.SEARCH_PROVIDER === 'tavily') {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.SEARCH_API_KEY}` },
      body: JSON.stringify({
        query,
        max_results: max,
        search_depth: 'basic',
        include_domains: options.domain ? [options.domain] : undefined,
        exclude_domains: ['linkedin.com', 'scholar.google.com'],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Tavily search failed: HTTP ${response.status}`);
    const data = tavilyResponse.parse(await response.json());
    results = data.results.map((r) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 300) }));
  } else {
    const data = await serperSearch({ q: options.domain ? `${query} site:${options.domain}` : query, num: max, ...(page > 1 ? { page } : {}), ...(options.recent ? { tbs: 'qdr:y' } : {}) });
    results = data.organic.map((r) => ({ title: r.title, url: r.link, snippet: r.snippet.slice(0, 300) }));
  }

  return results.filter((r) => !isBlockedHost(r.url) && !looksLikeLogin(r.url)).slice(0, max);
}

/**
 * Search the search engine's index of public LinkedIn profiles. Only the result URL, title and
 * snippet the search provider returns are used: linkedin.com itself is never fetched (its terms
 * forbid automated access, and the fetcher blocks the host). `page` reads further results (Serper, SearXNG).
 */
export async function searchLinkedInIndex(query: string, max = 6, page = 1): Promise<SearchResult[]> {
  let results: SearchResult[];
  page = Math.max(1, page);
  if (config.SEARCH_PROVIDER === 'openai') {
    results = await searchOpenAI(
      query,
      'linkedin.com',
      max,
      'You run a web search for public LinkedIn profile pages (linkedin.com/in/...) and list each result, one per line, as "- <page title>: <headline, current position and location as the search result shows them>" with a citation for each. Copy what the result shows; never add details of your own.',
    );
  } else if (config.SEARCH_PROVIDER === 'searxng') {
    results = (await searchSearxng(`${query} site:linkedin.com/in`, max, page)).filter((r) => /linkedin\.com\/in\//.test(r.url));
  } else if (!config.SEARCH_API_KEY) {
    throw new Error('web search is not configured (set SEARCH_API_KEY)');
  } else if (config.SEARCH_PROVIDER === 'tavily') {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.SEARCH_API_KEY}` },
      body: JSON.stringify({ query, max_results: max, search_depth: 'basic', include_domains: ['linkedin.com'] }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Tavily search failed: HTTP ${response.status}`);
    const data = tavilyResponse.parse(await response.json());
    results = data.results.map((r) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 400) }));
  } else {
    const data = await serperSearch({ q: `${query} site:linkedin.com/in`, num: max, ...(page > 1 ? { page } : {}) });
    results = data.organic.map((r) => ({ title: r.title, url: r.link, snippet: r.snippet.slice(0, 400) }));
  }
  return results.slice(0, max);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Drop the utm_source=openai tracking parameter and #page= fragments that web search adds to citations. */
export function cleanCitationUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.searchParams.delete('utm_source');
    if (/^#page=\d+$/.test(url.hash)) url.hash = '';
    return url.toString();
  } catch {
    return raw;
  }
}
