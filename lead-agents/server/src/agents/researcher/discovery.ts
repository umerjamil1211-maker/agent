import { randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import { config } from '../../config.js';
import { fetcher } from '../../lib/fetcher.js';
import { emailMatchesAuthor, isGenericEmail, normalizePhone } from '../../lib/contact.js';
import { daysAgo, errorMessage, hostOf, isoDate, normalizeDoi, normalizeName, normalizeOrcid, normalizeText } from '../../lib/util.js';
import { countryName } from '../../lib/regions.js';
import type { Prospect, RunContext, SourceKey } from '../../orchestrator/types.js';

export interface DiscoveryParams {
  topics: string[];
  countries: string[]; // ISO2, empty = any
  sinceDays: number;
  perSource: number;
  /** 1-based result page, so a run can keep going until it reaches its lead target. */
  page?: number;
}

export function newProspect(input: Omit<Prospect, 'key' | 'sources' | 'enrichAttempts'> & { sources?: Prospect['sources'] }): Prospect {
  return { key: randomUUID(), enrichAttempts: 1, ...input, sources: input.sources ?? [] };
}

// ---------------------------------------------------------------- ROR (institution -> domain, country)

interface RorMatch {
  name: string;
  domain?: string;
  country?: string;
  rorId: string;
}

interface RorV2Response {
  items?: {
    chosen?: boolean;
    score?: number;
    organization?: {
      id: string;
      names?: { value: string; types?: string[] }[];
      links?: { type?: string; value?: string }[];
      domains?: string[];
      locations?: { geonames_details?: { country_code?: string } }[];
    };
  }[];
}

const rorCache = new Map<string, Promise<RorMatch | undefined>>();

const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'US', 'u s a': 'US', 'united states of america': 'US', 'u s': 'US',
  uk: 'GB', 'united kingdom': 'GB', england: 'GB', scotland: 'GB', wales: 'GB', 'northern ireland': 'GB',
  'p r china': 'CN', 'pr china': 'CN', 'people s republic of china': 'CN',
  korea: 'KR', 'south korea': 'KR', 'republic of korea': 'KR',
  turkey: 'TR', turkiye: 'TR', 'viet nam': 'VN', 'russian federation': 'RU', 'czech republic': 'CZ',
  'the netherlands': 'NL', 'iran islamic republic of': 'IR', 'ivory coast': 'CI',
  uae: 'AE', 'u a e': 'AE', emirates: 'AE', 'the united arab emirates': 'AE', 'abu dhabi': 'AE', dubai: 'AE', sharjah: 'AE',
  ksa: 'SA', 'k s a': 'SA', saudi: 'SA', 'kingdom of saudi arabia': 'SA', riyadh: 'SA', jeddah: 'SA', dammam: 'SA',
  'state of qatar': 'QA', doha: 'QA', 'kingdom of bahrain': 'BH', manama: 'BH',
  'sultanate of oman': 'OM', muscat: 'OM', 'state of kuwait': 'KW', 'kuwait city': 'KW',
};

let regionNames: Map<string, string> | null = null;

/** ISO code for a country named in free text ("China", "P.R. China", "USA"), if any. */
export function countryCodeFromText(text: string): string | undefined {
  const norm = normalizeText(text);
  if (!norm) return undefined;
  if (COUNTRY_ALIASES[norm]) return COUNTRY_ALIASES[norm];
  if (!regionNames) {
    regionNames = new Map();
    const display = new Intl.DisplayNames(['en'], { type: 'region' });
    for (let a = 65; a <= 90; a++) {
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        try {
          const name = display.of(code);
          if (name && name !== code) regionNames.set(normalizeText(name), code);
        } catch {
          /* not a region code */
        }
      }
    }
  }
  return regionNames.get(norm);
}

/** Words that do not tell one organisation from another. */
const GENERIC_ORG_WORDS = new Set(
  'university universidad universite universitat college institute institution school faculty department dept hospital hospitals clinic clinics medical medicine health healthcare services service center centre city national international research sciences science technology general specialist specialty military group company ltd inc gmbh llc corporation ministry kingdom state republic united arab emirates saudi arabia qatar bahrain oman kuwait the and for with from'.split(' '),
);

function distinctiveWords(text: string): Set<string> {
  return new Set(normalizeText(text).split(' ').filter((w) => w.length >= 3 && !GENERIC_ORG_WORDS.has(w)));
}

/**
 * Does a ROR organisation plausibly name the affiliation? At least one distinctive word (not
 * "hospital", not a country) must be shared. Stops "Al Qassimi Hospital, United Arab Emirates"
 * from matching "Intel (United Arab Emirates)" on the country name alone.
 */
export function rorNameFits(affiliation: string, names: string[]): boolean {
  const wanted = distinctiveWords(affiliation);
  if (!wanted.size) return false;
  return names.some((n) => [...distinctiveWords(n)].some((w) => wanted.has(w)));
}

/**
 * ROR lookup. With a country hint (from the affiliation text) a match is accepted only if ROR
 * places the organisation in that country: no domain is better than another country's domain.
 */
export function lookupRor(affiliation: string, countryHint?: string): Promise<RorMatch | undefined> {
  const key = `${countryHint ?? ''}|${affiliation.toLowerCase().slice(0, 300)}`;
  let cached = rorCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const data = await fetcher.json<RorV2Response>(`https://api.ror.org/v2/organizations?affiliation=${encodeURIComponent(affiliation.slice(0, 300))}`);
        const items = data.items ?? [];
        const countryOf = (i: (typeof items)[number]) => i.organization?.locations?.[0]?.geonames_details?.country_code?.toUpperCase();
        const fits = (i: (typeof items)[number]) => rorNameFits(affiliation, (i.organization?.names ?? []).map((n) => n.value));
        const best = (countryHint
          ? items.find((i) => i.chosen && countryOf(i) === countryHint) ??
            items.find((i) => (i.score ?? 0) >= 0.8 && countryOf(i) === countryHint)
          : items.find((i) => i.chosen) ?? items.find((i) => (i.score ?? 0) >= 0.9));
        const org = best && fits(best) ? best.organization : undefined;
        if (!org) return undefined;
        const website = org.links?.find((l) => l.type === 'website')?.value;
        const name = org.names?.find((n) => n.types?.includes('ror_display'))?.value ?? org.names?.[0]?.value ?? affiliation;
        return {
          name,
          domain: (website ? hostOf(website) : undefined) ?? org.domains?.[0],
          country: countryOf(best!),
          rorId: org.id,
        };
      } catch {
        return undefined;
      }
    })();
    rorCache.set(key, cached);
  }
  return cached;
}

// ---------------------------------------------------------------- OpenAlex

interface OpenAlexWork {
  id: string;
  doi?: string | null;
  display_name?: string | null;
  title?: string | null;
  publication_date?: string | null;
  type?: string | null;
  ids?: { pmid?: string | null };
  primary_location?: { source?: { display_name?: string | null } | null } | null;
  topics?: { display_name: string }[];
  authorships?: {
    author: { id: string; display_name: string; orcid?: string | null };
    institutions?: { id?: string | null; display_name?: string | null; country_code?: string | null; ror?: string | null }[];
    is_corresponding?: boolean;
    raw_affiliation_strings?: string[];
  }[];
}

const institutionDomainCache = new Map<string, Promise<string | undefined>>();

export function openAlexInstitutionDomain(institutionId: string): Promise<string | undefined> {
  const shortId = institutionId.replace('https://openalex.org/', '');
  let cached = institutionDomainCache.get(shortId);
  if (!cached) {
    cached = fetcher
      .json<{ homepage_url?: string | null }>(`https://api.openalex.org/institutions/${shortId}${openAlexParam('?')}`)
      .then((inst) => (inst.homepage_url ? hostOf(inst.homepage_url) : undefined))
      .catch(() => undefined);
    institutionDomainCache.set(shortId, cached);
  }
  return cached;
}

/** OpenAlex query auth: the API key (own daily budget) when set, plus the polite-pool email. */
export function openAlexParam(prefix: '?' | '&'): string {
  const parts = [config.OPENALEX_API_KEY ? `api_key=${encodeURIComponent(config.OPENALEX_API_KEY)}` : '', mailtoParam('?').slice(1)].filter(Boolean);
  return parts.length ? `${prefix}${parts.join('&')}` : '';
}

export function mailtoParam(prefix: '?' | '&'): string {
  return config.CONTACT_EMAIL ? `${prefix}mailto=${encodeURIComponent(config.CONTACT_EMAIL)}` : '';
}

async function fromOpenAlex(topic: string, params: DiscoveryParams): Promise<Prospect[]> {
  const filters = [
    `from_publication_date:${isoDate(daysAgo(params.sinceDays))}`,
    `to_publication_date:${isoDate(new Date())}`,
    'type:article|book|book-chapter',
    'has_doi:true',
  ];
  if (params.countries.length) filters.push(`authorships.institutions.country_code:${params.countries.join('|')}`);
  const url =
    `https://api.openalex.org/works?search=${encodeURIComponent(topic)}&filter=${filters.join(',')}` +
    `&sort=publication_date:desc&per-page=${params.perSource}&page=${params.page ?? 1}${openAlexParam('&')}`;
  const data = await fetcher.json<{ results?: OpenAlexWork[] }>(url);
  const prospects: Prospect[] = [];

  for (const work of data.results ?? []) {
    const authorships = work.authorships ?? [];
    const corresponding = authorships.find((a) => a.is_corresponding);
    const chosen = corresponding ?? authorships[authorships.length - 1];
    if (!chosen?.author?.display_name) continue;
    const inst = chosen.institutions?.[0];
    if (params.countries.length && !params.countries.includes(inst?.country_code?.toUpperCase() ?? '')) continue;
    const title = work.display_name ?? work.title;
    if (!title) continue;
    // OpenAlex returns null ids on some records; one bad record must not sink the whole source.
    const domain = inst?.id ? await openAlexInstitutionDomain(inst.id).catch(() => undefined) : undefined;
    const doi = work.doi ? normalizeDoi(work.doi) : undefined;
    const workUrl = work.id ? work.id.replace('https://openalex.org/', 'https://openalex.org/works/') : doi ? `https://doi.org/${doi}` : undefined;
    if (!workUrl) continue;
    prospects.push(
      newProspect({
        author: {
          name: chosen.author.display_name,
          orcid: chosen.author.orcid ? normalizeOrcid(chosen.author.orcid) : undefined,
          openalexId: chosen.author.id ? chosen.author.id.replace('https://openalex.org/', '') : undefined,
          institution: inst?.display_name ?? chosen.raw_affiliation_strings?.[0],
          institutionDomain: domain,
          country: inst?.country_code?.toUpperCase() ?? undefined,
          correspondingConfirmed: Boolean(corresponding),
        },
        paper: {
          title,
          doi,
          journal: work.primary_location?.source?.display_name ?? undefined,
          publishedAt: work.publication_date ?? undefined,
          pmid: work.ids?.pmid?.match(/(\d+)\/?$/)?.[1],
          source: 'openalex',
          topics: (work.topics ?? []).slice(0, 4).map((t) => t.display_name),
          type: work.type ?? undefined,
        },
        isBookAuthor: work.type === 'book' || work.type === 'book-chapter',
        sources: [{ url: workUrl, type: 'OPENALEX', title }],
      }),
    );
  }
  return prospects;
}

// ---------------------------------------------------------------- Crossref

interface CrossrefItem {
  DOI: string;
  title?: string[];
  type?: string;
  'container-title'?: string[];
  subject?: string[];
  published?: { 'date-parts'?: number[][] };
  issued?: { 'date-parts'?: number[][] };
  author?: { given?: string; family?: string; sequence?: string; ORCID?: string; affiliation?: { name: string }[] }[];
}

function dateFromParts(parts?: number[][]): string | undefined {
  const p = parts?.[0];
  if (!p?.[0]) return undefined;
  const [y, m = 1, d = 1] = p;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

async function fromCrossref(topic: string, params: DiscoveryParams): Promise<Prospect[]> {
  const url =
    `https://api.crossref.org/works?query=${encodeURIComponent(topic)}` +
    // until-pub-date keeps out records with bogus future dates; has-affiliation keeps out
    // records with no institution to research.
    `&filter=from-pub-date:${isoDate(daysAgo(params.sinceDays))},until-pub-date:${isoDate(new Date())},type:journal-article,has-affiliation:true` +
    `&sort=published&order=desc&rows=${params.perSource}&offset=${((params.page ?? 1) - 1) * params.perSource}${mailtoParam('&')}`;
  const data = await fetcher.json<{ message?: { items?: CrossrefItem[] } }>(url);
  const prospects: Prospect[] = [];

  for (const item of data.message?.items ?? []) {
    const title = item.title?.[0];
    // Crossref does not mark the corresponding author: take the first author with an affiliation.
    const author = item.author?.find((a) => a.family && a.affiliation?.length) ?? undefined;
    if (!title || !author?.family) continue;
    const affiliation = author.affiliation?.[0]?.name ?? '';
    const { ror, country } = affiliation ? await rorForAffiliation(affiliation) : {};
    if (params.countries.length && (!country || !params.countries.includes(country))) continue;
    const doi = normalizeDoi(item.DOI);
    prospects.push(
      newProspect({
        author: {
          name: [author.given, author.family].filter(Boolean).join(' '),
          orcid: normalizeOrcid(author.ORCID),
          institution: ror?.name ?? affiliation,
          institutionDomain: ror?.domain,
          country,
          correspondingConfirmed: false,
        },
        paper: {
          title,
          doi,
          journal: item['container-title']?.[0],
          publishedAt: dateFromParts(item.published?.['date-parts'] ?? item.issued?.['date-parts']),
          source: 'crossref',
          topics: (item.subject ?? []).slice(0, 4),
          type: item.type,
        },
        isBookAuthor: false,
        sources: [{ url: `https://api.crossref.org/works/${encodeURIComponent(item.DOI)}`, type: 'CROSSREF', title }],
      }),
    );
  }
  return prospects;
}

// ---------------------------------------------------------------- PubMed

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

function ncbiKey(prefix: '&'): string {
  return config.NCBI_API_KEY ? `${prefix}api_key=${config.NCBI_API_KEY}` : '';
}

export interface PubmedAuthor {
  name: string;
  orcid?: string;
  affiliations: string[];
  /** Addresses printed in this author's own affiliation lines, lowercase. */
  emails: string[];
}

const EMAIL_IN_TEXT = /[a-z0-9][\w.+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

export function emailsInText(text: string): string[] {
  return [...new Set((text.match(EMAIL_IN_TEXT) ?? []).map((e) => e.toLowerCase().replace(/\.+$/, '')))];
}

/** At most this many authors of one paper become leads straight from its metadata. */
export const MAX_HARVEST_PER_PAPER = 4;

/**
 * Authors of a PubMed record whose own affiliation prints an email: each is a lead whose contact
 * is already known. An address printed under several authors (a shared corresponding address) is
 * kept only for the author it names; generic mailboxes are left out.
 */
export function pubmedContactAuthors(article: PubmedArticle): { author: PubmedAuthor; email: string }[] {
  const counts = new Map<string, number>();
  for (const a of article.authors) for (const e of a.emails) counts.set(e, (counts.get(e) ?? 0) + 1);
  const taken = new Set<string>();
  const out: { author: PubmedAuthor; email: string }[] = [];
  for (const author of article.authors) {
    const email = author.emails.find((e) => {
      if (taken.has(e) || isGenericEmail(e)) return false;
      return (counts.get(e) ?? 0) === 1 || emailMatchesAuthor(e, author.name, '');
    });
    if (!email) continue;
    taken.add(email);
    out.push({ author, email });
    if (out.length >= MAX_HARVEST_PER_PAPER) break;
  }
  return out;
}

export interface PubmedArticle {
  pmid: string;
  title: string;
  journal?: string;
  doi?: string;
  publishedAt?: string;
  authors: PubmedAuthor[];
  keywords: string[];
}

export function parsePubmedXml(xml: string): PubmedArticle[] {
  const $ = load(xml, { xml: true });
  const articles: PubmedArticle[] = [];
  $('PubmedArticle').each((_i, el) => {
    const a = $(el);
    const pmid = a.find('MedlineCitation > PMID').first().text().trim();
    const title = a.find('ArticleTitle').first().text().trim();
    if (!pmid || !title) return;
    const year = a.find('ArticleDate Year').first().text() || a.find('PubDate Year').first().text();
    const monthRaw = a.find('ArticleDate Month').first().text() || a.find('PubDate Month').first().text();
    const day = a.find('ArticleDate Day').first().text() || a.find('PubDate Day').first().text() || '01';
    const month = MONTHS[monthRaw.slice(0, 3).toLowerCase()] ?? (monthRaw ? monthRaw.padStart(2, '0') : '01');
    const authors: PubmedAuthor[] = [];
    a.find('AuthorList > Author').each((_j, au) => {
      const author = $(au);
      const last = author.find('LastName').text().trim();
      if (!last) return;
      const fore = author.find('ForeName').text().trim();
      const affiliations = author
        .find('AffiliationInfo > Affiliation')
        .map((_k, af) => $(af).text().trim())
        .get();
      authors.push({
        name: [fore, last].filter(Boolean).join(' '),
        orcid: normalizeOrcid(author.find('Identifier[Source="ORCID"]').text()),
        affiliations,
        emails: emailsInText(affiliations.join(' ')),
      });
    });
    articles.push({
      pmid,
      title,
      journal: a.find('Journal > Title').first().text().trim() || undefined,
      doi: normalizeDoi(a.find('ArticleId[IdType="doi"]').first().text()),
      publishedAt: year ? `${year}-${month}-${day.padStart(2, '0')}` : undefined,
      authors,
      keywords: a
        .find('KeywordList > Keyword')
        .map((_k, kw) => $(kw).text().trim())
        .get()
        .slice(0, 4),
    });
  });
  return articles;
}

export async function fetchPubmedArticles(pmids: string[]): Promise<PubmedArticle[]> {
  if (!pmids.length) return [];
  const xml = await fetcher.text(
    `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${pmids.join(',')}&retmode=xml${ncbiKey('&')}`,
  );
  return parsePubmedXml(xml);
}

/** In PubMed the corresponding author is usually the one whose affiliation carries an email. */
export function pickPubmedCorresponding(article: PubmedArticle): { author: PubmedAuthor; confirmed: boolean } | undefined {
  const withEmail = article.authors.find((a) => a.affiliations.some((af) => /@/.test(af)));
  if (withEmail) return { author: withEmail, confirmed: true };
  const last = article.authors[article.authors.length - 1];
  return last ? { author: last, confirmed: false } : undefined;
}

const SUBUNIT = /^(key laboratory|state key|laboratory|lab\b|department|dept\.?|division|section|unit|ministry|program|programme)/i;
const INSTITUTION_TIERS = [/universit|hospital|universidad|universidade|universit[eé]|klinik/i, /institut|college|academy|polytechnic/i, /cent(er|re)|school|faculty|foundation/i];

/** The segment naming the institution itself, skipping labs, departments and ministries. */
export function institutionFromAffiliation(affiliation: string): string {
  const cleaned = affiliation.replace(/Electronic address:.*$/i, '').replace(/[\w.+-]+@[\w.-]+/g, '');
  const parts = cleaned.split(/[,;]/).map((p) => p.trim().replace(/\.$/, '')).filter(Boolean);
  for (const tier of INSTITUTION_TIERS) {
    const match = parts.find((p) => tier.test(p) && !SUBUNIT.test(p));
    if (match) return match;
  }
  return parts.find((p) => !SUBUNIT.test(p)) ?? parts[0] ?? cleaned;
}

/**
 * Query sent to ROR: institution segment plus the trailing country segment. Sending the whole
 * affiliation lets a lab or ministry name win ("Ministry of Education" matched Singapore for a
 * Chinese university).
 */
export function rorQuery(affiliation: string): { query: string; country?: string } {
  const institution = institutionFromAffiliation(affiliation);
  const parts = affiliation
    .replace(/Electronic address:.*$/i, '')
    .replace(/[\w.+-]+@[\w.-]+/g, '')
    .split(',')
    .map((p) => p.trim().replace(/\.$/, ''))
    .filter(Boolean);
  const last = parts[parts.length - 1];
  const country = last ? countryCodeFromText(last) : undefined;
  return { query: country && last ? `${institution}, ${last}` : institution, country };
}

/** ROR match for an affiliation, and its country: ROR's, else the country the affiliation text names. */
async function rorForAffiliation(affiliation: string): Promise<{ ror?: RorMatch; country?: string }> {
  const { query, country } = rorQuery(affiliation);
  const ror = await lookupRor(query, country);
  return { ror, country: ror?.country ?? country };
}

function pubmedTerm(topic: string, countries: string[]): string {
  const base = `(${topic}[Title/Abstract])`;
  if (!countries.length) return base;
  return `${base} AND (${countries.map((c) => `"${countryName(c)}"[Affiliation]`).join(' OR ')})`;
}

async function fromPubmed(topic: string, params: DiscoveryParams): Promise<Prospect[]> {
  const search = await fetcher.json<{ esearchresult?: { idlist?: string[] } }>(
    `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&sort=pub_date` +
      `&term=${encodeURIComponent(pubmedTerm(topic, params.countries))}&datetype=pdat&reldate=${params.sinceDays}&retmax=${params.perSource}&retstart=${((params.page ?? 1) - 1) * params.perSource}${ncbiKey('&')}`,
  );
  const articles = await fetchPubmedArticles(search.esearchresult?.idlist ?? []);
  return prospectsFromArticles(articles, params, 'pubmed', (a) => ({ url: `https://pubmed.ncbi.nlm.nih.gov/${a.pmid}/`, type: 'PUBMED' }));
}

/**
 * Leads from PubMed-style records (PubMed, Europe PMC): every author whose email is printed in the
 * record, otherwise the likely corresponding author.
 */
async function prospectsFromArticles(
  articles: PubmedArticle[],
  params: DiscoveryParams,
  source: SourceKey,
  record: (a: PubmedArticle) => { url: string; type: string },
): Promise<Prospect[]> {
  const prospects: Prospect[] = [];
  for (const article of articles) {
    const contacts = pubmedContactAuthors(article);
    const picks: { author: PubmedAuthor; confirmed: boolean; email?: string }[] = contacts.length
      ? contacts.map((c) => ({ author: c.author, confirmed: true, email: c.email }))
      : [pickPubmedCorresponding(article)].filter((x): x is { author: PubmedAuthor; confirmed: boolean } => Boolean(x));
    const { url: recordUrl, type } = record(article);
    for (const pick of picks) {
      const affiliation = pick.author.affiliations.find((af) => !pick.email || af.toLowerCase().includes(pick.email)) ?? pick.author.affiliations[0] ?? '';
      const institution = institutionFromAffiliation(affiliation);
      const { ror, country } = affiliation ? await rorForAffiliation(affiliation) : {};
      if (params.countries.length && (!country || !params.countries.includes(country))) continue;
      prospects.push(
        newProspect({
          harvested: pick.email ? { email: pick.email, raw: affiliation.slice(0, 300), sourceUrl: recordUrl, sourceType: 'PUBMED' } : undefined,
          author: {
            name: pick.author.name,
            orcid: pick.author.orcid,
            institution: ror?.name ?? institution,
            institutionDomain: ror?.domain,
            country,
            correspondingConfirmed: pick.confirmed,
          },
          paper: {
            title: article.title,
            doi: article.doi,
            journal: article.journal,
            publishedAt: article.publishedAt,
            pmid: /^\d+$/.test(article.pmid) ? article.pmid : undefined,
            source,
            topics: article.keywords,
            type: 'journal-article',
          },
          isBookAuthor: false,
          sources: [{ url: recordUrl, type, title: article.title }],
        }),
      );
    }
  }
  return prospects;
}

// ---------------------------------------------------------------- Europe PMC

interface EpmcAuthor {
  fullName?: string;
  firstName?: string;
  lastName?: string;
  authorId?: { type?: string; value?: string };
  authorAffiliationDetailsList?: { authorAffiliation?: { affiliation?: string }[] };
}

export interface EpmcResult {
  id?: string;
  source?: string;
  pmid?: string;
  doi?: string;
  title?: string;
  firstPublicationDate?: string;
  journalInfo?: { journal?: { title?: string } };
  keywordList?: { keyword?: string[] };
  authorList?: { author?: EpmcAuthor[] };
}

interface EpmcResponse {
  nextCursorMark?: string;
  resultList?: { result?: EpmcResult[] };
}

/** Europe PMC and ClinicalTrials.gov page by cursor: the cursor of page n of each query, so later pages need no re-walk. */
const cursors = new Map<string, (string | undefined)[]>();

/** Fetch page `page` of a cursor-paged API. `first` is the cursor of page 1; `next` reads the cursor of the following page. */
async function cursorPage<T>(
  base: string,
  page: number,
  first: string,
  withCursor: (c: string) => string,
  next: (data: T) => string | undefined,
  timeoutMs?: number,
): Promise<T | undefined> {
  if (cursors.size > 500) cursors.clear();
  const list = cursors.get(base) ?? [first];
  cursors.set(base, list);
  let data: T | undefined;
  for (let n = 1; n <= page; n++) {
    const cursor = list[n - 1];
    if (cursor === undefined) return undefined; // the results ended before this page
    if (n < page && list[n] !== undefined) continue;
    data = await fetcher.json<T>(withCursor(cursor), {}, { timeoutMs });
    const following = next(data);
    if (following && following !== cursor) list[n] = following;
  }
  return data;
}

/** Europe PMC's search with affiliations often takes 15-35 s to answer. */
const EUROPE_PMC_TIMEOUT_MS = 45_000;

function europePmcQuery(topic: string, params: DiscoveryParams): string {
  const clean = topic.replace(/["()]/g, ' ').trim();
  let query = `("${clean}") AND FIRST_PDATE:[${isoDate(daysAgo(params.sinceDays))} TO ${isoDate(new Date())}]`;
  if (params.countries.length) query += ` AND (${params.countries.map((c) => `AFF:"${countryName(c)}"`).join(' OR ')})`;
  return query;
}

/** One Europe PMC record as a PubMed-style article (Europe PMC covers PubMed, PMC and preprints). */
export function europePmcArticle(r: EpmcResult): PubmedArticle | undefined {
  const title = r.title?.replace(/\.$/, '').trim();
  const id = r.pmid ?? r.id;
  if (!title || !id) return undefined;
  const authors: PubmedAuthor[] = (r.authorList?.author ?? [])
    .map((a) => {
      const affiliations = (a.authorAffiliationDetailsList?.authorAffiliation ?? []).map((x) => x.affiliation ?? '').filter(Boolean);
      return {
        name: a.firstName && a.lastName ? `${a.firstName} ${a.lastName}` : (a.fullName ?? ''),
        orcid: a.authorId?.type === 'ORCID' ? normalizeOrcid(a.authorId.value) : undefined,
        affiliations,
        emails: emailsInText(affiliations.join(' ')),
      };
    })
    .filter((a) => a.name);
  if (!authors.length) return undefined;
  return {
    pmid: id,
    title,
    journal: r.journalInfo?.journal?.title,
    doi: r.doi ? normalizeDoi(r.doi) : undefined,
    publishedAt: r.firstPublicationDate,
    authors,
    keywords: (r.keywordList?.keyword ?? []).slice(0, 4),
  };
}

async function fromEuropePmc(topic: string, params: DiscoveryParams): Promise<Prospect[]> {
  const base =
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(europePmcQuery(topic, params))}` +
    `&resultType=core&format=json&pageSize=${params.perSource}`;
  const data = await cursorPage<EpmcResponse>(base, params.page ?? 1, '*', (c) => `${base}&cursorMark=${encodeURIComponent(c)}`, (d) => d.nextCursorMark, EUROPE_PMC_TIMEOUT_MS);
  const articles = (data?.resultList?.result ?? []).map(europePmcArticle).filter((a): a is PubmedArticle => Boolean(a));
  return prospectsFromArticles(articles, params, 'europepmc', (a) => ({
    url: /^\d+$/.test(a.pmid) ? `https://europepmc.org/article/MED/${a.pmid}` : `https://europepmc.org/search?query=${encodeURIComponent(a.doi ?? a.title)}`,
    type: 'EUROPEPMC',
  }));
}

// ---------------------------------------------------------------- ClinicalTrials.gov

interface CtContact {
  name?: string;
  role?: string;
  phone?: string;
  email?: string;
  affiliation?: string;
}

export interface CtStudy {
  protocolSection?: {
    identificationModule?: { nctId?: string; briefTitle?: string; officialTitle?: string; organization?: { fullName?: string } };
    statusModule?: { lastUpdatePostDateStruct?: { date?: string }; studyFirstPostDateStruct?: { date?: string } };
    conditionsModule?: { conditions?: string[]; keywords?: string[] };
    sponsorCollaboratorsModule?: { leadSponsor?: { name?: string } };
    contactsLocationsModule?: {
      centralContacts?: CtContact[];
      overallOfficials?: CtContact[];
      locations?: { facility?: string; city?: string; country?: string; contacts?: CtContact[] }[];
    };
  };
}

const TITLE_WORDS = new Set(
  'dr prof professor assoc associate assistant asst mr mrs ms miss phd md mbbs mph msc bsc ma ba dpt pharmd rn bsn msn np pa do fcps frcp frcs mrcp dds dmd mba faculty of and the department lecturer consultant principal investigator student students scientist coordinator study senior junior'.split(' '),
);

/** "imran Professor, Faculty of Rehabilitation, PhD" -> "imran"; "Jane Doe, MD" -> "Jane Doe". */
export function cleanTrialName(raw: string): string {
  const head = raw.split(/[,;(]/)[0] ?? '';
  return head
    .replace(/[^\p{L}\s'.-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !TITLE_WORDS.has(w.toLowerCase().replace(/\./g, '')))
    .join(' ')
    .trim();
}

/** Two words or more: a person, not "Study Coordinator" or a lone given name. */
function isPersonName(name: string): boolean {
  return name.split(' ').filter((w) => w.replace(/\./g, '').length >= 2).length >= 2;
}

export interface TrialPerson {
  name: string;
  email?: string;
  phone?: string;
  affiliation?: string;
  country?: string;
  investigator: boolean;
  raw: string;
}

/**
 * The people a study names, each with the email / phone printed against their own name (an address
 * is kept only when it carries the person's name). Investigators and people with contacts first.
 */
export function trialPeople(study: CtStudy, countries: string[] = []): TrialPerson[] {
  const cl = study.protocolSection?.contactsLocationsModule;
  const sponsor = study.protocolSection?.sponsorCollaboratorsModule?.leadSponsor?.name;
  const people = new Map<string, TrialPerson>();
  const add = (c: CtContact, extra: { country?: string; facility?: string }) => {
    if (!c.name) return;
    const name = cleanTrialName(c.name);
    if (!isPersonName(name)) return;
    const key = normalizeName(name);
    const email = c.email && !isGenericEmail(c.email) ? c.email.toLowerCase().trim() : undefined;
    const person = people.get(key) ?? { name, affiliation: c.affiliation ?? extra.facility ?? sponsor, country: extra.country, investigator: false, raw: c.name };
    person.investigator ||= /INVESTIGATOR|CHAIR|DIRECTOR/i.test(c.role ?? '');
    if (email && !person.email && emailMatchesAuthor(email, name, '')) person.email = email;
    if (c.phone && !person.phone) person.phone = c.phone;
    person.country ??= extra.country;
    people.set(key, person);
  };
  for (const c of cl?.overallOfficials ?? []) add(c, {});
  for (const c of cl?.centralContacts ?? []) add(c, {});
  for (const loc of cl?.locations ?? []) for (const c of loc.contacts ?? []) add(c, { country: loc.country, facility: loc.facility });
  const wanted = new Set(countries.map((c) => countryName(c).toLowerCase()));
  return [...people.values()]
    .filter((p) => !wanted.size || !p.country || wanted.has(p.country.toLowerCase()))
    .sort((a, b) => Number(Boolean(b.email)) - Number(Boolean(a.email)) || Number(b.investigator) - Number(a.investigator))
    .slice(0, MAX_HARVEST_PER_PAPER);
}

async function fromClinicalTrials(topic: string, params: DiscoveryParams): Promise<Prospect[]> {
  const query = new URLSearchParams({
    'query.term': topic,
    'filter.advanced': `AREA[LastUpdatePostDate]RANGE[${isoDate(daysAgo(params.sinceDays))},MAX]`,
    pageSize: String(params.perSource),
    fields: 'protocolSection.identificationModule,protocolSection.statusModule,protocolSection.conditionsModule,protocolSection.sponsorCollaboratorsModule,protocolSection.contactsLocationsModule',
  });
  if (params.countries.length) query.set('query.locn', params.countries.map((c) => countryName(c)).join(' OR '));
  const base = `https://clinicaltrials.gov/api/v2/studies?${query.toString()}`;
  const data = await cursorPage<{ studies?: CtStudy[]; nextPageToken?: string }>(
    base,
    params.page ?? 1,
    '',
    (t) => (t ? `${base}&pageToken=${encodeURIComponent(t)}` : base),
    (d) => d.nextPageToken,
  );

  const prospects: Prospect[] = [];
  for (const study of data?.studies ?? []) {
    const id = study.protocolSection?.identificationModule;
    const title = id?.briefTitle ?? id?.officialTitle;
    if (!id?.nctId || !title) continue;
    const url = `https://clinicaltrials.gov/study/${id.nctId}`;
    const status = study.protocolSection?.statusModule;
    const conditions = study.protocolSection?.conditionsModule;
    for (const person of trialPeople(study, params.countries)) {
      const affiliation = person.affiliation ?? id.organization?.fullName ?? '';
      const hint = person.country ? countryCodeFromText(person.country) : undefined;
      const ror = affiliation ? await lookupRor(affiliation, hint).catch(() => undefined) : undefined;
      const country = ror?.country ?? hint;
      if (params.countries.length && (!country || !params.countries.includes(country))) continue;
      const phone = person.phone ? normalizePhone(person.phone, country) : null;
      const raw = [person.raw, person.email, person.phone].filter(Boolean).join(' · ').slice(0, 300);
      prospects.push(
        newProspect({
          harvested:
            person.email || phone?.valid
              ? { email: person.email, phone: phone?.valid ? phone.e164 : undefined, raw, sourceUrl: url, sourceType: 'CLINICAL_TRIAL' }
              : undefined,
          author: {
            name: person.name,
            institution: ror?.name ?? affiliation,
            institutionDomain: ror?.domain,
            country,
            correspondingConfirmed: person.investigator,
          },
          paper: {
            title,
            journal: 'ClinicalTrials.gov',
            publishedAt: status?.lastUpdatePostDateStruct?.date ?? status?.studyFirstPostDateStruct?.date,
            source: 'clinicaltrials',
            topics: [...(conditions?.conditions ?? []), ...(conditions?.keywords ?? [])].slice(0, 4),
            type: 'clinical-trial',
          },
          isBookAuthor: false,
          sources: [{ url, type: 'CLINICAL_TRIAL', title }],
        }),
      );
    }
  }
  return prospects;
}

// ---------------------------------------------------------------- orchestration

export interface SourceInfo {
  key: SourceKey;
  label: string;
  host: string;
  /** What the database holds, for the operator and the Source strategist. */
  description: string;
  /** Markets it fits best (the strategist matches these to the client's business). */
  bestFor: string;
  /** What a lead from it carries. */
  contacts: string;
  run: (topic: string, p: DiscoveryParams) => Promise<Prospect[]>;
}

export const SOURCES: SourceInfo[] = [
  {
    key: 'openalex',
    label: 'OpenAlex',
    host: 'api.openalex.org',
    description: 'Open index of 250M+ scholarly works in every field, with corresponding authors and institutions.',
    bestFor: 'Any academic field; book and chapter authors; broad coverage outside medicine.',
    contacts: 'Author, ORCID, institution and its web domain; the researcher finds the email.',
    run: fromOpenAlex,
  },
  {
    key: 'crossref',
    label: 'Crossref',
    host: 'api.crossref.org',
    description: 'DOI registry metadata for journal articles from every publisher.',
    bestFor: 'Engineering, social sciences, humanities and journals outside PubMed.',
    contacts: 'Author with affiliation and ORCID; the researcher finds the email.',
    run: fromCrossref,
  },
  {
    key: 'pubmed',
    label: 'PubMed',
    host: 'eutils.ncbi.nlm.nih.gov',
    description: 'NCBI index of biomedical and life-science articles.',
    bestFor: 'Medicine, public health, pharmacology, biology, nursing, dentistry.',
    contacts: 'Emails printed in author affiliations (fast lane, no web search needed).',
    run: fromPubmed,
  },
  {
    key: 'europepmc',
    label: 'Europe PMC',
    host: 'www.ebi.ac.uk',
    description: 'Europe PMC: PubMed plus PMC full texts, preprints (bioRxiv, medRxiv, Research Square) and agricultural literature.',
    bestFor: 'Life sciences, agriculture, environment; preprint authors who still need a journal.',
    contacts: 'Emails printed in author affiliations (fast lane).',
    run: fromEuropePmc,
  },
  {
    key: 'clinicaltrials',
    label: 'ClinicalTrials.gov',
    host: 'clinicaltrials.gov',
    description: 'US NLM registry of clinical studies worldwide, with principal investigators and study contacts.',
    bestFor: 'Clinicians, hospitals and medical universities who will publish trial results soon.',
    contacts: 'Investigator email and phone printed in the study record (fast lane with a phone).',
    run: fromClinicalTrials,
  },
];

export const SOURCE_KEYS = SOURCES.map((s) => s.key) as [SourceKey, ...SourceKey[]];

export function sourceLabel(key: string): string {
  return SOURCES.find((s) => s.key === key)?.label ?? key;
}

/** The sources to search: the ones asked for, in catalogue order; all of them when none is given. */
export function pickSources(keys?: readonly string[] | null): SourceInfo[] {
  const chosen = keys?.length ? SOURCES.filter((s) => keys.includes(s.key)) : [];
  return chosen.length ? chosen : SOURCES;
}

export type DiscoverySource = (typeof SOURCES)[number];

/** One paper + one author, the unit a run never handles twice. */
export function prospectSeenKey(p: Prospect): string {
  return `${p.paper.doi ?? p.paper.title.toLowerCase()}|${normalizeName(p.author.name)}`;
}

/**
 * One source for one topic: new authors only (de-duplicated by paper + author across sources and
 * topics via `seen`). A failing source is reported and yields nothing; a stop request propagates.
 */
export async function searchSource(
  source: DiscoverySource,
  topic: string,
  params: DiscoveryParams,
  ctx: RunContext,
  seen: Set<string>,
  options: { agent?: 'researcher' | 'scout'; worker?: string } = {},
): Promise<Prospect[]> {
  const agent = options.agent ?? 'researcher';
  const worker = options.worker ? { worker: options.worker } : {};
  await ctx.control.checkpoint();
  await ctx.emit(agent, 'search_started', `Searching ${source.label} for “${topic}”${(params.page ?? 1) > 1 ? ` (page ${params.page})` : ''}`, {
    data: { source: source.key, topic, sinceDays: params.sinceDays, countries: params.countries, ...worker },
  });
  try {
    const found = await source.run(topic, params);
    const out: Prospect[] = [];
    for (const p of found) {
      const key = prospectSeenKey(p);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    const harvested = out.filter((p) => p.harvested).length;
    const who = source.key === 'clinicaltrials' ? 'investigators' : 'recent authors';
    await ctx.emit(
      agent,
      'search_results',
      `${source.label}: ${found.length} ${who}, ${out.length} new${harvested ? `, ${harvested} with a contact printed in the record` : ''}`,
      {
        data: {
          source: source.key,
          topic,
          harvested,
          papers: out.slice(0, 10).map((p) => ({ title: p.paper.title, author: p.author.name, doi: p.paper.doi })),
          ...worker,
        },
      },
    );
    return out;
  } catch (error) {
    ctx.stats.errors += 1;
    await ctx.emit(agent, 'search_failed', `${source.label} search failed: ${errorMessage(error)}`, {
      level: 'warn',
      data: { source: source.key, topic, ...worker },
    });
    return [];
  }
}

/** Search every source for one topic, one after another (used by the LinkedIn and test paths). */
export async function discoverTopic(topic: string, params: DiscoveryParams, ctx: RunContext, seen: Set<string>): Promise<Prospect[]> {
  const out: Prospect[] = [];
  for (const source of SOURCES) out.push(...(await searchSource(source, topic, params, ctx, seen)));
  return out;
}
