import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { normalizePhone } from '../lib/contact.js';
import { instructionsBlock, instructionsReminder } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { anyCountryName } from '../lib/regions.js';
import { searchWeb, type SearchResult } from '../lib/search.js';
import { NETWORK_DOMAIN, NETWORK_LABEL, type SocialNetwork } from '../lib/socials.js';
import { normalizeText, truncate } from '../lib/util.js';
import type { Prospect } from '../orchestrator/types.js';
import { avoidNote, brandBrief, type WebCandidate } from './web-hunter.js';

/**
 * Social media agent for service brands: finds businesses through their public Instagram, Facebook,
 * X and TikTok pages.
 *
 * 1. Plan: the model turns what the brand sells and who buys it into business types that run their
 *    own Instagram / Facebook page ("bakery", "dental clinic", "boutique hotel").
 * 2. Search: each plan runs on the search engine with site:instagram.com / site:facebook.com. Only
 *    the result itself (URL, title, snippet) is used: Instagram and Facebook are never fetched or
 *    logged into (their terms forbid automated access).
 * 3. Judge: the model keeps business pages that are likely customers and drops personal accounts,
 *    influencers, meme / fan pages and competitors. The business name must be printed in the result.
 * 4. The researchers then find the business's own website and the email / phone it publishes;
 *    an email, phone or website printed in the page's bio snippet counts too.
 */

export { NETWORK_LABEL, PAGE_NETWORKS, SOCIAL_NETWORKS, type SocialNetwork } from '../lib/socials.js';

export interface SocialPlan {
  /** A business type as it describes itself on its page ("dental clinic", "coffee shop"). */
  niche: string;
  /** Extra words that show the business needs the service now ("opening soon", "now hiring"). */
  signals: string[];
  why: string;
}

export interface SocialAccount {
  network: SocialNetwork;
  url: string;
  handle: string;
  name: string;
  title: string;
  snippet: string;
  query: string;
  country?: string;
  emails: string[];
  phones: string[];
  website?: string;
}

export interface JudgedAccount extends SocialAccount {
  fit: number;
  business: string;
  reason: string;
}

/** Accounts below this fit score are not worth an email. */
export const MIN_SOCIAL_FIT = 65;

// ---------------------------------------------------------------- URLs and results

const IG_RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'direct', 'about', 'legal', 'developer', 'web', 'tags', 'locations', 'popular']);
const FB_RESERVED = new Set([
  'groups', 'events', 'watch', 'photo', 'photo.php', 'photos', 'posts', 'story.php', 'permalink.php', 'marketplace', 'login', 'login.php',
  'share', 'sharer', 'sharer.php', 'hashtag', 'help', 'policies', 'policy.php', 'reel', 'reels', 'video', 'videos', 'gaming', 'people',
  'public', 'search', 'profile.php', 'pages', 'notes', 'media', 'business', 'ads', 'privacy', 'terms', 'home.php', 'l.php', 'dialog', 'plugins',
]);
const X_RESERVED = new Set([
  'i', 'home', 'search', 'explore', 'hashtag', 'intent', 'share', 'settings', 'messages', 'notifications', 'login', 'signup', 'tos', 'privacy',
  'compose', 'about', 'download', 'jobs', 'communities', 'lists', 'topics', 'x', 'twitter',
]);

/** The account's canonical page URL and handle, or null for posts, reels, groups, personal profile IDs and the like. */
export function normalizeSocialUrl(raw: string): { network: SocialNetwork; url: string; handle: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const first = decodeURIComponent(url.pathname.split('/').filter(Boolean)[0] ?? '');
  if (/(^|\.)instagram\.com$/.test(host)) {
    const handle = first.toLowerCase();
    if (!/^[a-z0-9._]{2,30}$/.test(handle) || IG_RESERVED.has(handle)) return null;
    return { network: 'instagram', url: `https://www.instagram.com/${handle}/`, handle };
  }
  if (/(^|\.)facebook\.com$/.test(host) || host === 'fb.com') {
    if (!/^[A-Za-z0-9.\-]{3,80}$/.test(first) || FB_RESERVED.has(first.toLowerCase())) return null;
    return { network: 'facebook', url: `https://www.facebook.com/${first}`, handle: first };
  }
  const second = url.pathname.split('/').filter(Boolean)[1]?.toLowerCase();
  if (/(^|\.)(x|twitter)\.com$/.test(host)) {
    if (!/^[A-Za-z0-9_]{2,15}$/.test(first) || X_RESERVED.has(first.toLowerCase()) || second === 'status') return null;
    return { network: 'x', url: `https://x.com/${first}`, handle: first.toLowerCase() };
  }
  if (/(^|\.)tiktok\.com$/.test(host)) {
    const handle = first.replace(/^@/, '').toLowerCase();
    if (!first.startsWith('@') || !/^[a-z0-9._]{2,24}$/.test(handle) || second === 'video' || second === 'photo') return null;
    return { network: 'tiktok', url: `https://www.tiktok.com/@${handle}`, handle };
  }
  return null;
}

/** The account's name from a result title: "Name (@handle) • Instagram photos and videos", "Name | Facebook", "Name - Home". */
export function socialName(title: string, network: SocialNetwork): string {
  let t = title.replace(/\s+/g, ' ').trim();
  if (network === 'instagram') t = t.replace(/\s*\(@[^)]*\).*$/, '').replace(/\s*[•·|-]\s*Instagram.*$/i, '');
  else if (network === 'x' || network === 'tiktok')
    t = t.replace(/\s*\(@[^)]*\).*$/, '').replace(/\s*(\/|\||on)\s*(X|Twitter|TikTok)\b.*$/i, '');
  else t = t.replace(/\s*[|·•-]\s*(Facebook|Home|About|Posts|Photos|Reviews|Menu|Services|Shop)\b.*$/i, '').replace(/\s*\|\s*[^|]*$/, (m) => (/facebook/i.test(m) ? '' : m));
  return t.replace(/^Instagram\s*[-:]\s*/i, '').trim();
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+|00)\d[\d\s().-]{7,18}\d|\b0\d{2,4}[\s-]?\d{3}[\s-]?\d{3,4}\b/g;
const DOMAIN = /\b((?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9-]{1,62}\.(?:[a-z]{2,10})(?:\.[a-z]{2})?)(?:\/[^\s,)]*)?/gi;
/** Link-in-bio, chat and short-link hosts: not the business's own website. */
const NOT_A_SITE = /(^|\.)(instagram|facebook|fb|linktr|linktree|beacons|bio|taplink|wa|whatsapp|t|bit|tinyurl|goo|tiktok|youtube|youtu|twitter|x|snapchat|threads|linkedin|google|gmail|hotmail|yahoo|outlook|icloud|msha|lnk|campsite)\.[a-z.]+$/i;

/** Email, phone and website printed in a result's bio snippet. */
export function contactsFromSnippet(text: string, country?: string): { emails: string[]; phones: string[]; website?: string } {
  const emails = [...new Set((text.match(EMAIL) ?? []).map((e) => e.toLowerCase().replace(/\.$/, '')))].slice(0, 2);
  const phones: string[] = [];
  for (const raw of text.match(PHONE) ?? []) {
    const n = normalizePhone(raw, country);
    if (n?.valid && !phones.includes(n.e164)) phones.push(n.e164);
  }
  let website: string | undefined;
  const withoutEmails = text.replace(EMAIL, ' ');
  for (const m of withoutEmails.matchAll(DOMAIN)) {
    const candidate = m[1]!.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase();
    if (NOT_A_SITE.test(candidate) || /\.(jpg|png|gif|webp|php|html?)$/.test(candidate) || !/\.[a-z]{2,}$/.test(candidate)) continue;
    // A word joined to the next by a full stop ("Dubai.Open") is not a domain: real TLDs only.
    if (!/\.(com|net|org|co|io|ae|sa|qa|kw|bh|om|pk|uk|us|ca|au|de|fr|in|eg|tr|sg|biz|info|shop|store|online|site|me|app|dev|agency|studio|clinic|health|restaurant|cafe)(\.[a-z]{2})?$/.test(candidate)) continue;
    website = `https://${candidate}`;
    break;
  }
  return { emails, phones: phones.slice(0, 2), website };
}

/** Search results that are business-looking account pages. */
export function accountsFromResults(results: SearchResult[], query: string, country?: string): SocialAccount[] {
  const out: SocialAccount[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    const page = normalizeSocialUrl(r.url);
    if (!page || seen.has(page.url)) continue;
    const name = socialName(r.title, page.network);
    if (name.length < 2 || name.length > 100) continue;
    seen.add(page.url);
    const contacts = contactsFromSnippet(`${r.title} ${r.snippet}`, country);
    out.push({ ...page, name, title: r.title, snippet: r.snippet, query, country, ...contacts });
  }
  return out;
}

/**
 * One search for a plan on a network. Rounds rotate the plan's signal words, so each round reaches
 * different pages rather than the next page of the same ones.
 */
export function socialQuery(plan: SocialPlan, country: string | undefined, round: number): string {
  const where = country ? ` ${anyCountryName(country) ?? country}` : '';
  const signal = round > 1 && plan.signals.length ? ` "${plan.signals[(round - 2) % plan.signals.length]}"` : '';
  return `"${plan.niche}"${signal}${where}`;
}

/** One page of accounts for a plan on a network in a country. */
export async function searchAccounts(plan: SocialPlan, network: SocialNetwork, country: string | undefined, round: number): Promise<{ query: string; accounts: SocialAccount[] }> {
  const query = socialQuery(plan, country, round);
  const results = await searchWeb(query, { domain: NETWORK_DOMAIN[network], max: 10, page: round > 2 ? 2 : 1 });
  return { query: `${query} on ${NETWORK_LABEL[network]}`, accounts: accountsFromResults(results, query, country) };
}

// ---------------------------------------------------------------- the model

const PlanSchema = z.object({
  searches: z.array(z.object({ niche: z.string(), signals: z.array(z.string()), why: z.string() })),
});

const PLAN_PROMPT = `You plan Instagram, Facebook, X and TikTok searches that find BUSINESSES who would buy a client's service.

Rules:
- 6 to 10 searches, the most likely buyers first. Each has:
  - niche: a business type that runs its own Instagram, Facebook, X or TikTok page, 1 to 4 words, as such a business describes itself in its bio (e.g. "dental clinic", "bakery", "real estate agency", "boutique hotel", "fitness studio", "online store"). Concrete, never generic ("business", "companies", "SMEs").
  - signals: 2 to 4 short phrases such a page prints when it needs the client's service NOW (e.g. "opening soon", "now open", "new branch", "now hiring", "coming soon", "launching"). Words that really appear in bios or posts.
  - why: one sentence: why this business type needs the client now.
- Use the client's ideal customers and buying signals below; spread the searches over different business types.
- NEVER target the client's competitors (businesses selling the same service), influencers, bloggers or personal accounts.
- Do not add a country or city: the team adds the markets itself.`;

/** The model's social search plan for one brand. Operator niches, when given, come first. */
export async function planSocialSearches(brand: BrandInfo, hints: string[] = [], avoid: string[] = []): Promise<SocialPlan[]> {
  const parsed = await parseStructured(PlanSchema, 'social_plan', [
    { role: 'system', content: `${PLAN_PROMPT}${instructionsBlock(brand, 'finder')}` },
    { role: 'user', content: `${brandBrief(brand)}${hints.length ? `\n\nThe team wants these business types searched first: ${hints.join('; ')}` : ''}${avoidNote(avoid, 'business types')}` },
  ]);
  return cleanSocialPlan(parsed.searches, hints);
}

export function cleanSocialPlan(searches: { niche: string; signals: string[]; why: string }[], hints: string[] = []): SocialPlan[] {
  const out: SocialPlan[] = [];
  const seen = new Set<string>();
  const generic = /^(business(es)?|compan(y|ies)|smes?|organi[sz]ations?|firms?|industry|clients?|brands?|shops?)$/i;
  for (const s of searches) {
    const niche = s.niche.replace(/["()]/g, '').replace(/\s+/g, ' ').trim();
    const key = normalizeText(niche);
    if (!niche || niche.length > 60 || generic.test(niche) || seen.has(key)) continue;
    seen.add(key);
    const signals = [...new Set(s.signals.map((x) => x.replace(/["()]/g, '').trim()).filter((x) => x.length >= 3 && x.length <= 40))].slice(0, 4);
    out.push({ niche, signals, why: truncate(s.why.trim(), 200) });
  }
  for (const hint of hints) {
    const key = normalizeText(hint);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.unshift({ niche: hint.trim(), signals: ['now open', 'opening soon', 'new branch'], why: 'Business type chosen by the team' });
  }
  return out.slice(0, 12);
}

const JudgeSchema = z.object({
  accounts: z.array(
    z.object({
      index: z.number(),
      fit: z.number(),
      business: z.string(),
      country: z.string(),
      reason: z.string(),
    }),
  ),
});

const JUDGE_PROMPT = `You qualify social media search results as sales leads for the client described below. For EACH numbered account return:
- index: its number.
- fit: 0 to 100, how likely this business is to BUY the client's service soon.
  80+: the page of a real business that is clearly one of the client's ideal customers, ideally showing a sign it needs the service now.
  60-79: a relevant business, but the need is likely rather than clear.
  below 40: a personal account, influencer, blogger, meme / fan / news page, community group, a competitor (sells the same service as the client), or not a customer type.
- business: the business name, copied EXACTLY as the title or snippet prints it, else "". Never guess.
- country: ISO-2 code if the page makes the location clear, else "".
- reason: one short sentence a salesperson can act on: what the business is and why it needs the client's service (no flattery, no invented facts).
Judge only from what the result shows.`;

/** Score a batch of accounts (at most ~10) against the brand. Only good fits with a printed name are kept. */
export async function judgeAccounts(accounts: SocialAccount[], brand: BrandInfo): Promise<JudgedAccount[]> {
  if (!accounts.length) return [];
  const list = accounts
    .map((a, i) => `${i + 1}. [${NETWORK_LABEL[a.network]}] ${a.title}\n   ${truncate(a.snippet.replace(/\s+/g, ' '), 320)}`)
    .join('\n');
  const parsed = await parseStructured(JudgeSchema, 'social_judge', [
    { role: 'system', content: `${JUDGE_PROMPT}\n\n${brandBrief(brand)}${instructionsBlock(brand, 'finder')}` },
    { role: 'user', content: list + instructionsReminder(brand, 'finder') },
  ]);
  return keepGoodAccounts(parsed.accounts, accounts, brand);
}

/** The model's verdicts, checked: the name must be printed in the result and must not be the brand itself. */
export function keepGoodAccounts(verdicts: z.infer<typeof JudgeSchema>['accounts'], accounts: SocialAccount[], brand: BrandInfo): JudgedAccount[] {
  const out: JudgedAccount[] = [];
  const brandName = normalizeText(brand.name);
  const used = new Set<number>();
  for (const v of verdicts) {
    const account = accounts[v.index - 1];
    if (!account || used.has(v.index)) continue;
    used.add(v.index);
    const fit = Math.max(0, Math.min(100, Math.round(v.fit)));
    const business = v.business.replace(/\s+/g, ' ').trim();
    if (fit < MIN_SOCIAL_FIT || business.length < 2 || business.length > 120) continue;
    const printed = normalizeText(`${account.title} ${account.snippet}`);
    const name = normalizeText(business);
    if (!name || !printed.includes(name)) continue; // invented by the model
    if (name === brandName) continue;
    const country = anyCountryName(v.country) ? v.country.trim().toUpperCase() : account.country;
    out.push({ ...account, fit, business, country, reason: truncate(v.reason.trim() || 'Likely customer', 280) });
  }
  return out.sort((a, b) => b.fit - a.fit);
}

/** The judged account as a business candidate for the researchers. */
export function candidateFromAccount(a: JudgedAccount): WebCandidate {
  return {
    company: a.business,
    website: a.website,
    country: a.country,
    signal: a.reason,
    email: a.emails[0],
    phone: a.phones[0],
    sourceUrl: a.url,
    sourceTitle: `${a.name} (${NETWORK_LABEL[a.network]} page)`,
  };
}

/** Mark a prospect built from an account as found on that network, with the page as its first source. */
export function attachAccount(prospect: Prospect, a: JudgedAccount): void {
  prospect.discoveredVia = a.network;
  const first = prospect.sources[0];
  if (first && first.url === a.url) first.type = sourceType(a.network);
}

/** The evidence source type for a page or post on a network (INSTAGRAM, FACEBOOK, X, TIKTOK, LINKEDIN, REDDIT). */
export function sourceType(network: SocialNetwork): string {
  return network.toUpperCase();
}
