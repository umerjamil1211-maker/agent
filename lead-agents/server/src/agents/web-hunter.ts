import { instructionsBlock, instructionsReminder } from '../lib/instructions.js';
import { z } from 'zod';
import { baseDomain, normalizePhone, verifyMx } from '../lib/contact.js';
import type { BrandInfo } from '../lib/brands.js';
import { extractContacts, type PageExtraction } from '../lib/extract.js';
import { fetcher, isBlockedHost } from '../lib/fetcher.js';
import { parseStructured } from '../lib/llm.js';
import { anyCountryName, isoCountry } from '../lib/regions.js';
import { searchWeb, type SearchResult } from '../lib/search.js';
import { truncate } from '../lib/util.js';
import type { EmailFinding, PhoneFinding, SourceRecord } from '../orchestrator/types.js';

/**
 * The web lead hunter: finds customers for brands that do not sell to academic authors (IT, visa,
 * trade ...). The Source strategist planned the web searches; for each result page the model lists
 * the organisations / people on it that could buy from the brand, then a researcher finds each one's
 * own website and reads the email and phone printed on its contact pages. Every contact keeps the
 * page it was read from; nothing is guessed from a name pattern.
 */

/** Never read as a lead page or taken as a company's website. */
const SKIP_HOSTS =
  /(^|\.)(linkedin|facebook|instagram|twitter|x|youtube|tiktok|pinterest|reddit|quora|wikipedia|wikimedia|google|bing|yahoo|amazon|apple|microsoft|glassdoor|indeed|bayt|naukri|gulftalent|play\.google|apps\.apple)\.[a-z.]+$/i;

/** Sites that list many businesses: a good page to find leads on, never a lead's own website. */
const DIRECTORY_HOSTS =
  /(yellowpages|yelp|tripadvisor|zomato|talabat|justdial|clutch|goodfirms|crunchbase|zoominfo|dnb|kompass|europages|opencorporates|bloomberg|reuters|zawya|gulfnews|khaleejtimes|arabnews|thenationalnews|timeoutdubai|cylex|hotfrog|brownbook|dubizzle|propertyfinder|bayut|eventbrite|10times|wikipedia)\./i;

export interface WebPage {
  url: string;
  title: string;
  text: string;
  emails: PageExtraction['emails'];
  phones: PageExtraction['phones'];
  /** Links to other sites: "anchor text -> url". */
  outbound: { text: string; href: string }[];
  /** The listing's next page on the same site ("Next ›" link), when the page has one. */
  next?: string;
  /** Links to other pages of the same site (its subdomains too): "anchor text -> url", without #fragments. */
  internal?: { text: string; href: string }[];
}

/** The site a host belongs to, for same-site checks: "getpublished.penguin.co.uk" and "penguin.co.uk" are one site. */
function siteOf(host: string): string {
  const parts = host.split('.');
  const twoPart = /^(co|com|org|net|ac|gov|edu)\.[a-z]{2}$/i.test(parts.slice(-2).join('.'));
  return parts.slice(twoPart ? -3 : -2).join('.');
}

const NEXT_TEXT = /^(next( page)?|next\s*[›»>→]|[›»>→]|older( posts| entries)?|more results)$/i;

/** The same-site link a listing labels "Next", else undefined. */
export function nextLink(links: readonly { text: string; href: string }[], pageUrl: string): string | undefined {
  const own = hostname(pageUrl);
  const current = pageUrl.replace(/#.*$/, '');
  for (const link of links) {
    const text = link.text.replace(/\s+/g, ' ').trim();
    if (!NEXT_TEXT.test(text)) continue;
    const href = link.href.replace(/#.*$/, '');
    if (hostname(href) === own && href !== current) return href;
  }
  return undefined;
}

export interface WebCandidate {
  company: string;
  person?: string;
  role?: string;
  website?: string;
  country?: string;
  signal: string;
  email?: string;
  phone?: string;
  /** The page the model read this lead from. */
  sourceUrl: string;
  sourceTitle: string;
  /** The planned web search that surfaced the page, as written in the plan (without the added country). */
  query?: string;
  /** A person's post, not a business: do not look up a website by this name. */
  noSiteSearch?: boolean;
  /** A buyer who asked in a public post: kept as a lead even with no email or phone (reply on the post). */
  keepWithoutContact?: boolean;
}

export function hostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** A search result worth reading for leads: not a social network, not the brand's own site. */
export function readableResult(result: SearchResult, ownHost: string): boolean {
  const host = hostname(result.url);
  if (!host || isBlockedHost(result.url) || SKIP_HOSTS.test(host)) return false;
  if (ownHost && (host === ownHost || host.endsWith(`.${ownHost}`))) return false;
  return !/\.(pdf|docx?|xlsx?|pptx?)$/i.test(new URL(result.url).pathname);
}

export async function readWebPage(url: string): Promise<WebPage | null> {
  const page = await fetcher.page(url);
  if (!page.ok) return null;
  return webPageFrom(page);
}

/** Sites whose pages are built by JavaScript: read with the browser from then on. Null = not known yet. */
const rendersWithScript = new Map<string, boolean>();
let browserMissing = false;

/** A page that came back nearly empty or without its own links: probably built by JavaScript. */
export function looksScriptBuilt(page: WebPage | null): boolean {
  return !page || page.text.length < 1500 || (page.internal?.length ?? 0) < 10;
}

/**
 * Reads a page the way the site needs: plain first; when the page comes back nearly empty or
 * without its own links, again with the browser (JavaScript run). The site is remembered, so
 * later pages of a JavaScript site go to the browser at once.
 */
export async function readSitePage(url: string): Promise<WebPage | null> {
  const host = hostname(url);
  const known = rendersWithScript.get(host);
  const plain = known ? null : await readWebPage(url).catch(() => null);
  if (browserMissing || (known === false) || (!known && !looksScriptBuilt(plain))) return plain;
  let fetched: Awaited<ReturnType<typeof fetcher.rendered>> | null = null;
  try {
    fetched = await fetcher.rendered(url);
  } catch {
    fetched = null;
  }
  if (!fetched?.ok) {
    if (fetched?.reason?.includes('Playwright')) browserMissing = true;
    return plain ?? (known ? await readWebPage(url).catch(() => null) : null);
  }
  const rendered = webPageFrom(fetched);
  const better = !plain || rendered.text.length + (rendered.internal?.length ?? 0) * 40 > (plain.text.length + (plain.internal?.length ?? 0) * 40) * 1.3;
  if (known === undefined) rendersWithScript.set(host, better);
  return better ? rendered : plain;
}

function webPageFrom(page: { body: string; finalUrl: string }): WebPage {
  const extraction = extractContacts(page.body, page.finalUrl);
  const own = hostname(page.finalUrl);
  const outbound: WebPage['outbound'] = [];
  const seen = new Set<string>();
  for (const link of extraction.links) {
    const host = hostname(link.href);
    if (!host || host === own || SKIP_HOSTS.test(host) || seen.has(host)) continue;
    seen.add(host);
    outbound.push({ text: link.text.replace(/\s+/g, ' ').trim().slice(0, 80), href: link.href });
  }
  const site = siteOf(own);
  const internal: NonNullable<WebPage['internal']> = [];
  const seenInternal = new Set<string>([page.finalUrl.replace(/#.*$/, '')]);
  for (const link of extraction.links) {
    const host = hostname(link.href);
    if (!host || siteOf(host) !== site || !/^https?:/i.test(link.href)) continue;
    const href = link.href.replace(/#.*$/, '');
    if (seenInternal.has(href)) continue;
    seenInternal.add(href);
    internal.push({ text: link.text.replace(/\s+/g, ' ').trim().slice(0, 80), href });
    if (internal.length >= 500) break;
  }
  return {
    url: page.finalUrl,
    title: extraction.title || page.finalUrl,
    text: extraction.text,
    emails: extraction.emails,
    phones: extraction.phones.filter((p) => !p.isFax),
    outbound: outbound.slice(0, 60),
    next: nextLink(extraction.links, page.finalUrl),
    internal,
  };
}

const CandidateSchema = z.object({
  leads: z.array(
    z.object({
      company: z.string(),
      person: z.string(),
      role: z.string(),
      website: z.string(),
      country: z.string(),
      signal: z.string(),
      email: z.string(),
      phone: z.string(),
      date: z.string(),
    }),
  ),
});

export function brandBrief(brand: BrandInfo): string {
  return [
    `Client: ${brand.name} (${brand.websiteUrl})`,
    brand.summary ? `What it does: ${brand.summary}` : '',
    `It sells: ${brand.services.map((s) => s.name).join(', ')}`,
    brand.idealCustomers.length ? `Its customers: ${brand.idealCustomers.join('; ')}` : '',
    brand.buyingSignals.length ? `Signs a customer needs it now: ${brand.buyingSignals.join('; ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Tells a search planner what this run already searched, so a new plan reaches other buyers. */
export function avoidNote(avoid: readonly string[], what: string): string {
  if (!avoid.length) return '';
  return `\n\nThese ${what} were already searched in this run and the team still needs more customers: ${avoid.slice(-40).join('; ')}. Give DIFFERENT ${what} that reach other buyers; never repeat or merely reword one of these.`;
}

const EXTRACT_PROMPT =`You are a lead researcher. From ONE web page, list the organisations (or named people) on it that could become CUSTOMERS of the client described below.

Rules:
- Only organisations or people actually named on the page. At most 8, the most likely buyers first.
- NOT the client itself, NOT its competitors (businesses that sell the same service as the client), NOT the news site, directory or blog that published the page, NOT government bodies unless they buy such services.
- NEVER a business in the client's own line of work, even with a different speciality: for a software / IT client that means every software house, IT company, web or app agency, SaaS vendor, IT staffing firm or tracking / telematics provider. They build such things themselves and would never buy them.
- NEVER a company because it is hiring people who do the client's kind of work (developers, engineers, consultants in the client's field): that company does the work itself. NEVER job boards, salary surveys, tech news sites, rankings or trade associations that only write about the field.
- company: the organisation's name exactly as printed. person: a person named on the page as working there, else "". role: that person's title, else "".
- website: the organisation's own website ONLY if it appears in the page's links or text, else "".
- country: ISO-2 code if the page makes it clear, else "".
- signal: one sentence, from the page, why they may need the client now (e.g. "Opening a new branch in Riyadh in March").
- email / phone: ONLY if printed on the page next to this organisation, exactly as printed, else "".
- date: when the page says the signal happened or was published, as YYYY-MM or YYYY, else "".
- Skip signals the page dates more than a year before today: old news is no reason to contact anyone now.
- If nobody on the page is a plausible customer, return an empty list.`;

/** The lead finder's system prompt for one brand. */
export function finderPrompt(brand: BrandInfo): string {
  return `${EXTRACT_PROMPT}\n\n${brandBrief(brand)}${instructionsBlock(brand, 'finder')}`;
}

/** Ask the model which organisations on a page could buy from the brand. Contacts are checked against the page. */
/** Added when the page is one the team picked as its lead list: it is the market, not a page to second-guess. */
export const TEAM_LIST_NOTE = `

THE TEAM PICKED THIS PAGE AS ITS LIST OF LEADS. Here these rules win over the fit rules above:
- List every person or organisation on it that the team's instructions describe (for a store's book list: each book's author; two authors = two leads), up to 8, the newest first.
- company: the PERSON's or organisation's name exactly as printed (the name after "by"). NEVER a book title, series name ("Zodiac Academy", "Assassin Series"), publisher imprint or character: skip an entry whose author is not named.
- Do NOT judge whether they need the client's service or are too well known, too successful or already published: the team chose this list, it decides who to contact.
- An email or phone does NOT have to be on this page: other agents look up each lead's contacts afterwards on the wider web. "Only on this link" means the LEADS come from this page, not their contacts.
- Leave out only the site itself, its own sponsored ads and the client's competitors.
- signal: what the page shows about them (e.g. "New Kindle book 'Title', 2026"); date: when it came out if the page says, else "".`;

export async function spotCandidates(page: WebPage, brand: BrandInfo, opts: { parts?: number; teamList?: boolean } = {}): Promise<WebCandidate[]> {
  const links = page.outbound.map((l) => `- ${l.text || '(link)'} -> ${l.href}`).join('\n');
  // A long listing (a store's search results, a member list) is read in parts: its first 6000
  // characters are often only menus, and the names come after them.
  const parts = textParts(page.text, PART_CHARS, Math.max(1, opts.parts ?? 1));
  const out: WebCandidate[] = [];
  const seen = new Set<string>();
  for (const [i, text] of parts.entries()) {
    const parsed = await parseStructured(CandidateSchema, 'page_leads', [
      { role: 'system', content: finderPrompt(brand) },
      {
        role: 'user',
        content: `Today is ${new Date().toISOString().slice(0, 10)}.
Page: ${page.title}\nURL: ${page.url}${parts.length > 1 ? `\n(Part ${i + 1} of ${parts.length} of this page)` : ''}${opts.teamList ? TEAM_LIST_NOTE : ''}\n\n${text}${links && i === 0 ? `\n\nLinks to other sites on this page:\n${truncate(links, 2500)}` : ''}${instructionsReminder(brand, 'finder')}`,
      },
    ]);
    for (const c of cleanCandidates(parsed.leads, page, brand)) {
      const key = c.company.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
  }
  return out;
}

const PART_CHARS = 6000;

/** The page's text cut into at most `max` parts of about `size` characters, on line breaks. */
export function textParts(text: string, size: number, max: number): string[] {
  if (max <= 1 || text.length <= size) return [truncate(text, size)];
  const parts: string[] = [];
  let rest = text;
  while (rest.length && parts.length < max) {
    if (rest.length <= size) {
      parts.push(rest);
      break;
    }
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size * 0.6) cut = size;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  return parts.filter((p) => p.trim().length > 50);
}

/**
 * Keep only what the page supports: a website must be one of the page's links (or the page's own
 * site), an email / phone must be printed on the page. The model's words are never taken on trust.
 */
/** Text the model copied with its HTML entities ("Pedersen &amp; Partners"). */
export function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;|&rsquo;|&#8217;/gi, '’')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

export function cleanCandidates(raw: z.infer<typeof CandidateSchema>['leads'], page: WebPage, brand: BrandInfo): WebCandidate[] {
  const ownHost = hostname(brand.websiteUrl);
  const linkHosts = new Map(page.outbound.map((l) => [hostname(l.href), l.href]));
  const pageEmails = new Set(page.emails.map((e) => e.value));
  const pageText = page.text.toLowerCase();
  const out: WebCandidate[] = [];
  const seen = new Set<string>();
  const oldestYear = new Date().getFullYear() - 1;
  for (const lead of raw) {
    const company = decodeEntities(lead.company).replace(/\s+/g, ' ').trim();
    // Old news is no buying signal: a lead whose signal is dated before last year is dropped.
    const year = Number(lead.date.match(/(19|20)\d{2}/)?.[0] ?? 0);
    if (year && year < oldestYear) continue;
    if (company.length < 2 || company.length > 120) continue;
    const key = company.toLowerCase();
    if (seen.has(key) || key === brand.name.toLowerCase()) continue;
    seen.add(key);

    let website: string | undefined;
    const host = hostname(/^https?:\/\//i.test(lead.website) ? lead.website : `https://${lead.website}`);
    if (lead.website.trim() && host && !SKIP_HOSTS.test(host) && host !== ownHost) {
      if (linkHosts.has(host)) website = `https://${host}`;
      else if (host === hostname(page.url) && !DIRECTORY_HOSTS.test(host)) website = `https://${host}`;
      else if (pageText.includes(host)) website = `https://${host}`;
    }
    const email = lead.email.trim().toLowerCase();
    const phone = lead.phone.trim();
    const digits = phone.replace(/\D/g, '');
    out.push({
      company,
      person: decodeEntities(lead.person).trim() || undefined,
      role: decodeEntities(lead.role).trim() || undefined,
      website,
      country: isoCountry(lead.country),
      signal: truncate(decodeEntities(lead.signal).trim() || `Listed on ${page.title}`, 280),
      email: email && pageEmails.has(email) ? email : undefined,
      phone: digits.length >= 7 && page.phones.some((p) => p.raw.replace(/\D/g, '').endsWith(digits.slice(-7))) ? phone : undefined,
      sourceUrl: page.url,
      sourceTitle: page.title,
    });
  }
  return out.slice(0, 8);
}

const GENERIC_NAME_WORDS = new Set([
  'the', 'and', 'company', 'co', 'group', 'llc', 'ltd', 'limited', 'inc', 'corp', 'corporation', 'fze', 'fzco', 'fz', 'est', 'establishment',
  'trading', 'services', 'service', 'solutions', 'international', 'global', 'holding', 'holdings', 'enterprises', 'enterprise', 'general',
  'restaurant', 'cafe', 'hotel', 'clinic', 'center', 'centre', 'school', 'academy', 'agency', 'consultancy', 'consulting', 'dubai', 'uae',
  'saudi', 'arabia', 'riyadh', 'doha', 'qatar', 'kuwait', 'oman', 'bahrain', 'muscat', 'abu', 'dhabi', 'jeddah', 'sharjah', 'for', 'of', 'al', 'el',
]);

/** Distinctive words of a company name ("Al Noor Trading LLC" -> ["noor"]). */
export function nameTokens(company: string): string[] {
  return company
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !GENERIC_NAME_WORDS.has(w));
}

/** Does this search result look like the company's own website? */
export function looksLikeOwnSite(company: string, result: SearchResult): boolean {
  const host = hostname(result.url);
  if (!host || SKIP_HOSTS.test(host) || DIRECTORY_HOSTS.test(host)) return false;
  const tokens = nameTokens(company);
  if (!tokens.length) return false;
  const compactHost = host.replace(/[^a-z0-9]/g, '');
  const title = result.title.toLowerCase();
  const inHost = tokens.filter((t) => compactHost.includes(t)).length;
  const inTitle = tokens.filter((t) => title.includes(t)).length;
  return inHost >= 1 && inHost + inTitle >= Math.min(2, tokens.length);
}

/** The company's own website: the one the page linked, else the first search result that is clearly it. */
export async function findCompanySite(candidate: WebCandidate): Promise<{ url: string; query?: string } | null> {
  if (candidate.website) return { url: candidate.website };
  const where = candidate.country ? ` ${anyCountryName(candidate.country) ?? ''}` : '';
  const query = `${candidate.company}${where} official website`.trim();
  const results = await searchWeb(query, { max: 6 });
  const hit = results.find((r) => looksLikeOwnSite(candidate.company, r));
  return hit ? { url: `https://${hostname(hit.url)}`, query } : null;
}

/** Inboxes that do not buy services: jobs, press, privacy, bookings, loyalty, no-reply. */
const NOT_A_BUYER_INBOX =
  /^(careers?|jobs?|hr|recruit\w*|talent|press|media|news|pr|privacy|dpo|gdpr|legal|compliance|abuse|no-?reply|donotreply|webmaster|postmaster|loyalty|rewards|reservations?|bookings?|tickets?|complaints?|feedback|unsubscribe)([._-]|\d|$)/i;

/** 0 = a person, 1 = sales / business inbox, 2 = general inbox. */
export function inboxRank(email: string): number {
  const local = (email.split('@')[0] ?? '').toLowerCase();
  if (/^(sales|business|partnerships?|marketing|projects?|procurement|purchasing|ceo|founder|director|management)([._-]|\d|$)/.test(local)) return 1;
  if (/^(info|contact|hello|hi|admin|office|enquir\w*|inquir\w*|support|general|mail|team)([._-]|\d|$)/.test(local)) return 2;
  return 0;
}

const CONTACT_LINK = /(contact|about|team|get-in-touch|reach-us|enquir|inquir|support|location|office|branches)/i;

/** Email and phone printed on the company's site (home page plus up to two contact / about pages). */
export async function contactsFromSite(
  website: string,
  country: string | undefined,
  onPage: (url: string) => Promise<void> = async () => undefined,
): Promise<{ emails: EmailFinding[]; phones: PhoneFinding[]; pages: SourceRecord[]; title?: string; about?: string }> {
  const siteHost = hostname(website);
  const siteBase = baseDomain(siteHost);
  const emails = new Map<string, EmailFinding>();
  const phones = new Map<string, PhoneFinding>();
  const pages: SourceRecord[] = [];
  let title: string | undefined;

  const read = async (url: string) => {
    const page = await fetcher.page(url);
    if (!page.ok) return null;
    const extraction = extractContacts(page.body, page.finalUrl);
    pages.push({ url: page.finalUrl, type: 'WEB_PAGE', title: extraction.title || undefined });
    title ??= extraction.title || undefined;
    await onPage(page.finalUrl);
    for (const e of extraction.emails) {
      const domain = e.value.split('@')[1] ?? '';
      // The company's own inbox (or a free-mail address it prints): a web designer's credit address is not.
      const own = baseDomain(domain) === siteBase || /^(gmail|yahoo|hotmail|outlook|live|icloud)\./i.test(domain);
      if (!own || emails.has(e.value)) continue;
      emails.set(e.value, {
        value: e.value,
        raw: e.raw,
        method: e.method,
        sourceUrl: page.finalUrl,
        sourceType: 'WEB_PAGE',
        // A business lead's published company inbox (info@, sales@) is a valid business contact.
        isGeneric: false,
        verified: false,
        domainMismatch: false,
      });
    }
    for (const p of extraction.phones) {
      if (p.isFax) continue;
      const normalized = normalizePhone(p.raw, country);
      if (!normalized?.valid || phones.has(normalized.e164)) continue;
      phones.set(normalized.e164, {
        value: normalized.e164,
        raw: p.raw,
        sourceUrl: page.finalUrl,
        sourceType: 'WEB_PAGE',
        isGeneric: false,
      });
    }
    return extraction;
  };

  const home = await read(website);
  // What the business says about itself on its home page: the competitor check reads it.
  const about = home ? truncate([home.title, home.text.replace(/\s+/g, ' ').trim()].filter(Boolean).join('\n'), 3000) : undefined;
  if (home) {
    const next = home.links
      .filter((l) => hostname(l.href) === siteHost && CONTACT_LINK.test(`${l.text} ${l.href}`))
      .map((l) => l.href.split('#')[0]!)
      .filter((href, i, all) => href !== website && all.indexOf(href) === i)
      .sort((a, b) => Number(/contact/i.test(b)) - Number(/contact/i.test(a)))
      .slice(0, 2);
    for (const href of next) {
      if (emails.size >= 3 && phones.size >= 2) break;
      await read(href).catch(() => null);
    }
  }

  // Personal addresses first, then the sales / contact inbox; inboxes that never buy (careers, press,
  // privacy, reservations ...) are dropped. MX is checked so a dead domain is flagged.
  const orderedEmails = [...emails.values()]
    .filter((e) => !NOT_A_BUYER_INBOX.test(e.value.split('@')[0] ?? ''))
    .sort((a, b) => inboxRank(a.value) - inboxRank(b.value));
  for (const e of orderedEmails.slice(0, 3)) e.verified = await verifyMx(e.value).catch(() => false);
  return { emails: orderedEmails.slice(0, 3), phones: [...phones.values()].slice(0, 3), pages, title, about };
}

const PLACES =
  /\b(dubai|abu dhabi|sharjah|ajman|riyadh|jeddah|dammam|khobar|mecca|makkah|medina|doha|kuwait|manama|muscat|karachi|lahore|islamabad|london|manchester|new york|toronto|sydney|melbourne|singapore|cairo|istanbul|uae|ksa|gcc|gulf|europe|usa|uk)\b/i;

/** Does the query already say where (a country or a city)? */
export function queryNamesPlace(query: string): boolean {
  if (PLACES.test(query)) return true;
  const lower = query.toLowerCase();
  return COUNTRY_NAMES.some((name) => lower.includes(name));
}

const COUNTRY_NAMES = (() => {
  const names: string[] = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const name = anyCountryName(String.fromCharCode(a, b));
      if (name && name.length > 4) names.push(name.toLowerCase());
    }
  }
  return names;
})();

const GULF = ['SA', 'AE', 'QA', 'BH', 'OM', 'KW'];
/** Cities and short names the searches use, and the countries they are in. */
const PLACE_COUNTRIES: [RegExp, string[]][] = [
  [/\b(dubai|abu dhabi|sharjah|ajman|uae|emirates)\b/i, ['AE']],
  [/\b(riyadh|jeddah|dammam|khobar|mecca|makkah|medina|ksa)\b/i, ['SA']],
  [/\bdoha\b/i, ['QA']],
  [/\bkuwait\b/i, ['KW']],
  [/\bmanama\b/i, ['BH']],
  [/\bmuscat\b/i, ['OM']],
  [/\b(karachi|lahore|islamabad)\b/i, ['PK']],
  [/\b(london|manchester|uk|britain)\b/i, ['GB']],
  [/\b(new york|usa)\b/i, ['US']],
  [/\btoronto\b/i, ['CA']],
  [/\b(sydney|melbourne)\b/i, ['AU']],
  [/\bsingapore\b/i, ['SG']],
  [/\bcairo\b/i, ['EG']],
  [/\bistanbul\b/i, ['TR']],
  [/\b(gcc|gulf)\b/i, GULF],
];

/** The countries a query names (by country name, city or short name); [] when it names none we know. */
export function countriesNamed(query: string): string[] {
  const lower = query.toLowerCase();
  const out = new Set<string>();
  for (const [pattern, codes] of PLACE_COUNTRIES) if (pattern.test(query)) codes.forEach((c) => out.add(c));
  for (const [code, name] of COUNTRY_CODES_BY_NAME) if (lower.includes(name)) out.add(code);
  return [...out];
}

const COUNTRY_CODES_BY_NAME = (() => {
  const list: [string, string][] = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const name = anyCountryName(code);
      if (name && name.length > 4) list.push([code, name.toLowerCase()]);
    }
  }
  return list;
})();

/**
 * The searches to run for a planned query: as written when it already names a place, else once per
 * market country (or once, worldwide, when the brand has no market countries).
 * Strict (the team limited the brand to these countries): a query that names only other places is
 * dropped, and one that names an allowed country runs as written for that country.
 */
export function localizedQueries(query: string, countries: readonly string[], strict = false): { query: string; country?: string; base: string }[] {
  if (strict && countries.length && queryNamesPlace(query)) {
    const named = countriesNamed(query);
    const inside = named.filter((c) => countries.includes(c));
    if (inside.length) return [{ query, ...(inside.length === 1 ? { country: inside[0] } : {}), base: query }];
    if (named.length) return [];
    // A place we cannot place (e.g. "Europe"): add each allowed country so the results stay inside.
  } else if (!countries.length || queryNamesPlace(query)) {
    return [{ query, base: query }];
  }
  return countries.map((country) => ({ query: `${query} ${anyCountryName(country) ?? country}`, country, base: query }));
}

export { DIRECTORY_HOSTS, SKIP_HOSTS };
