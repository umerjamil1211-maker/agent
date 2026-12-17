import { namesMatch, normalizeProfileUrl, parseProfileTitle, pickProfile, type LinkedInMatch } from '../lib/linkedin.js';
import { anyCountryName } from '../lib/regions.js';
import { searchLinkedInIndex, searchWeb, type SearchResult } from '../lib/search.js';
import { normalizeText } from '../lib/util.js';
import { contactsFromSnippet } from './social.js';

/**
 * Follow-up for social media leads, after the researcher:
 * - LinkedIn agent: the public LinkedIn profile of the person who posted;
 * - Phone hunter: a phone / email the search engine shows next to the business's name.
 * Both read search results only; no social network or LinkedIn page is ever opened.
 */

/** "Sara Khan", "Abdul Saleem AK": two to five words, a capital first. Not "@handle" or "Reddit post: …". */
export function looksLikePersonName(name: string | undefined): boolean {
  if (!name) return false;
  const clean = name.trim();
  if (/^@|\bpost\b|:|\d/i.test(clean)) return false;
  const words = clean.split(/\s+/);
  return words.length >= 2 && words.length <= 5 && /^\p{Lu}/u.test(clean);
}

/** The LinkedIn profile URL when a LinkedIn post link carries the poster's handle (/posts/<handle>_…). */
export function profileFromPostUrl(url: string): string | null {
  const m = /linkedin\.com\/posts\/([a-z0-9-]{3,100})_/i.exec(url);
  return m ? normalizeProfileUrl(`https://www.linkedin.com/in/${m[1]}`) : null;
}

/**
 * Pick the poster's profile from LinkedIn index results. The usual scoring needs a second signal
 * (company or country); for a post made ON LinkedIn, one result with the same name is enough.
 */
export function pickPosterProfile(
  poster: { name: string; business?: string; country?: string; network?: string },
  results: SearchResult[],
  query: string,
): LinkedInMatch | null {
  const match = pickProfile({ name: poster.name, institution: poster.business, country: poster.country }, results, query);
  if (match) return match;
  if (poster.network !== 'linkedin') return null;
  const same = new Map<string, SearchResult>();
  for (const r of results) {
    const url = normalizeProfileUrl(r.url);
    if (url && namesMatch(poster.name, parseProfileTitle(r.title).name)) same.set(url, r);
  }
  if (same.size !== 1) return null; // none, or two people with this name: do not guess
  const [url, r] = [...same.entries()][0]!;
  const title = parseProfileTitle(r.title);
  return { url, name: title.name, headline: title.headline, confidence: 'medium', reasons: ['name matches the person who posted on LinkedIn'], query };
}

/** Look the poster up in the search engine's LinkedIn index (one search). */
export async function findPosterLinkedIn(poster: { name: string; business?: string; country?: string; network?: string; postUrl?: string }): Promise<LinkedInMatch | null> {
  const fromLink = poster.postUrl ? profileFromPostUrl(poster.postUrl) : null;
  if (fromLink) {
    return { url: fromLink, name: poster.name, confidence: 'high', reasons: ['the LinkedIn post was published from this profile'], query: poster.postUrl! };
  }
  const where = poster.business || anyCountryName(poster.country ?? '') || '';
  const query = `"${poster.name}" ${where}`.trim();
  return pickPosterProfile(poster, await searchLinkedInIndex(query, 6), query);
}

export interface FoundContact {
  phone?: string;
  email?: string;
  sourceUrl: string;
  sourceTitle: string;
  query: string;
}

/**
 * The phone / email a search result prints next to the business's name: the result must name the
 * business, and social network results are skipped (they are never read).
 */
export function contactFromResults(company: string, country: string | undefined, results: SearchResult[], query: string): FoundContact | null {
  const key = normalizeText(company);
  if (key.length < 3) return null;
  for (const r of results) {
    if (/(facebook|instagram|linkedin|tiktok|reddit|twitter|x)\.com/i.test(r.url) || /google\.com\/goto/i.test(r.url)) continue;
    if (!normalizeText(`${r.title} ${r.snippet}`).includes(key)) continue;
    const found = contactsFromSnippet(`${r.title} ${r.snippet}`, country);
    if (found.phones[0] || found.emails[0]) {
      return { phone: found.phones[0], email: found.emails[0], sourceUrl: r.url, sourceTitle: r.title, query };
    }
  }
  return null;
}

/** One web search for the business's phone (and email) in its country. */
export async function searchBusinessContact(company: string, country: string | undefined): Promise<FoundContact | null> {
  const query = `"${company}" phone ${anyCountryName(country ?? '') ?? ''}`.trim();
  return contactFromResults(company, country, await searchWeb(query, { max: 8 }), query);
}
