import { NETWORK_LABEL, type SocialNetwork } from './socials.js';

/**
 * Links the team gives a brand ("look for leads here"): a business directory, a member list, an
 * events page, a Facebook group, a subreddit ... The Lead scout looks on each of these sites first,
 * following the brand's instructions. A website is read and searched inside; a social network is
 * never fetched or logged into, only searched through the search engine (`site:` the group / page).
 */

export const MAX_SOURCE_LINKS = 10;

export type SourceLink =
  | { kind: 'web'; url: string; host: string; /** `site:` scope: the host, plus the listing path when there is one */ site: string; label: string }
  | { kind: 'social'; url: string; network: SocialNetwork; site: string; /** Words added to every search (a hashtag, an @handle) */ term?: string; label: string };

const NETWORK_HOSTS: [RegExp, SocialNetwork][] = [
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$/, 'facebook'],
  [/(^|\.)instagram\.com$/, 'instagram'],
  [/(^|\.)(x|twitter)\.com$/, 'x'],
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)linkedin\.com$/, 'linkedin'],
  [/(^|\.)reddit\.com$/, 'reddit'],
];

function parse(raw: string): URL | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return null;
    return url;
  } catch {
    return null;
  }
}

/** Valid http(s) links, without repeats, at most MAX_SOURCE_LINKS. */
export function normalizeSourceLinks(values: readonly unknown[] | null | undefined): string[] {
  const out: string[] = [];
  for (const value of values ?? []) {
    const url = typeof value === 'string' ? parse(value) : null;
    if (!url) continue;
    url.hash = '';
    const text = url.toString().replace(/\/$/, '');
    if (!out.some((o) => o.toLowerCase() === text.toLowerCase())) out.push(text);
    if (out.length >= MAX_SOURCE_LINKS) break;
  }
  return out;
}

const parts = (url: URL) =>
  url.pathname
    .split('/')
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });

/** What the scout does with one link. */
export function classifySourceLink(raw: string): SourceLink | null {
  const url = parse(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, '');
  const network = NETWORK_HOSTS.find(([re]) => re.test(host))?.[1];
  const path = parts(url);
  const [a, b] = path;
  const href = url.toString();

  if (!network) {
    // A listing path (yellowpages.ae/category/restaurants) narrows the search; a page with a query string is read as given.
    const scope = path.length && path.length <= 4 && !/\.(php|aspx?|html?)$/i.test(path[path.length - 1]!) ? `${host}/${path.join('/')}` : host;
    return { kind: 'web', url: href, host, site: scope, label: scope };
  }
  const domain = { facebook: 'facebook.com', instagram: 'instagram.com', x: 'x.com', tiktok: 'tiktok.com', linkedin: 'linkedin.com', reddit: 'reddit.com' }[network];
  const social = (site: string, label: string, term?: string): SourceLink => ({ kind: 'social', url: href, network, site, label, ...(term ? { term } : {}) });

  switch (network) {
    case 'facebook':
      if (a === 'groups' && b) return social(`${domain}/groups/${b}`, `Facebook group ${b}`);
      if (a && !/\.php$/.test(a)) return social(`${domain}/${a}`, `Facebook page ${a}`);
      return social(domain, 'Facebook');
    case 'reddit':
      if ((a === 'r' || a === 'u' || a === 'user') && b) return social(`${domain}/${a === 'r' ? 'r' : 'user'}/${b}`, `${a === 'r' ? 'r' : 'u'}/${b} on Reddit`);
      return social(domain, 'Reddit');
    case 'instagram':
      // Posts live under /p/…, not under the account, so the account or tag is searched as words.
      if (a === 'explore' && b === 'tags' && path[2]) return social(domain, `#${path[2]} on Instagram`, `"#${path[2]}"`);
      if (a && !['p', 'reel', 'reels', 'explore', 'stories'].includes(a)) return social(domain, `@${a} on Instagram`, `"@${a}"`);
      return social(domain, 'Instagram');
    case 'x':
      if (a === 'hashtag' && b) return social(domain, `#${b} on X`, `"#${b}"`);
      if (a && !['search', 'i', 'home', 'explore'].includes(a)) return social(`${domain}/${a}`, `@${a} on X`);
      return social(domain, NETWORK_LABEL.x);
    case 'tiktok':
      if (a === 'tag' && b) return social(domain, `#${b} on TikTok`, `"#${b}"`);
      if (a?.startsWith('@')) return social(`${domain}/${a}`, `${a} on TikTok`);
      return social(domain, 'TikTok');
    case 'linkedin':
      // linkedin.com is never fetched: the posts of a person / company / group are found through the search index.
      if ((a === 'in' || a === 'company' || a === 'showcase' || a === 'school') && b) return social(`${domain}/posts/${b}`, `${b} on LinkedIn`);
      if (a === 'groups' && b) return social(domain, `LinkedIn group ${b}`, `"${b.replace(/[-_]+/g, ' ')}"`);
      return social(`${domain}/posts`, 'LinkedIn posts');
  }
}

const ONLY_LINKS = [
  // "only on this link", "only from these sites", "only use the links", "just this url"
  /\b(only|just|solely|exclusively|sirf|srif|sirf)\b[^.\n]{0,40}\b(links?|urls?|sites?|websites?|pages?)\b/i,
  // "this link only", "links only"
  /\b(links?|urls?|sites?|websites?|pages?)\b[^.\n]{0,12}\b(only|sirf|srif)\b/i,
  // "nowhere else", "don't search anywhere else", "no other site"
  /\bnowhere else\b|\b(not?|never|don'?t)\b[^.\n]{0,30}\b(anywhere|other)\b[^.\n]{0,12}\b(else|sites?|websites?|search(es)?|sources?)\b/i,
];

/** Do the team's instructions say to take leads only from the links they gave? */
export function instructionsSayLinksOnly(text: string): boolean {
  return ONLY_LINKS.some((re) => re.test(text));
}

/**
 * Leads come only from the brand's links, never from AI-planned searches: the team turned the switch
 * on, or its instructions say so ("only on this link"). Without a link there is nothing to search.
 */
export function wantsLinksOnly(links: readonly string[], toggle: boolean | null | undefined, instructions: readonly Partial<Record<string, string>>[]): boolean {
  if (!links.length) return false;
  if (toggle) return true;
  return instructions.some((set) => ['all', 'strategist', 'finder'].some((key) => instructionsSayLinksOnly(set[key] ?? '')));
}

/** Links typed that are not web links at all ("amazon kindle", "htps//x"): reported, never dropped silently. */
export function invalidSourceLinks(values: readonly string[]): string[] {
  return values.map((v) => v.trim()).filter((v) => v && !parse(v));
}
