import robotsParser from 'robots-parser';
import { fetch } from 'undici';
import { config } from '../config.js';
import { prisma } from './db.js';
import { logger } from './logger.js';
import { daysAgo, errorMessage, sleep } from './util.js';

/** PDF bytes to plain text (unpdf, pure JS). Empty string when the PDF has no text layer. */
async function pdfToText(bytes: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The only way the agents touch the network.
 * - descriptive User-Agent carrying the MacWill contact address
 * - robots.txt honoured for every page (APIs are exempt: they are built for programmatic use)
 * - at most one request per second per host
 * - never Google Scholar or LinkedIn, never login / SSO pages
 * - 7-day cache in page_cache
 */

export const BLOCKED_HOSTS = [/(^|\.)scholar\.google\.[a-z.]+$/i, /(^|\.)linkedin\.com$/i, /(^|\.)lnkd\.in$/i];
const LOGIN_URL =
  /\/(login|log-in|signin|sign-in|sso|cas\/login|idp\/|shibboleth|saml|oauth|auth\/|account\/login|wp-login\.php)|[?&](returnurl|redirect_uri|service)=/i;
const LOGIN_PAGE = /<input[^>]+type=["']password["']/i;

const MAX_BYTES = 3 * 1024 * 1024;
/** APIs answer quickly or not at all; a web page that has not answered in 12 s is not worth the wait. */
const API_TIMEOUT_MS = 20_000;
const PAGE_TIMEOUT_MS = 12_000;
/** A 429 asking to wait longer than this is a used-up daily quota, not a burst limit. */
const QUOTA_WAIT_S = 60;
/** After this many 429s in a row (with no Retry-After), the host is rested for QUOTA_REST_MS. */
const MAX_429_IN_A_ROW = 3;
const QUOTA_REST_MS = 10 * 60_000;

export type FetchKind = 'plain' | 'rendered' | 'api';

export interface FetchedPage {
  ok: boolean;
  url: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  body: string;
  fromCache: boolean;
  /** Why the page was not fetched or not usable. */
  reason?: string;
}

export class BlockedError extends Error {}

export function isBlockedHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return BLOCKED_HOSTS.some((re) => re.test(host));
  } catch {
    return true;
  }
}

export function looksLikeLogin(url: string): boolean {
  return LOGIN_URL.test(url);
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The API's quota is used up: every call to it fails at once until `until`, with no request sent. */
export class QuotaExceededError extends Error {
  constructor(
    readonly host: string,
    readonly until: Date,
  ) {
    const mins = Math.max(1, Math.round((until.getTime() - Date.now()) / 60_000));
    const wait = mins >= 90 ? `${Math.round(mins / 60)} h` : `${mins} min`;
    super(`${host} rate limit reached: requests resume in about ${wait}`);
  }
}

function retryAfterSeconds(value: string | null): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, n);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - Date.now()) / 1000);
}

class PoliteFetcher {
  private nextSlot = new Map<string, number>();
  /** Hosts whose quota ran out, until when; and how many 429s each has returned in a row. */
  private quotaUntil = new Map<string, number>();
  private rateLimited = new Map<string, number>();
  private robots = new Map<string, Promise<ReturnType<typeof robotsParser> | 'deny-all' | 'allow-all' | 'unreachable'>>();

  /** Reserve the next 1-second slot for this host and wait for it. */
  async throttle(host: string): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot.get(host) ?? 0);
    this.nextSlot.set(host, slot + 1000);
    if (slot > now) await sleep(slot - now);
  }

  /** When the quota of this URL's host is used up: the time it resets; otherwise undefined. */
  quotaBlockedUntil(urlOrHost: string): Date | undefined {
    const host = /^https?:/i.test(urlOrHost) ? new URL(urlOrHost).hostname : urlOrHost;
    const until = this.quotaUntil.get(host);
    if (!until) return undefined;
    if (until <= Date.now()) {
      this.quotaUntil.delete(host);
      return undefined;
    }
    return new Date(until);
  }

  private async rawGet(url: string, accept: string, extraHeaders: Record<string, string> = {}, timeoutMs = PAGE_TIMEOUT_MS) {
    const host = new URL(url).hostname;
    await this.throttle(host);
    const response = await fetch(url, {
      headers: { 'user-agent': config.userAgent, accept, 'accept-language': 'en', ...extraHeaders },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    }
    const bytes = Buffer.concat(chunks);
    return { response, body: bytes.toString('utf8'), bytes };
  }

  private robotsFor(origin: string) {
    let entry = this.robots.get(origin);
    if (!entry) {
      entry = (async () => {
        const robotsUrl = `${origin}/robots.txt`;
        try {
          const { response, body } = await this.rawGet(robotsUrl, 'text/plain', {}, 8_000);
          if (response.status >= 500) return 'deny-all' as const; // server trouble: treat as disallowed
          if (response.status >= 400) return 'allow-all' as const; // no robots.txt
          return robotsParser(robotsUrl, body);
        } catch (error) {
          logger.debug({ origin, err: errorMessage(error) }, 'host unreachable; skipping it');
          return 'unreachable' as const;
        }
      })();
      this.robots.set(origin, entry);
    }
    return entry;
  }

  async robotsAllowed(url: string): Promise<boolean> {
    return (await this.robotsCheck(url)) === null;
  }

  /** null when the URL may be fetched, otherwise the reason it may not. */
  private async robotsCheck(url: string): Promise<string | null> {
    const robots = await this.robotsFor(new URL(url).origin);
    if (robots === 'unreachable') return 'site unreachable from this server (network error / timeout)';
    if (robots === 'deny-all') return 'robots.txt could not be read (server error), treated as disallowed';
    if (robots === 'allow-all') return null;
    return robots.isAllowed(url, 'MacWillLeadAgents') === false ? 'disallowed by robots.txt' : null;
  }

  private async fromCache(kind: FetchKind, url: string): Promise<FetchedPage | null> {
    const row = await prisma.pageCache.findUnique({ where: { key: `${kind}:${url}` } });
    if (!row || row.fetchedAt < daysAgo(config.PAGE_CACHE_DAYS)) return null;
    return {
      ok: row.status >= 200 && row.status < 300,
      url,
      finalUrl: row.finalUrl,
      status: row.status,
      contentType: row.contentType,
      body: row.body,
      fromCache: true,
    };
  }

  private async store(kind: FetchKind, page: FetchedPage): Promise<void> {
    const key = `${kind}:${page.url}`;
    const data = { url: page.url, finalUrl: page.finalUrl, status: page.status, contentType: page.contentType, body: page.body.replaceAll('\u0000', ''), fetchedAt: new Date() };
    await prisma.pageCache.upsert({ where: { key }, create: { key, ...data }, update: data }).catch((error) => {
      logger.warn({ err: errorMessage(error), url: page.url }, 'page cache write failed');
    });
  }

  private refuse(url: string, reason: string): FetchedPage {
    return { ok: false, url, finalUrl: url, status: 0, contentType: null, body: '', fromCache: false, reason };
  }

  /** Fetch an HTML page (no JavaScript). */
  async page(url: string): Promise<FetchedPage> {
    if (!/^https?:\/\//i.test(url)) return this.refuse(url, 'not an http(s) URL');
    if (isBlockedHost(url)) return this.refuse(url, 'host is on the never-fetch list (Google Scholar / LinkedIn)');
    if (looksLikeLogin(url)) return this.refuse(url, 'login-protected page');

    const cached = await this.fromCache('plain', url);
    if (cached) return cached;
    const denied = await this.robotsCheck(url);
    if (denied) return this.refuse(url, denied);

    try {
      const raw = await this.rawGet(url, 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.5');
      const { response } = raw;
      let { body } = raw;
      const finalUrl = response.url || url;
      const contentType = response.headers.get('content-type');
      if (isBlockedHost(finalUrl)) return this.refuse(url, 'redirected to a never-fetch host');
      if (looksLikeLogin(finalUrl) || response.status === 401 || LOGIN_PAGE.test(body)) {
        return this.refuse(url, 'login-protected page');
      }
      let storedType = contentType;
      if (/application\/pdf/i.test(contentType ?? '') || raw.bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
        // PDFs (CVs, staff lists, article PDFs) become a plain <pre> page so the normal extractor reads them.
        const text = await pdfToText(raw.bytes).catch(() => '');
        if (!text.trim()) return this.refuse(url, 'PDF has no extractable text');
        body = `<html><head><title>PDF ${escapeHtml(finalUrl)}</title></head><body><pre>${escapeHtml(text)}</pre></body></html>`;
        storedType = 'text/html; source=pdf';
      } else if (contentType && !/html|xml|text\/plain/i.test(contentType)) {
        return this.refuse(url, `unsupported content type ${contentType}`);
      }
      const page: FetchedPage = {
        ok: response.ok,
        url,
        finalUrl,
        status: response.status,
        contentType: storedType,
        body,
        fromCache: false,
        reason: response.ok ? undefined : `HTTP ${response.status}`,
      };
      if (response.ok || response.status === 404) await this.store('plain', page);
      return page;
    } catch (error) {
      return this.refuse(url, `fetch failed: ${errorMessage(error)}`);
    }
  }

  /**
   * GET from a public API, retried twice on a dropped connection, timeout, 429 or 5xx (1.5 s, then 4 s).
   * A brief network blip used to lose the whole author; any other HTTP error is thrown at once.
   */
  private async apiGet(url: string, accept: string, headers: Record<string, string> = {}, timeoutMs = API_TIMEOUT_MS) {
    const host = new URL(url).hostname;
    const blocked = this.quotaBlockedUntil(host);
    if (blocked) throw new QuotaExceededError(host, blocked);
    const delays = [1500, 4000];
    for (let attempt = 0; ; attempt++) {
      let wait = delays[attempt] ?? 0;
      try {
        const result = await this.rawGet(url, accept, headers, timeoutMs);
        const status = result.response.status;
        if (status === 429) {
          const retryAfter = retryAfterSeconds(result.response.headers.get('retry-after'));
          const exhausted = result.response.headers.get('x-ratelimit-remaining') === '0';
          const inARow = (this.rateLimited.get(host) ?? 0) + 1;
          this.rateLimited.set(host, inARow);
          // A used-up daily quota: stop calling the host instead of failing every author one by one.
          if (exhausted || (retryAfter ?? 0) > QUOTA_WAIT_S || (attempt >= delays.length && inARow >= MAX_429_IN_A_ROW)) {
            const until = Date.now() + (retryAfter && retryAfter > QUOTA_WAIT_S ? retryAfter * 1000 : QUOTA_REST_MS);
            this.quotaUntil.set(host, until);
            logger.warn({ host, until: new Date(until).toISOString() }, 'API quota used up; pausing calls to this host');
            throw new QuotaExceededError(host, new Date(until));
          }
          if (retryAfter !== undefined) wait = Math.max(wait, retryAfter * 1000);
        } else {
          this.rateLimited.delete(host);
        }
        if (result.response.ok || !(status === 429 || status >= 500) || attempt >= delays.length) {
          if (!result.response.ok) throw new HttpError(status, `HTTP ${status} from ${host}`);
          return result;
        }
      } catch (error) {
        if (error instanceof HttpError || error instanceof QuotaExceededError || attempt >= delays.length) throw error;
      }
      await sleep(wait);
    }
  }

  /** JSON from a public API (OpenAlex, Crossref, ORCID, ROR...). Cached, throttled, no robots check. */
  async json<T = unknown>(url: string, headers: Record<string, string> = {}, options: { timeoutMs?: number } = {}): Promise<T> {
    const cached = await this.fromCache('api', url);
    if (cached?.ok) return JSON.parse(cached.body) as T;
    const { response, body } = await this.apiGet(url, 'application/json', headers, options.timeoutMs);
    await this.store('api', { ok: true, url, finalUrl: response.url || url, status: response.status, contentType: 'application/json', body, fromCache: false });
    return JSON.parse(body) as T;
  }

  /** Text (XML) from a public API such as NCBI E-utilities. */
  async text(url: string): Promise<string> {
    const cached = await this.fromCache('api', url);
    if (cached?.ok) return cached.body;
    const { response, body } = await this.apiGet(url, 'application/xml,text/xml,text/plain');
    await this.store('api', { ok: true, url, finalUrl: response.url || url, status: response.status, contentType: response.headers.get('content-type'), body, fromCache: false });
    return body;
  }

  /** JavaScript-rendered page via Playwright. Same robots / politeness / cache rules. */
  async rendered(url: string): Promise<FetchedPage> {
    if (!/^https?:\/\//i.test(url)) return this.refuse(url, 'not an http(s) URL');
    if (isBlockedHost(url)) return this.refuse(url, 'host is on the never-fetch list (Google Scholar / LinkedIn)');
    if (looksLikeLogin(url)) return this.refuse(url, 'login-protected page');
    const cached = await this.fromCache('rendered', url);
    if (cached) return cached;
    const denied = await this.robotsCheck(url);
    if (denied) return this.refuse(url, denied);

    await this.throttle(new URL(url).hostname);
    const { renderPage } = await import('./browser.js');
    try {
      const result = await renderPage(url);
      if (isBlockedHost(result.finalUrl)) return this.refuse(url, 'redirected to a never-fetch host');
      if (looksLikeLogin(result.finalUrl) || LOGIN_PAGE.test(result.html)) return this.refuse(url, 'login-protected page');
      const page: FetchedPage = {
        ok: result.status >= 200 && result.status < 300,
        url,
        finalUrl: result.finalUrl,
        status: result.status,
        contentType: 'text/html',
        body: result.html,
        fromCache: false,
        reason: result.status >= 400 ? `HTTP ${result.status}` : undefined,
      };
      if (page.ok) await this.store('rendered', page);
      return page;
    } catch (error) {
      return this.refuse(url, `render failed: ${errorMessage(error)}`);
    }
  }
}

export const fetcher = new PoliteFetcher();
