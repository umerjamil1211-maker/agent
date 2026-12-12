import { randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import { config } from '../../config.js';
import { fetcher } from '../../lib/fetcher.js';
import { emailMatchesAuthor, isGenericEmail } from '../../lib/contact.js';
import { daysAgo, errorMessage, hostOf, isoDate, normalizeDoi, normalizeName, normalizeOrcid, normalizeText } from '../../lib/util.js';
import { countryName } from '../../lib/regions.js';
import type { Prospect, RunContext } from '../../orchestrator/types.js';

export interface DiscoveryParams {
  topics: string[];
  countries: string[]; // ISO2, empty = any
  sinceDays: number;
  perSource: number;
  /** 1-based result page, so a run can keep going until it reaches its lead target. */
  page?: number;
}

type Source = 'openalex' | 'crossref' | 'pubmed';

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
        const best = countryHint
          ? items.find((i) => i.chosen && countryOf(i) === countryHint) ??
            items.find((i) => (i.score ?? 0) >= 0.8 && countryOf(i) === countryHint)
          : items.find((i) => i.chosen) ?? items.find((i) => (i.score ?? 0) >= 0.9);
        const org = best?.organization;
        if (!org) return undefined;
        const website = org.links?.find((l) => l.type === 'website')?.value;
        const name = org.names?.find((n) => n.types?.includes('ror_display'))?.value ?? org.names?.[0]?.value ?? affiliation;
        return {
          name,
          domain: (website ? hostOf(website) : undefined) ?? org.domains?.[0],
          country: countryOf(best),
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
      .json<{ homepage_url?: string | null }>(`https://api.openalex.org/institutions/${shortId}${mailtoParam('?')}`)
      .then((inst) => (inst.homepage_url ? hostOf(inst.homepage_url) : undefined))
      .catch(() => undefined);
    institutionDomainCache.set(shortId, cached);
  }
  return cached;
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
    `&sort=publication_date:desc&per-page=${params.perSource}&page=${params.page ?? 1}${mailtoParam('&')}`;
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
    const ror = affiliation ? await rorForAffiliation(affiliation) : undefined;
    if (params.countries.length && (!ror?.country || !params.countries.includes(ror.country))) continue;
    const doi = normalizeDoi(item.DOI);
    prospects.push(
      newProspect({
        author: {
          name: [author.given, author.family].filter(Boolean).join(' '),
          orcid: normalizeOrcid(author.ORCID),
          institution: ror?.name ?? affiliation,
          institutionDomain: ror?.domain,
          country: ror?.country,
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

async function rorForAffiliation(affiliation: string): Promise<RorMatch | undefined> {
  const { query, country } = rorQuery(affiliation);
  return lookupRor(query, country);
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
  const prospects: Prospect[] = [];

  for (const article of articles) {
    // Every author whose email is printed in the record is a lead; otherwise the likely corresponding author.
    const contacts = pubmedContactAuthors(article);
    const picks: { author: PubmedAuthor; confirmed: boolean; email?: string }[] = contacts.length
      ? contacts.map((c) => ({ author: c.author, confirmed: true, email: c.email }))
      : [pickPubmedCorresponding(article)].filter((x): x is { author: PubmedAuthor; confirmed: boolean } => Boolean(x));
    for (const pick of picks) {
    const affiliation = pick.author.affiliations.find((af) => !pick.email || af.toLowerCase().includes(pick.email)) ?? pick.author.affiliations[0] ?? '';
    const institution = institutionFromAffiliation(affiliation);
    const ror = affiliation ? await rorForAffiliation(affiliation) : undefined;
    if (params.countries.length && (!ror?.country || !params.countries.includes(ror.country))) continue;
    const recordUrl = `https://pubmed.ncbi.nlm.nih.gov/${article.pmid}/`;
    prospects.push(
      newProspect({
        harvested: pick.email ? { email: pick.email, raw: affiliation.slice(0, 300), sourceUrl: recordUrl } : undefined,
        author: {
          name: pick.author.name,
          orcid: pick.author.orcid,
          institution: ror?.name ?? institution,
          institutionDomain: ror?.domain,
          country: ror?.country,
          correspondingConfirmed: pick.confirmed,
        },
        paper: {
          title: article.title,
          doi: article.doi,
          journal: article.journal,
          publishedAt: article.publishedAt,
          pmid: article.pmid,
          source: 'pubmed',
          topics: article.keywords,
          type: 'journal-article',
        },
        isBookAuthor: false,
        sources: [{ url: recordUrl, type: 'PUBMED', title: article.title }],
      }),
    );
    }
  }
  return prospects;
}

// ---------------------------------------------------------------- orchestration

export const SOURCES: { key: Source; label: string; run: (topic: string, p: DiscoveryParams) => Promise<Prospect[]> }[] = [
  { key: 'openalex', label: 'OpenAlex', run: fromOpenAlex },
  { key: 'crossref', label: 'Crossref', run: fromCrossref },
  { key: 'pubmed', label: 'PubMed', run: fromPubmed },
];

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
    await ctx.emit(
      agent,
      'search_results',
      `${source.label}: ${found.length} recent authors, ${out.length} new${harvested ? `, ${harvested} with an email printed in the record` : ''}`,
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

/** Search all three sources for one topic, one after another (used by the LinkedIn and test paths). */
export async function discoverTopic(topic: string, params: DiscoveryParams, ctx: RunContext, seen: Set<string>): Promise<Prospect[]> {
  const out: Prospect[] = [];
  for (const source of SOURCES) out.push(...(await searchSource(source, topic, params, ctx, seen)));
  return out;
}
