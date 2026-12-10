import { config } from '../config.js';
import { searchConfigured, searchLinkedInIndex, type SearchResult } from './search.js';
import { normalizeName, normalizeText } from './util.js';

/**
 * LinkedIn connector.
 *
 * Finds an author's public LinkedIn profile through the search provider's index
 * (`site:linkedin.com/in`). Only what the search result itself shows is kept: profile URL,
 * headline and location. linkedin.com is never fetched, logged into or scraped: LinkedIn's terms
 * forbid automated access, and its profiles carry no email or phone a lead could use anyway.
 * A match is only accepted when the name agrees AND something else (institution, academic role,
 * country) ties the profile to this author; common names with several equal candidates are left
 * unmatched rather than guessed.
 */

export type LinkedInConfidence = 'high' | 'medium';

export interface LinkedInMatch {
  url: string;
  name: string;
  headline?: string;
  location?: string;
  confidence: LinkedInConfidence;
  /** Why the profile was tied to this author, for the reviewer. */
  reasons: string[];
  query: string;
}

export interface LinkedInAuthor {
  name: string;
  institution?: string | null;
  country?: string | null; // ISO2
}

export function linkedinEnabled(): boolean {
  return config.LINKEDIN_LOOKUP && searchConfigured();
}

/** Canonical https://www.linkedin.com/in/<slug> for a personal profile URL, otherwise null. */
export function normalizeProfileUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
    const match = url.pathname.match(/^\/in\/([^/?#]+)/i);
    if (!match?.[1]) return null;
    const slug = decodeURIComponent(match[1]).trim();
    if (!slug || /^(search|directory)$/i.test(slug)) return null;
    return `https://www.linkedin.com/in/${encodeURIComponent(slug)}`;
  } catch {
    return null;
  }
}

/**
 * "Jane Doe - Professor of Oncology - University of X | LinkedIn" → name + headline.
 * Search providers use " - ", " – ", " — " or " | " as separators.
 */
/** Invisible direction / zero-width marks LinkedIn titles carry around Arabic and Hebrew names. */
const INVISIBLE = /[​-‏‪-‮⁦-⁩﻿]/g;

/** "‏Dr. Ahmed EL-Banhawy, PhD‏" → "Ahmed EL-Banhawy": no hidden marks, honorifics or credentials. */
export function cleanPersonName(raw: string): string {
  return raw
    .replace(INVISIBLE, '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/^(?:(?:dr|prof|professor|eng|engr|mr|mrs|ms|miss|assoc|asst)\.?\s+)+/i, '')
    .replace(/,\s*(?:ph\.?\s?d|md|msc|m\.sc|mba|mph|frcs|facs|bds|pharmd|rn|dnp|pmp)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseProfileTitle(title: string): { name: string; headline?: string } {
  const cleaned = title
    .replace(INVISIBLE, '').replace(/\s*[|\-–—]\s*LinkedIn\s*$/i, '').replace(/\s*\.\.\.\s*$/, '').trim();
  const parts = cleaned.split(/\s+[-–—|]\s+/).map((p) => p.trim()).filter(Boolean);
  const name = cleanPersonName(parts[0] ?? cleaned);
  const headline = parts.slice(1).join(' · ') || undefined;
  return { name, headline };
}

/** "Location: Cairo, Egypt" or "Cairo, Egypt · 500+ connections" in a search snippet. */
export function locationFromSnippet(snippet: string): string | undefined {
  const labelled = snippet.match(/Location:\s*([^·|\n]+?)(?:\s*[·|]|\.\s|$)/i)?.[1];
  if (labelled) return labelled.trim().slice(0, 120);
  const before = snippet.match(/(?:^|·\s*)([A-Z][\w\s.'-]+,\s*[A-Z][\w\s.'-]+?)\s*·\s*\d+\+?\s*(?:connections|followers)/)?.[1];
  return before?.trim().slice(0, 120);
}

const STOPWORDS = new Set([
  'university', 'universidad', 'universidade', 'universite', 'universita', 'universitat', 'of', 'the', 'and', 'for', 'de', 'di', 'del', 'la', 'le', 'des', 'et',
  'institute', 'college', 'school', 'hospital', 'center', 'centre', 'medical', 'faculty', 'department', 'national', 'research', 'sciences', 'science',
  'health', 'state', 'city', 'campus', 'academy', 'foundation',
]);

/** Distinctive words of an institution name ("King Abdulaziz University" → king, abdulaziz). */
export function institutionKeywords(institution: string | null | undefined): string[] {
  if (!institution) return [];
  return normalizeText(institution)
    .split(' ')
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

/**
 * Same person by name: surname present and first name equal (or an initial of it).
 * "Jane A. Doe" ~ "Jane Doe" ~ "J. Doe"; "John Doe" is not "Jane Doe".
 */
export function namesMatch(a: string, b: string): boolean {
  const want = normalizeName(a).split(' ').filter(Boolean);
  const got = normalizeName(b).split(' ').filter(Boolean);
  if (want.length < 1 || got.length < 1) return false;
  const surname = want[want.length - 1]!;
  const first = want[0]!;
  const surnameOk = got.includes(surname) || got[got.length - 1] === surname;
  const firstOk = got[0] === first || (got[0]?.length === 1 && got[0] === first[0]) || (first.length === 1 && got[0]?.[0] === first);
  return surnameOk && firstOk;
}

const ACADEMIC = /\b(professor|prof|lecturer|researcher|research|scientist|phd|ph d|postdoc|post doctoral|postdoctoral|fellow|faculty|dean|chair|head of|clinician|physician|surgeon|consultant|doctor|dr|md|investigator|academic|associate|assistant professor|author|editor|pharmacist|nurse|engineer)\b/;

/** Headline or snippet reads as an academic, clinician or published author. */
export function looksAcademic(text: string): boolean {
  return ACADEMIC.test(normalizeText(text));
}

export interface CandidateScore {
  accepted: boolean;
  score: number;
  reasons: string[];
}

/** How well one search result fits the author. The name must agree; a second signal is required. */
export function scoreCandidate(author: LinkedInAuthor, result: SearchResult, countryName?: string): CandidateScore {
  const { name, headline } = parseProfileTitle(result.title);
  const reasons: string[] = [];
  if (normalizeName(author.name).split(' ').filter(Boolean).length < 2) return { accepted: false, score: 0, reasons: ['name too short to match'] };
  if (!namesMatch(author.name, name)) return { accepted: false, score: 0, reasons: [`profile name “${name}” does not match`] };
  let score = 40;
  reasons.push('name matches');

  const haystack = normalizeText(`${result.title} ${result.snippet}`);
  const keywords = institutionKeywords(author.institution);
  if (keywords.length) {
    const hits = keywords.filter((k) => haystack.includes(k));
    if (hits.length && hits.length >= Math.min(2, keywords.length)) {
      score += 40;
      reasons.push(`institution mentioned (${hits.join(', ')})`);
    } else if (hits.length) {
      score += 15;
      reasons.push(`part of institution mentioned (${hits.join(', ')})`);
    }
  }
  if (ACADEMIC.test(normalizeText(`${headline ?? ''} ${result.snippet}`))) {
    score += 15;
    reasons.push('academic or clinical role');
  }
  if (countryName && haystack.includes(normalizeText(countryName))) {
    score += 10;
    reasons.push(`located in ${countryName}`);
  }
  return { accepted: score >= 55, score, reasons };
}

function countryLabel(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase());
  } catch {
    return undefined;
  }
}

/** Pick the best result; null when nothing fits or two different profiles fit equally well. */
export function pickProfile(author: LinkedInAuthor, results: SearchResult[], query: string): LinkedInMatch | null {
  const country = countryLabel(author.country);
  const scored = new Map<string, { result: SearchResult; score: CandidateScore }>();
  for (const result of results) {
    const url = normalizeProfileUrl(result.url);
    if (!url) continue;
    const score = scoreCandidate(author, result, country);
    if (!score.accepted) continue;
    const prev = scored.get(url);
    if (!prev || prev.score.score < score.score) scored.set(url, { result, score });
  }
  const ranked = [...scored.entries()].sort((a, b) => b[1].score.score - a[1].score.score);
  const best = ranked[0];
  if (!best) return null;
  const runnerUp = ranked[1];
  if (runnerUp && runnerUp[1].score.score === best[1].score.score) return null; // ambiguous: do not guess
  const [url, { result, score }] = best;
  const title = parseProfileTitle(result.title);
  return {
    url,
    name: title.name,
    headline: title.headline,
    location: locationFromSnippet(result.snippet),
    confidence: score.score >= 80 ? 'high' : 'medium',
    reasons: score.reasons,
    query,
  };
}

/** Look one author up. Tries name + institution first, then name + country. */
export async function findLinkedInProfile(author: LinkedInAuthor): Promise<LinkedInMatch | null> {
  const queries = [
    author.institution ? `"${author.name}" ${author.institution}` : undefined,
    `"${author.name}" ${countryLabel(author.country) ?? ''} professor OR researcher OR doctor`.trim(),
  ].filter((q): q is string => Boolean(q));
  for (const query of queries) {
    const results = await searchLinkedInIndex(query, 6);
    const match = pickProfile(author, results, query);
    if (match) return match;
  }
  return null;
}

// ---------------------------------------------------------------- niche discovery (LinkedIn agent)

export interface LinkedInProfile {
  url: string;
  name: string;
  headline?: string;
  location?: string;
  /** Institution named in the headline ("Professor at Qatar University"), when there is one. */
  institution?: string;
  snippet: string;
  query: string;
}

const INSTITUTION_WORDS = /universit|hospital|institut|college|academy|polytechnic|school of|faculty of|medical cent|research cent|klinik|clinic/i;

/** "Associate Professor at King Saud University" / "… · Qatar University" → the institution part. */
export function institutionFromHeadline(headline: string | undefined, snippet = ''): string | undefined {
  const text = `${headline ?? ''} · ${snippet}`;
  const at = text.match(/\b(?:at|@)\s+([A-Z][^·|,;\n]{3,90})/);
  if (at?.[1] && INSTITUTION_WORDS.test(at[1])) return at[1].trim().replace(/[.\s]+$/, '');
  const part = text
    .split(/\s*[·|,;\n]\s*|\s+-\s+/)
    .map((p) => p.trim())
    .find((p) => INSTITUTION_WORDS.test(p) && p.length <= 90 && !/^(professor|lecturer|dean|head)\b/i.test(p));
  return part?.replace(/^(?:at|@)\s+/i, '');
}

/** Rotating role words so later pages of a niche search reach different people. */
const ROLE_QUERIES = ['professor', 'researcher OR scientist', 'lecturer OR "assistant professor"', 'PhD OR postdoc', 'consultant OR physician OR clinician', 'author OR "published"'];

export function nicheQuery(topic: string, country: string | undefined, page: number): string {
  const roles = ROLE_QUERIES[(page - 1) % ROLE_QUERIES.length]!;
  return `"${topic}" (${roles})${country ? ` ${country}` : ''}`;
}

/** Turn search results into academic profiles; anything else (companies, jobs, posts, non-academics) is dropped. */
export function profilesFromResults(results: SearchResult[], query: string): LinkedInProfile[] {
  const out: LinkedInProfile[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    const url = normalizeProfileUrl(r.url);
    if (!url || seen.has(url)) continue;
    const { name, headline } = parseProfileTitle(r.title);
    const tokens = normalizeName(name).split(' ').filter(Boolean);
    if (tokens.length < 2 || tokens.length > 6 || /\d/.test(name)) continue;
    if (!looksAcademic(`${headline ?? ''} ${r.snippet}`)) continue;
    seen.add(url);
    out.push({
      url,
      name,
      headline,
      location: locationFromSnippet(r.snippet),
      institution: institutionFromHeadline(headline, r.snippet),
      snippet: r.snippet,
      query,
    });
  }
  return out;
}

/** One page of LinkedIn profiles for a niche (topic) in a country. */
export async function searchNicheProfiles(topic: string, countryCode: string | undefined, page: number): Promise<LinkedInProfile[]> {
  const query = nicheQuery(topic, countryLabel(countryCode), page);
  const results = await searchLinkedInIndex(query, 10);
  return profilesFromResults(results, query);
}

export { countryLabel };
