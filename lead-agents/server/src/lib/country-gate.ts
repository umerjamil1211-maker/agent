import type { Prospect } from '../orchestrator/types.js';
import { normalizePhone } from './contact.js';
import { anyCountryName, isoCountry } from './regions.js';
import { normalizeText } from './util.js';

/**
 * Last check before a lead is saved: a brand limited to some countries only takes leads from them,
 * whatever found the lead (web search, social media, LinkedIn or papers). Every clue the lead
 * carries is read: its country, its phone numbers, its website's country domain and the location
 * on its LinkedIn profile. A lead with no clue at all came from a search run in an allowed country.
 */

/** Country domains used as generic names (.io, .co, .ai …): they say nothing about where a business is. */
const GENERIC_CC = new Set(['io', 'co', 'ai', 'me', 'tv', 'fm', 'ly', 'to', 'gg', 'sh', 'ws', 'cc', 'so', 'app', 'is', 'it', 'am', 'im', 'la', 'ms', 'nu', 'tk', 'vc', 'gl', 'ac', 'ag', 'gd', 'sc']);
const CC_TO_ISO: Record<string, string> = { uk: 'GB' };

/** The country a website's domain names (.co.uk → GB, .ae → AE, .com.pk → PK), or undefined. */
export function countryOfDomain(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  const tld = host.split('.').pop() ?? '';
  if (tld.length !== 2 || GENERIC_CC.has(tld)) return undefined;
  const code = CC_TO_ISO[tld] ?? tld.toUpperCase();
  return anyCountryName(code) ? code : undefined;
}

/** Big cities people write instead of the country ("Dubai", "Lahore"). */
const CITY_COUNTRY: Record<string, string> = {
  dubai: 'AE', 'abu dhabi': 'AE', sharjah: 'AE', ajman: 'AE', riyadh: 'SA', jeddah: 'SA', dammam: 'SA', doha: 'QA', muscat: 'OM', manama: 'BH', 'kuwait city': 'KW',
  karachi: 'PK', lahore: 'PK', islamabad: 'PK', rawalpindi: 'PK', london: 'GB', manchester: 'GB', birmingham: 'GB', 'new york': 'US', 'san francisco': 'US', 'los angeles': 'US',
  chicago: 'US', toronto: 'CA', vancouver: 'CA', sydney: 'AU', melbourne: 'AU', berlin: 'DE', munich: 'DE', mumbai: 'IN', delhi: 'IN', bangalore: 'IN', bengaluru: 'IN',
  hyderabad: 'IN', cairo: 'EG', istanbul: 'TR', ankara: 'TR', singapore: 'SG', paris: 'FR', amsterdam: 'NL', dublin: 'IE',
};

let countryWords: [string, string][] | undefined;
/** Every country name (and a few short forms) with its code, longest first. */
function countryNames(): [string, string][] {
  if (countryWords) return countryWords;
  const pairs: [string, string][] = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const name = anyCountryName(code);
      // "UK" is named "United Kingdom" too: it maps to GB, the code the brand's countries use.
      if (name) pairs.push([normalizeText(name), isoCountry(code) ?? code]);
    }
  }
  pairs.push(['uae', 'AE'], ['emirates', 'AE'], ['ksa', 'SA'], ['uk', 'GB'], ['england', 'GB'], ['scotland', 'GB'], ['usa', 'US'], ['united states', 'US']);
  for (const [city, code] of Object.entries(CITY_COUNTRY)) pairs.push([city, code]);
  countryWords = pairs.sort((x, y) => y[0].length - x[0].length);
  return countryWords;
}

/** The country a location text names ("Greater London, England", "Dubai, UAE"), or undefined. */
export function countryOfText(text: string | undefined | null): string | undefined {
  if (!text) return undefined;
  const words = ` ${normalizeText(text)} `;
  for (const [name, code] of countryNames()) {
    if (name.length >= 3 || name === 'uk') {
      if (words.includes(` ${name} `)) return code;
    }
  }
  return undefined;
}

/** What a saved lead carries that tells where it is. */
export interface CountryClues {
  post?: string | null;
  phones?: (string | null | undefined)[];
  website?: string | null;
  linkedinLocation?: string | null;
  country?: string | null;
}

/**
 * The lead's country for the leads table, best clue first: what its post says, its phones, its
 * website's country domain, its LinkedIn location, then the country the search ran in. With
 * `prefer` (the brand's countries), a clue inside them wins. Undefined when nothing tells.
 */
export function leadCountry(clues: CountryClues, prefer: readonly string[] = []): string | undefined {
  const found: string[] = [];
  const add = (code: string | null | undefined) => {
    const c = code?.trim().toUpperCase();
    if (c && anyCountryName(c) && !found.includes(c)) found.push(c);
  };
  add(clues.post);
  for (const phone of clues.phones ?? []) if (phone) add(normalizePhone(phone)?.country);
  add(countryOfDomain(clues.website));
  add(countryOfText(clues.linkedinLocation));
  add(clues.country);
  return found.find((c) => prefer.includes(c)) ?? found[0];
}

/** The same clues read from a prospect before it is saved. */
export function prospectCountry(p: Prospect, prefer: readonly string[] = []): string | undefined {
  return leadCountry(
    {
      post: p.post ? p.author.country : undefined,
      phones: [p.phone?.value, ...(p.phones ?? []).map((ph) => ph.value)],
      website: p.website,
      linkedinLocation: p.linkedin?.location,
      country: p.author.country,
    },
    prefer,
  );
}

/**
 * Why the lead is outside the allowed countries ("in Pakistan (phone)"), or undefined when it may be
 * kept. A lead is kept when any clue points inside the allowed countries: a business in Dubai with a
 * .com site and a UK office number is still a UAE lead.
 */
export function outsideAllowedCountries(p: Prospect, only: readonly string[]): string | undefined {
  if (!only.length) return undefined;
  const clues: { code: string; from: string }[] = [];
  const add = (code: string | undefined | null, from: string) => {
    const c = isoCountry(code);
    if (c) clues.push({ code: c, from });
  };
  // A post's country is what the post itself says; a web lead's country is often only the country
  // the search ran in, so its phones, site and profile speak first.
  if (p.post) add(p.author.country, 'post');
  for (const ph of [...(p.phones ?? []), ...(p.phone ? [p.phone] : [])]) add(normalizePhone(ph.value)?.country, 'phone');
  add(countryOfDomain(p.website), 'website');
  add(countryOfText(p.linkedin?.location), 'LinkedIn location');
  if (!clues.length) add(p.author.country, 'country');
  if (!clues.length || clues.some((c) => only.includes(c.code))) return undefined;
  const first = clues[0]!;
  return `${anyCountryName(first.code) ?? first.code} (${first.from})`;
}
