import { fetcher } from '../../lib/fetcher.js';
import { cleanPersonName, institutionKeywords, namesMatch, searchNicheProfiles, type LinkedInMatch, type LinkedInProfile } from '../../lib/linkedin.js';
import { prisma } from '../../lib/db.js';
import { daysAgo, isoDate, normalizeDoi, normalizeOrcid, normalizeText } from '../../lib/util.js';
import type { Prospect } from '../../orchestrator/types.js';
import { newProspect, openAlexInstitutionDomain, openAlexParam } from '../researcher/discovery.js';

/**
 * LinkedIn agent, discovery side.
 *
 * 1. Search the search engine's index of public LinkedIn profiles for the niche (topic + country).
 * 2. Keep academic / clinical profiles only.
 * 3. Tie each profile to a real author record in OpenAlex (same name + same institution or
 *    country + publications in the niche) and take their most recent paper.
 *
 * A profile with no matching publication record is not an author lead and is dropped: MacWill
 * serves published authors, and the paper is what the analyst and outreach agents work from.
 * LinkedIn pages are never fetched; only the search result (URL, title, snippet) is used.
 */

interface OpenAlexAuthor {
  id: string;
  display_name: string;
  orcid?: string | null;
  works_count?: number;
  last_known_institutions?: { id?: string | null; display_name?: string | null; country_code?: string | null }[];
  affiliations?: { institution?: { id?: string | null; display_name?: string | null; country_code?: string | null } }[];
  topics?: { display_name: string }[];
  x_concepts?: { display_name: string }[];
}

export interface OpenAlexWork {
  id: string;
  doi?: string | null;
  display_name?: string | null;
  publication_date?: string | null;
  type?: string | null;
  ids?: { pmid?: string | null };
  primary_location?: { source?: { display_name?: string | null } | null } | null;
  topics?: { display_name: string }[];
  authorships?: {
    author: { id: string };
    is_corresponding?: boolean;
    institutions?: { id?: string | null; display_name?: string | null; country_code?: string | null }[];
  }[];
}

type Institution = { id?: string | null; display_name?: string | null; country_code?: string | null };

export interface AuthorMatch {
  author: OpenAlexAuthor;
  score: number;
  reasons: string[];
  /** The OpenAlex institution that the LinkedIn profile names, when one does. */
  institution?: Institution;
}

function institutionsOf(a: OpenAlexAuthor) {
  const list = [...(a.last_known_institutions ?? []), ...(a.affiliations ?? []).map((x) => x.institution ?? {})];
  return list.filter((i) => i.display_name);
}

/** Score an OpenAlex author against a LinkedIn profile. Name must match; one more signal is required. */
export function scoreAuthor(profile: LinkedInProfile, author: OpenAlexAuthor, topic: string, country?: string): AuthorMatch | null {
  if (!namesMatch(profile.name, author.display_name) && !namesMatch(author.display_name, profile.name)) return null;
  const reasons = ['name matches'];
  let score = 30;
  const insts = institutionsOf(author);
  const profileText = normalizeText(`${profile.institution ?? ''} ${profile.headline ?? ''} ${profile.snippet}`);
  const instHit = insts.find((i) => {
    const kws = institutionKeywords(i.display_name);
    const hits = kws.filter((k) => profileText.includes(k));
    return kws.length > 0 && hits.length >= Math.min(2, kws.length);
  });
  if (instHit) {
    score += 45;
    reasons.push(`same institution (${instHit.display_name})`);
  }
  if (country && insts.some((i) => i.country_code?.toUpperCase() === country)) {
    score += 15;
    reasons.push(`works in ${country}`);
  }
  const topicWords = normalizeText(topic).split(' ').filter((w) => w.length >= 4);
  const fields = normalizeText([...(author.topics ?? []), ...(author.x_concepts ?? [])].map((t) => t.display_name).join(' '));
  if (topicWords.length && topicWords.some((w) => fields.includes(w))) {
    score += 15;
    reasons.push(`publishes on ${topic}`);
  }
  if ((author.works_count ?? 0) < 1) return null;
  // Name alone, or name + only one weak signal, is not enough to call it the same person.
  if (!instHit && score < 60) return null;
  return { author, score, reasons, institution: instHit };
}

/**
 * OpenAlex authors with this name. Autocomplete is free of OpenAlex credits (a name search costs 10),
 * and the full records of its candidates come in one filter call (1 credit), so matching a profile
 * costs about a tenth of what it did.
 */
async function authorsNamed(name: string): Promise<OpenAlexAuthor[]> {
  const auto = await fetcher.json<{ results?: { id?: string; short_id?: string }[] }>(
    `https://api.openalex.org/autocomplete/authors?q=${encodeURIComponent(name)}${openAlexParam('&')}`,
  );
  const ids = (auto.results ?? [])
    .map((r) => (r.id ?? r.short_id ?? '').replace(/^.*\//, ''))
    .filter((id) => /^A\d+$/.test(id))
    .slice(0, 10);
  if (!ids.length) return [];
  const data = await fetcher.json<{ results?: OpenAlexAuthor[] }>(
    `https://api.openalex.org/authors?filter=ids.openalex:${ids.join('|')}&per-page=${ids.length}${openAlexParam('&')}`,
  );
  return data.results ?? [];
}

async function matchOpenAlexAuthor(profile: LinkedInProfile, topic: string, country?: string): Promise<AuthorMatch | null> {
  const authors = await authorsNamed(cleanPersonName(profile.name));
  const scored = authors
    .map((a) => scoreAuthor(profile, a, topic, country))
    .filter((m): m is AuthorMatch => Boolean(m))
    .sort((a, b) => b.score - a.score);
  return pickAuthor(scored);
}

/**
 * Best OpenAlex author. OpenAlex often splits one person into several records ("Abdullah AlEidan" and
 * "Abdullah Aleidan" at the same university): equal scores at the same institution are that case,
 * and the record with most works is kept. Equal scores anywhere else are two people: skip.
 */
export function pickAuthor(scored: AuthorMatch[]): AuthorMatch | null {
  const [best] = scored;
  if (!best) return null;
  const tied = scored.filter((m) => m.score === best.score && m.author.id !== best.author.id);
  if (!tied.length) return best;
  const sameInstitution = (m: AuthorMatch) => Boolean(m.institution?.display_name && m.institution.display_name === best.institution?.display_name);
  if (!tied.every(sameInstitution)) return null;
  return [best, ...tied].sort((a, b) => (b.author.works_count ?? 0) - (a.author.works_count ?? 0))[0]!;
}

/**
 * The paper to cite for this author: in the niche and within the date window, else the latest in the
 * niche, else the latest. One list call (1 OpenAlex credit) instead of up to three searches (30 credits).
 */
async function latestWork(authorId: string, topic: string, sinceDays: number): Promise<OpenAlexWork | null> {
  const shortId = authorId.replace('https://openalex.org/', '');
  const url = `https://api.openalex.org/works?filter=author.id:${shortId},has_doi:true,type:article|book|book-chapter|review&sort=publication_date:desc&per-page=25${openAlexParam('&')}`;
  const data = await fetcher.json<{ results?: OpenAlexWork[] }>(url);
  return pickWork(data.results ?? [], topic, sinceDays);
}

export function pickWork(works: OpenAlexWork[], topic: string, sinceDays: number): OpenAlexWork | null {
  const titled = works.filter((w) => w.display_name);
  const words = normalizeText(topic).split(' ').filter((w) => w.length >= 4);
  const inNiche = (w: OpenAlexWork) =>
    !words.length || words.some((word) => normalizeText(`${w.display_name} ${(w.topics ?? []).map((t) => t.display_name).join(' ')}`).includes(word));
  const since = isoDate(daysAgo(sinceDays));
  const recent = (w: OpenAlexWork) => (w.publication_date ?? '') >= since;
  return titled.find((w) => inNiche(w) && recent(w)) ?? titled.find(inNiche) ?? titled[0] ?? null;
}

export interface ScoutResult {
  prospect?: Prospect;
  skipped?: string;
}

/** Turn one LinkedIn profile into a prospect with a real publication, or say why not. */
export async function prospectFromProfile(profile: LinkedInProfile, topic: string, country: string | undefined, sinceDays: number): Promise<ScoutResult> {
  const match = await matchOpenAlexAuthor(profile, topic, country);
  if (!match) return { skipped: 'no matching author with publications in OpenAlex' };
  const work = await latestWork(match.author.id, topic, sinceDays);
  if (!work?.display_name) return { skipped: 'no paper with a DOI on record' };

  const authorship = work.authorships?.find((a) => a.author.id === match.author.id);
  // The institution the LinkedIn profile names wins over the paper's first affiliation (often a lab or consortium).
  const inst =
    (match.institution && authorship?.institutions?.find((i) => i.id && i.id === match.institution?.id)) ??
    match.institution ??
    authorship?.institutions?.[0] ??
    institutionsOf(match.author)[0];
  const domain = inst?.id ? await openAlexInstitutionDomain(inst.id).catch(() => undefined) : undefined;
  const doi = work.doi ? normalizeDoi(work.doi) : undefined;
  const confident = match.reasons.some((r) => r.startsWith('same institution'));
  const linkedin: LinkedInMatch = {
    url: profile.url,
    name: profile.name,
    headline: profile.headline,
    location: profile.location,
    confidence: confident ? 'high' : 'medium',
    reasons: [`found by LinkedIn search for “${topic}”`, ...match.reasons],
    query: profile.query,
  };

  const prospect = newProspect({
    author: {
      name: match.author.display_name,
      orcid: match.author.orcid ? normalizeOrcid(match.author.orcid) : undefined,
      openalexId: match.author.id.replace('https://openalex.org/', ''),
      institution: inst?.display_name ?? profile.institution,
      institutionDomain: domain,
      country: inst?.country_code?.toUpperCase() ?? country,
      correspondingConfirmed: Boolean(authorship?.is_corresponding),
    },
    paper: {
      title: work.display_name,
      doi,
      journal: work.primary_location?.source?.display_name ?? undefined,
      publishedAt: work.publication_date ?? undefined,
      pmid: work.ids?.pmid?.match(/(\d+)\/?$/)?.[1],
      source: 'openalex',
      topics: (work.topics ?? []).slice(0, 4).map((t) => t.display_name),
      type: work.type ?? undefined,
    },
    isBookAuthor: work.type === 'book' || work.type === 'book-chapter',
    sources: [
      { url: profile.url, type: 'LINKEDIN', title: `${profile.name}${profile.headline ? ` · ${profile.headline}` : ''} (search result)` },
      { url: work.id.replace('https://openalex.org/', 'https://openalex.org/works/'), type: 'OPENALEX', title: work.display_name },
    ],
  });
  prospect.linkedin = linkedin;
  prospect.linkedinChecked = true;
  prospect.discoveredVia = 'linkedin';
  return { prospect };
}

/** Profiles for one niche page, minus anyone already in the CRM by LinkedIn URL. */
export async function newNicheProfiles(topic: string, country: string | undefined, page: number, seen: Set<string>): Promise<LinkedInProfile[]> {
  const profiles = await searchNicheProfiles(topic, country, page);
  const fresh = profiles.filter((p) => !seen.has(p.url));
  fresh.forEach((p) => seen.add(p.url));
  if (!fresh.length) return [];
  const known = await prisma.lead.findMany({ where: { linkedinUrl: { in: fresh.map((p) => p.url) } }, select: { linkedinUrl: true } });
  const knownSet = new Set(known.map((k) => k.linkedinUrl));
  return fresh.filter((p) => !knownSet.has(p.url));
}
