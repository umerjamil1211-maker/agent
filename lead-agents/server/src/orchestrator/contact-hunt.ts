import { contactsFromSnippet } from '../agents/social.js';
import { hostname } from '../agents/web-hunter.js';
import { baseDomain, isGenericEmail, normalizePhone, verifyMx } from '../lib/contact.js';
import { extractContacts } from '../lib/extract.js';
import { fetcher, isBlockedHost } from '../lib/fetcher.js';
import { anyCountryName } from '../lib/regions.js';
import { searchWeb, type SearchResult } from '../lib/search.js';
import { errorMessage, normalizeText, truncate } from '../lib/util.js';
import { MAX_CONTACTS_PER_KIND, isFatalError, type EmailFinding, type PhoneFinding, type Prospect, type RunContext } from './types.js';

/**
 * Phone & email hunter for business leads.
 *
 * Runs when the business's own website printed no phone or no email (or it has no website). Several
 * web searches go out at once (phone, contact number, email, the company's mail domain); the phones
 * and emails printed next to the business's name in the results are taken, and when that is not
 * enough the hunter opens the best listing pages (directories, chambers, maps listings) in parallel and
 * reads them. Social networks are never opened.
 */

/** Listing pages the hunter may open per lead when the result snippets were not enough. */
const MAX_PAGES = 3;
const RESULTS_PER_SEARCH = 8;
const SOCIAL = /(facebook|instagram|linkedin|tiktok|reddit|twitter|x)\.com/i;

export interface HuntResult {
  phones: PhoneFinding[];
  emails: EmailFinding[];
  searches: number;
  pagesRead: number;
}

function needsPhone(p: Prospect): boolean {
  return !p.phone || p.phone.isGeneric;
}

/** The searches for what is missing, each a different angle so they find different pages. */
export function contactQueries(company: string, country: string | undefined, domain: string | undefined, want: { phone: boolean; email: boolean }): string[] {
  const where = country ? (anyCountryName(country) ?? '') : '';
  const q: string[] = [];
  if (want.phone) {
    q.push(`"${company}" phone ${where}`.trim());
    q.push(`"${company}" contact number address ${where}`.trim());
  }
  if (want.email) {
    q.push(`"${company}" email ${where}`.trim());
    // Its own domain's addresses; on a store or directory (amazon.com) that would find strangers.
    if (domain && !/(^|\.)(amazon|goodreads|facebook|instagram|linkedin|youtube|wikipedia|google|apple|x|twitter|tiktok|yelp)\./i.test(domain)) q.push(`"@${domain}"`);
    else q.push(`"${company}" official website contact`);
  }
  return [...new Set(q)];
}

/** Does this email belong to the business: its own domain, or a free-mail inbox printed next to its name. */
function ownEmail(email: string, domain: string | undefined, nextToName: boolean): boolean {
  const at = email.split('@')[1] ?? '';
  if (domain && baseDomain(at) === baseDomain(domain)) return true;
  return nextToName && (/^(gmail|yahoo|hotmail|outlook|live|icloud)\./i.test(at) || !domain);
}

/**
 * Hunt the missing phone and/or email of a business lead. Fills `p` and returns what was found.
 * Search errors other than fatal ones (credits, keys) are absorbed: the lead goes on with what it has.
 */
export async function huntBusinessContact(p: Prospect, ctx: RunContext, worker: string, agent: 'phone' = 'phone'): Promise<HuntResult> {
  const company = (p.post ? p.post.business : undefined) || p.author.institution || p.author.name;
  const country = p.author.country ?? undefined;
  const domain = p.author.institutionDomain ?? (p.website ? hostname(p.website) : undefined);
  const want = { phone: needsPhone(p), email: !p.email };
  const result: HuntResult = { phones: [], emails: [], searches: 0, pagesRead: 0 };
  const w = { worker };
  if (!company || normalizeText(company).length < 3 || (!want.phone && !want.email)) return result;

  const lookingFor = want.phone && want.email ? 'phone and email' : want.phone ? 'phone' : 'email';
  const queries = contactQueries(company, country, domain, want);
  await ctx.emit(agent, 'contact_hunt', `Hunting the ${lookingFor} of ${company}: ${queries.length} searches at once`, { data: { company, queries, ...w } });

  // 1. Every search at once.
  const settled = await Promise.allSettled(queries.map((q) => searchWeb(q, { max: RESULTS_PER_SEARCH })));
  const results: { query: string; r: SearchResult }[] = [];
  for (const [i, s] of settled.entries()) {
    if (s.status === 'rejected') {
      if (isFatalError(s.reason)) throw s.reason;
      ctx.stats.errors += 1;
      await ctx.emit(agent, 'search_failed', `Search failed for ${company}: ${errorMessage(s.reason)}`, { level: 'warn', data: w });
      continue;
    }
    result.searches += 1;
    for (const r of s.value) results.push({ query: queries[i]!, r });
  }

  const key = normalizeText(company);
  const phones = new Map<string, PhoneFinding>();
  const emails = new Map<string, EmailFinding>();
  const addPhone = (raw: string, sourceUrl: string) => {
    const n = normalizePhone(raw, country);
    if (!n?.valid || phones.has(n.e164)) return;
    phones.set(n.e164, { value: n.e164, raw, sourceUrl, sourceType: 'WEB_PAGE', isGeneric: false });
  };
  const addEmail = (value: string, sourceUrl: string, nextToName: boolean) => {
    const email = value.toLowerCase();
    if (emails.has(email) || !ownEmail(email, domain, nextToName)) return;
    emails.set(email, { value: email, raw: value, method: 'text', sourceUrl, sourceType: 'WEB_PAGE', isGeneric: isGenericEmail(email), verified: false, domainMismatch: false });
  };

  // 2. Contacts printed next to the business's name in the result snippets.
  const readable: SearchResult[] = [];
  const seenUrls = new Set<string>();
  for (const { r } of results) {
    if (SOCIAL.test(r.url) || isBlockedHost(r.url)) continue;
    const text = `${r.title} ${r.snippet}`;
    const names = normalizeText(text).includes(key);
    const found = contactsFromSnippet(text, country);
    if (names) {
      if (want.phone) found.phones.forEach((ph) => addPhone(ph, r.url));
    }
    if (want.email) found.emails.forEach((e) => addEmail(e, r.url, names));
    if (names && !seenUrls.has(r.url)) {
      seenUrls.add(r.url);
      readable.push(r);
    }
  }

  // 3. Not enough: open the best listing pages that name the business, in parallel.
  const stillPhone = want.phone && phones.size === 0;
  const stillEmail = want.email && emails.size === 0;
  if ((stillPhone || stillEmail) && readable.length) {
    const own = domain ? baseDomain(domain) : undefined;
    // The business's own site was read already by the researcher: listings elsewhere first.
    const pages = readable.filter((r) => !own || baseDomain(hostname(r.url)) !== own).slice(0, MAX_PAGES);
    const read = await Promise.allSettled(
      pages.map(async (r) => {
        const page = await fetcher.page(r.url);
        if (!page.ok) return null;
        return { url: page.finalUrl, extraction: extractContacts(page.body, page.finalUrl) };
      }),
    );
    for (const s of read) {
      if (s.status !== 'fulfilled' || !s.value) continue;
      result.pagesRead += 1;
      const { url, extraction } = s.value;
      await ctx.emit(agent, 'page_fetched', `Read ${truncate(url, 90)}`, { data: { url, ...w } });
      // A listing page names many businesses: only take it when it is about this one (few contacts on it).
      const focused = extraction.phones.length + extraction.emails.length <= 6;
      if (!focused) continue;
      if (stillPhone) extraction.phones.filter((ph) => !ph.isFax).forEach((ph) => addPhone(ph.raw, url));
      if (stillEmail) extraction.emails.forEach((e) => addEmail(e.value, url, true));
    }
  }

  // 4. Apply what was found.
  result.phones = [...phones.values()].slice(0, MAX_CONTACTS_PER_KIND);
  result.emails = [...emails.values()].slice(0, MAX_CONTACTS_PER_KIND);
  if (want.phone && result.phones.length) {
    p.phone = result.phones[0];
    p.phones = [...result.phones, ...(p.phones ?? []).filter((ph) => !phones.has(ph.value))].slice(0, MAX_CONTACTS_PER_KIND);
    ctx.stats.withPhone += 1;
    for (const ph of result.phones) {
      await ctx.emit(agent, 'phone_found', `${company}: phone ${ph.raw}`, { level: 'success', data: { phone: ph.value, sourceUrl: ph.sourceUrl, ...w } });
    }
  }
  if (want.email && result.emails.length) {
    await Promise.all(result.emails.map(async (e) => (e.verified = await verifyMx(e.value).catch(() => false))));
    const usable = result.emails.filter((e) => e.verified);
    if (usable.length) {
      p.emails = usable;
      p.email = usable.find((e) => !e.isGeneric) ?? usable[0];
      ctx.stats.withEmail += 1;
      for (const e of usable) {
        await ctx.emit(agent, 'email_found', `${company}: email ${e.value}`, { level: 'success', data: { email: e.value, sourceUrl: e.sourceUrl, ...w } });
      }
    }
  }
  for (const s of [...result.phones, ...result.emails]) {
    if (!p.sources.some((x) => x.url === s.sourceUrl)) p.sources.push({ url: s.sourceUrl, type: 'WEB_PAGE', title: `Found by the phone & email hunter for ${company}` });
  }
  if (!result.phones.length && !result.emails.length) {
    await ctx.emit(agent, 'contact_not_found', `${company}: no ${lookingFor} found in ${result.searches} searches and ${result.pagesRead} pages`, { data: { company, ...w } });
  }
  return result;
}
