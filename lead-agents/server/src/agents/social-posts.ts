import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { instructionsBlock, instructionsReminder } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { anyCountryName } from '../lib/regions.js';
import { searchWeb, type SearchResult } from '../lib/search.js';
import { NETWORK_DOMAIN, NETWORK_LABEL, type SocialNetwork } from '../lib/socials.js';
import { normalizeText, truncate } from '../lib/util.js';
import type { Prospect } from '../orchestrator/types.js';
import { contactsFromSnippet, sourceType } from './social.js';
import { avoidNote, brandBrief, type WebCandidate } from './web-hunter.js';

/**
 * Buying-posts agent: finds public posts where someone asks for what the brand sells ("need a
 * website for my shop", "can anyone recommend a logo designer?").
 *
 * 1. Plan: the model lists what buyers of the brand's services ask for ("website", "ERP").
 * 2. Search: each topic, with asking words ("looking for", "need a", "recommend"), runs on the search engine with site:x.com, site:facebook.com, ... Only the
 *    result itself (URL, title, snippet) is read: the networks are never fetched or logged into.
 * 3. Judge: the model keeps posts by someone who wants to BUY (drops freelancers and agencies
 *    advertising the same service, job seekers, tutorials) and reads who posted, what they need, and
 *    the email / phone / website the post prints.
 * 4. A business that posted gets its website and contacts researched; a person is kept only when the
 *    post itself prints an email or phone, otherwise the post is shown to the team to answer by hand.
 */

export interface IntentPlan {
  /** What buyers ask for, as they name it ("website", "logo designer", "ERP"). */
  topic: string;
  /** The brand's service it asks for. */
  service: string;
}

export interface SocialPost {
  network: SocialNetwork;
  url: string;
  /** The account that posted, when the URL shows it. */
  handle?: string;
  /** Where it was posted when it is a group or subreddit ("r/dubai"). */
  place?: string;
  /** The poster's name as the result title prints it ("Sara Khan on X: ..."). */
  author?: string;
  title: string;
  snippet: string;
  query: string;
  country?: string;
  emails: string[];
  phones: string[];
  website?: string;
}

export interface JudgedPost extends SocialPost {
  fit: number;
  poster: string;
  business: string;
  need: string;
  /** The brand's service this buyer needs, as the brand names it. */
  service: string;
  reason: string;
}

/** Posts below this fit score are not real buyers of the brand's service. */
export const MIN_POST_FIT = 60;

// ---------------------------------------------------------------- URLs and results

function pathParts(url: URL): string[] {
  return url.pathname
    .split('/')
    .filter(Boolean)
    .map((p) => decodeURIComponent(p));
}

/** The post's canonical URL with the account or group it belongs to, or null when the URL is not a single post. */
export function normalizePostUrl(raw: string): { network: SocialNetwork; url: string; handle?: string; place?: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const parts = pathParts(url);
  const [a, b, c, d] = parts;
  if (/(^|\.)(x|twitter)\.com$/.test(host)) {
    if (!a || b !== 'status' || !/^\d{5,25}$/.test(c ?? '')) return null;
    return { network: 'x', url: `https://x.com/${a}/status/${c}`, handle: a.toLowerCase() };
  }
  if (/(^|\.)instagram\.com$/.test(host)) {
    const at = parts.findIndex((p) => p === 'p' || p === 'reel' || p === 'reels');
    const id = at >= 0 ? parts[at + 1] : undefined;
    if (!id || !/^[A-Za-z0-9_-]{5,40}$/.test(id)) return null;
    const handle = at === 1 && a && /^[a-z0-9._]{2,30}$/i.test(a) ? a.toLowerCase() : undefined;
    return { network: 'instagram', url: `https://www.instagram.com/${parts[at] === 'p' ? 'p' : 'reel'}/${id}/`, handle };
  }
  if (/(^|\.)facebook\.com$/.test(host)) {
    if (a === 'permalink.php' || a === 'story.php') {
      const story = url.searchParams.get('story_fbid');
      const id = url.searchParams.get('id');
      if (!story || !id) return null;
      return { network: 'facebook', url: `https://www.facebook.com/permalink.php?story_fbid=${encodeURIComponent(story)}&id=${encodeURIComponent(id)}` };
    }
    if (a === 'groups' && b && (c === 'posts' || c === 'permalink') && d) {
      return { network: 'facebook', url: `https://www.facebook.com/groups/${b}/${c}/${d}/`, place: `group ${b}` };
    }
    if (a && b === 'posts' && c) return { network: 'facebook', url: `https://www.facebook.com/${a}/posts/${c}`, handle: a };
    return null;
  }
  if (/(^|\.)tiktok\.com$/.test(host)) {
    if (!a?.startsWith('@') || b !== 'video' || !/^\d{5,25}$/.test(c ?? '')) return null;
    return { network: 'tiktok', url: `https://www.tiktok.com/${a.toLowerCase()}/video/${c}`, handle: a.slice(1).toLowerCase() };
  }
  if (/(^|\.)linkedin\.com$/.test(host)) {
    if (a === 'posts' && b) {
      const handle = b.split('_')[0];
      return { network: 'linkedin', url: `https://www.linkedin.com/posts/${b}`, handle: handle && handle !== b ? handle : undefined };
    }
    if (a === 'feed' && b === 'update' && c?.startsWith('urn:li:')) return { network: 'linkedin', url: `https://www.linkedin.com/feed/update/${c}/` };
    return null;
  }
  if (/(^|\.)reddit\.com$/.test(host)) {
    if (a !== 'r' || !b || c !== 'comments' || !d) return null;
    return { network: 'reddit', url: `https://www.reddit.com/r/${b}/comments/${d}/${parts[4] ? `${parts[4]}/` : ''}`, place: `r/${b}` };
  }
  return null;
}

/** The poster's name from a result title ("Sara Khan on X: \"...\"", "Ali Raza on LinkedIn: ..."), else undefined. */
export function postAuthor(title: string): string | undefined {
  const m = /^\s*(.{2,80}?)\s+(?:\(@[^)]+\)\s+)?on (?:Instagram|X|Twitter|LinkedIn|TikTok|Facebook|Reddit)\s*:/i.exec(title) ?? /^\s*(.{2,80}?)['’]s Post\b/i.exec(title);
  const name = m?.[1]?.replace(/^["'“]|["'”]$/g, '').trim();
  if (!name || /^r\//i.test(name) || /^(a|the) (post|user)$/i.test(name)) return undefined;
  return name;
}

/**
 * A google.com/goto redirect (how the search provider sometimes links LinkedIn and Reddit posts):
 * kept as the post's link when the search was limited to that network, since it opens the post.
 */
export function isSearchRedirect(raw: string): boolean {
  try {
    const url = new URL(raw);
    return /(^|\.)google\.[a-z.]+$/.test(url.hostname) && url.pathname === '/goto' && url.searchParams.has('url');
  } catch {
    return false;
  }
}

/** Search results that are single posts. `network` is the network the search was limited to. */
export function postsFromResults(results: SearchResult[], query: string, country?: string, network?: SocialNetwork): SocialPost[] {
  const out: SocialPost[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    const post = normalizePostUrl(r.url) ?? (network && isSearchRedirect(r.url) ? { network, url: r.url } : null);
    if (!post) continue;
    // A redirect link differs on every search: the post's own words tell repeats apart.
    const key = isSearchRedirect(post.url) ? `${post.network}:${normalizeText(`${r.title} ${r.snippet.slice(0, 120)}`)}` : post.url;
    if (seen.has(key)) continue;
    seen.add(key);
    const author = postAuthor(r.title);
    out.push({ ...post, ...(author ? { author } : {}), title: r.title, snippet: r.snippet, query, country, ...contactsFromSnippet(`${r.title} ${r.snippet}`, country) });
  }
  return out;
}

/** How people name their country in a post ("UAE", not "United Arab Emirates"). */
const SHORT_COUNTRY: Record<string, string> = { AE: 'UAE', GB: 'UK', US: 'USA', SA: 'Saudi Arabia', KR: 'Korea' };
/** Where buyers post: LinkedIn posts live under /posts. */
const POST_DOMAIN: Partial<Record<SocialNetwork, string>> = { linkedin: 'linkedin.com/posts' };
/** The words a buyer asks with, one set per round: each round reaches other posts. */
const ASKS = [
  ['looking for', 'need a', 'need an', 'need someone'],
  ['recommend', 'any suggestions', 'anyone know', 'who can'],
];

/** A search for posts asking for a topic: `("looking for" OR "need a" ...) "ERP" UAE`. */
export function intentQuery(plan: IntentPlan, country: string | undefined, round = 1): string {
  const code = country?.trim().toUpperCase();
  const where = code ? ` ${SHORT_COUNTRY[code] ?? anyCountryName(code) ?? code}` : '';
  const asks = ASKS[(round - 1) % ASKS.length]!;
  return `(${asks.map((a) => `"${a}"`).join(' OR ')}) "${plan.topic}"${where}`;
}

/** One page of posts (from the last year) asking for a topic on a network in a country. */
export async function searchPosts(plan: IntentPlan, network: SocialNetwork, country: string | undefined, round: number): Promise<{ query: string; posts: SocialPost[] }> {
  const query = intentQuery(plan, country, round);
  const results = await searchWeb(query, { domain: POST_DOMAIN[network] ?? NETWORK_DOMAIN[network], max: 10, page: round > ASKS.length ? 2 : 1, recent: true });
  return { query: `“${plan.topic}”${country ? ` in ${SHORT_COUNTRY[country.toUpperCase()] ?? anyCountryName(country) ?? country}` : ''} on ${NETWORK_LABEL[network]}`, posts: postsFromResults(results, query, country, network) };
}

// ---------------------------------------------------------------- the model

const PlanSchema = z.object({ topics: z.array(z.object({ topic: z.string(), service: z.string() })) });

const PLAN_PROMPT = `You list what people ask for in PUBLIC social media posts when they want to BUY the client's service ("Looking for a good ERP for my trading company", "Need a website for my bakery, any recommendations?"), so the team can find those posts.

Rules:
- 8 to 12 topics, spread over the client's services, the most asked-for first.
- Each topic is 1 to 3 words, the plain name buyers use for what they want: "website", "web developer", "logo designer", "ERP", "CRM", "HR software", "mobile app developer", "fleet tracking". Short and common: the search adds "looking for", "need a", "recommend" itself.
- Never words only sellers use ("digital transformation solutions", "end-to-end services").
- No country or city: the team adds the markets itself. No quotes, hashtags or emoji.
- service: the client's service the topic asks for, as named below.`;

/** What buyers of the brand's services ask for in posts. Operator topics, when given, come first. */
export async function planIntentSearches(brand: BrandInfo, hints: string[] = [], avoid: string[] = []): Promise<IntentPlan[]> {
  const parsed = await parseStructured(PlanSchema, 'intent_plan', [
    { role: 'system', content: `${PLAN_PROMPT}${instructionsBlock(brand, 'finder')}` },
    {
      role: 'user',
      content: `${brandBrief(brand)}\n\nServices: ${brand.services.map((s) => s.name).join('; ')}${hints.length ? `\n\nThe team wants these searched first: ${hints.join('; ')}` : ''}${avoidNote(avoid, 'topics')}`,
    },
  ]);
  return cleanIntentPlan(parsed.topics, hints);
}

/** "need a website" -> "website": the search adds the asking words itself. */
const LEADING_ASK = /^(i |we )?(really )?(need|needs|want|looking for|searching for|recommend|suggest|anyone know|who can (build|make|design|do)|hire)( (an?|some|someone|somebody|a good|good))?( (to (build|make|design|do)|for|who can))?\s+/i;
const SELLER_VOICE = /\b(we (build|design|make|offer|create)|hire me|our services|dm (me|us) for|i will|services available|agency|solutions?)\b/i;

export function cleanIntentPlan(topics: { topic: string; service: string }[], hints: string[] = []): IntentPlan[] {
  const out: IntentPlan[] = [];
  const seen = new Set<string>();
  const add = (raw: string, service: string, first = false) => {
    const topic = raw.replace(/["#()?!.]/g, '').replace(/\s+/g, ' ').trim().toLowerCase().replace(LEADING_ASK, '').replace(/^(an?|the|some|good|new)\s+/, '').trim();
    const key = normalizeText(topic);
    const words = topic.split(' ').length;
    if (!key || seen.has(key) || words > 4 || topic.length < 2 || topic.length > 40 || SELLER_VOICE.test(topic)) return;
    seen.add(key);
    const plan = { topic, service: truncate(service.trim() || 'Our services', 80) };
    if (first) out.unshift(plan);
    else out.push(plan);
  };
  for (const t of topics) add(t.topic, t.service);
  for (const hint of [...hints].reverse()) add(hint, 'Chosen by the team', true);
  return out.slice(0, 14);
}

/**
 * Signs that a post ADVERTISES something (a seller), not asks for it. Each match is one point.
 * "+971 58… ✅ Cisco Switches Available … Looking for product? Call us" scores several.
 */
const SELLER_SIGNS: RegExp[] = [
  /\b(now |all )?available\b(?! to (help|chat|talk))/i,
  /\bin stock\b|\bready stock\b|\bfor sale\b|\bbrand new\b|\bwholesale\b|\bbest (price|prices|rates?|deals?)\b/i,
  /\b(contact|call|whatsapp|whats app|dm|inbox|message|text|email) (us|me) (now|today|for|to)\b|\b(call|whatsapp|order|shop|book) now\b/i,
  /\bwe (offer|provide|supply|sell|deliver|build|design|develop|create|make|specialize|specialise|are (a |an |the )?(leading|trusted|certified|authori[sz]ed))\b/i,
  /\bour (services|products|team|clients|company|solutions|range|offers?)\b/i,
  /\b(get|request) (a |your )?(free )?(quote|demo|consultation)\b|\bfree (demo|consultation|trial|delivery|installation)\b/i,
  /\b(discount|limited time|special offer|\d+\s?% off|hurry)\b/i,
  /\b(authori[sz]ed|official) (dealer|distributor|reseller|partner)\b|\b(dealers?|distributors?|resellers?|suppliers?|traders?) (in|of) [A-Z]/,
  /\b(shop|office|showroom|warehouse|store) ?(no\.?|#)\s?\d|\bshowroom\b/i,
  /\b(looking for|need|want|searching for)\b[^.?!\n]{0,60}\?\s*(we|contact|call|dm|whatsapp|visit|get|order|check|click|reach)/i,
  /\bhire me\b|\bmy (services|portfolio|gig|work samples)\b/i,
  /\bi will (design|build|make|create|develop|do|set up)\b|\bi (offer|provide|specialize|specialise) in\b/i,
];

/** First-person asking: the poster wants something ("I need", "we are looking for", "can anyone recommend"). */
const BUYER_ASK =
  /\b(i|we)(?:'m|'re| am| are)? (?:really |urgently |currently )?(looking for|need|want|searching for|seeking|require)\b|\b(can|could) (anyone|someone|you guys) (recommend|suggest|help)\b|\bany (recommendations?|suggestions?)\b|\b(recommend|suggest) (me |us )?(a|an|any|some)\b|\bwho (can|could) (build|make|design|develop|help|set up)\b|\bdoes anyone know\b|\banyone (know|recommend|used)\b/i;

/** Count of seller signs in a post: tick-mark lists and a phone number up front count too. */
export function sellerScore(post: Pick<SocialPost, 'title' | 'snippet'>): number {
  const text = `${post.title}\n${post.snippet}`;
  let score = SELLER_SIGNS.filter((re) => re.test(text)).length;
  if ((text.match(/[✅✔☑🔥📞📲💯⭐]/gu) ?? []).length >= 2) score += 1;
  // A phone number opening the post is an advert's call to action.
  if (/^\s*(\+?\d[\d\s-]{7,}\d)/.test(post.snippet)) score += 1;
  return score;
}

/**
 * True when the post is an advert, not a request: two or more seller signs and no first-person ask,
 * or so many seller signs (3+) that an "are you looking for…?" line cannot save it.
 * Runs before the model, so sellers never cost a call and can never become leads.
 */
export function isSellerAd(post: Pick<SocialPost, 'title' | 'snippet'>): boolean {
  const score = sellerScore(post);
  if (score >= 3) return true;
  const text = `${post.title}\n${post.snippet}`.replace(/\bare you (looking for|searching for|in need of)\b/gi, '');
  return score >= 2 && !BUYER_ASK.test(text);
}

const JudgeSchema = z.object({
  posts: z.array(
    z.object({
      index: z.number(),
      voice: z.string(),
      ask: z.string(),
      service: z.string(),
      buyer: z.boolean(),
      fit: z.number(),
      poster: z.string(),
      business: z.string(),
      need: z.string(),
      country: z.string(),
      reason: z.string(),
    }),
  ),
});

const JUDGE_PROMPT = `You read public social media posts (search results) and find people who want to BUY the client's service described below. For EACH numbered post return:
- index: its number.
- voice: who is talking. "buyer" if the poster wants to get something; "seller" if the post offers, lists or advertises products or services (stock lists, "available", prices, "contact us", "Looking for X? Call us", a shop or company promoting itself, a phone number with a product list); "job" for job posts or job seekers; "other" for anything else. When in doubt, it is NOT "buyer".
- ask: the exact words from the post where the poster asks for the service ("Can anyone recommend a web developer in Dubai?"), copied word for word; "" if there are none. A seller's line like "Looking for Cisco switches? Contact us" is not an ask.
- service: the ONE service from the client's Services list below that this person needs, copied exactly as listed; "" if what they want is not one of those services (a different product or trade, or something the client does not sell). Never stretch a service to fit.
- buyer: true only if voice is "buyer", service is not "", and the poster is ASKING for this kind of service for themselves or their business (wants to hire, asks for a recommendation or a quote). false for freelancers, agencies or sellers advertising the service ("I will design your logo", "we build websites", "DM for orders"), job seekers, tutorials, news, memes, and posts that only mention the words.
- fit: 0 to 100, how likely the client can win this job. 80+: a clear, current request for one of the client's services. 60-79: a likely need. Below 40: not a buyer, or a service the client does not sell.
- poster: the poster's name or @handle, copied EXACTLY as printed, else "".
- business: the NAME of the poster's business if the post prints one (a proper name like "Sweet Crumbs"), copied EXACTLY, else "". Never a description ("small insurance business", "a dental clinic"), never a guess.
- need: what they want, in a few words ("a website for a new bakery", "a logo for a clothing brand").
- country: ISO-2 code only if the post itself shows where the poster is (a country, city or local word like "Dubai"), else "". Never guess from the search.
- reason: one short sentence a salesperson can act on (no flattery, no invented facts).
Judge only from what the result shows.`;

/** Score a batch of posts (at most ~10). Only buyers who fit, with names that are printed, are kept. */
export async function judgePosts(posts: SocialPost[], brand: BrandInfo): Promise<JudgedPost[]> {
  if (!posts.length) return [];
  const list = posts
    .map((p, i) => `${i + 1}. [${NETWORK_LABEL[p.network]}${p.place ? ` · ${p.place}` : ''}] ${p.title}\n   ${truncate(p.snippet.replace(/\s+/g, ' '), 400)}`)
    .join('\n');
  const parsed = await parseStructured(JudgeSchema, 'intent_judge', [
    { role: 'system', content: `${JUDGE_PROMPT}\n\n${brandBrief(brand)}\nServices: ${brand.services.map((s) => s.name).join('; ')}${instructionsBlock(brand, 'finder')}` },
    { role: 'user', content: list + instructionsReminder(brand, 'finder') },
  ]);
  return keepBuyers(parsed.posts, posts, brand);
}

/** The model's verdicts, checked: names must be printed in the result and must not be the brand itself. */
export function keepBuyers(verdicts: z.infer<typeof JudgeSchema>['posts'], posts: SocialPost[], brand: BrandInfo): JudgedPost[] {
  const out: JudgedPost[] = [];
  const brandName = normalizeText(brand.name);
  const used = new Set<number>();
  for (const v of verdicts) {
    const post = posts[v.index - 1];
    if (!post || used.has(v.index)) continue;
    used.add(v.index);
    const fit = Math.max(0, Math.min(100, Math.round(v.fit)));
    if (!v.buyer || fit < MIN_POST_FIT) continue;
    // The model's word is not enough: the poster must speak as a buyer, the asking words must be
    // printed in the post, and the post must not read as an advert.
    if (v.voice.trim().toLowerCase() !== 'buyer' || isSellerAd(post) || !askIsPrinted(v.ask, post)) continue;
    // Only people who need one of the brand's own services are leads.
    const service = matchService(v.service, brand);
    if (!service) continue;
    const printed = normalizeText(`${post.title} ${post.snippet} ${post.handle ?? ''}`);
    const printedName = (value: string) => {
      const clean = value.replace(/\s+/g, ' ').replace(/^@/, '').trim();
      const key = normalizeText(clean);
      return clean.length >= 2 && clean.length <= 100 && key && printed.includes(key) && key !== brandName ? clean : '';
    };
    const business = properName(printedName(v.business), `${post.title} ${post.snippet}`);
    const poster = printedName(v.poster) || post.author || '';
    if (normalizeText(v.business) === brandName || normalizeText(poster) === brandName) continue;
    // Only the location the post itself shows: the searched country is no proof.
    const country = anyCountryName(v.country) ? v.country.trim().toUpperCase() : undefined;
    out.push({
      ...post,
      fit,
      business,
      poster,
      country,
      need: truncate(v.need.trim() || 'Asked for the service', 120),
      service,
      reason: truncate(v.reason.trim() || 'Asked for the service in a public post', 280),
    });
  }
  return out.sort((a, b) => b.fit - a.fit);
}

/**
 * The brand's service the model named, as the brand names it; "" when it is not one of them.
 * A brand with no services listed yet accepts any named service.
 */
export function matchService(named: string, brand: Pick<BrandInfo, 'services'>): string {
  const key = normalizeText(named);
  if (!key) return '';
  const services = (brand.services ?? []).filter((s) => s.key !== 'services' || s.name !== 'Our services');
  if (!services.length) return named.trim();
  const exact = services.find((s) => normalizeText(s.name) === key || normalizeText(s.key.replace(/_/g, ' ')) === key);
  if (exact) return exact.name;
  // A close copy: one name holds the other ("CRM" vs "CRM software").
  const close = services.find((s) => {
    const name = normalizeText(s.name);
    return name.length >= 3 && key.length >= 3 && (name.includes(key) || key.includes(name));
  });
  return close?.name ?? '';
}

/**
 * The model's quoted ask is really in the post (snippets cut words with "...", so a long enough
 * piece of it is enough) and is not a seller's line ("Looking for routers? Call us").
 */
export function askIsPrinted(ask: string, post: Pick<SocialPost, 'title' | 'snippet'>): boolean {
  const printed = normalizeText(`${post.title} ${post.snippet}`);
  const pieces = ask
    .split(/\.{2,}|…/)
    .map((piece) => normalizeText(piece))
    .filter((piece) => piece.split(' ').length >= 3);
  if (!pieces.length || !pieces.some((piece) => printed.includes(piece))) return false;
  return sellerScore({ title: '', snippet: ask }) === 0;
}

/** A description, not a name:"small insurance business", "Outbound sales agency", "501 c 3 non-profit organization". */
const DESCRIPTION = /^(an?\s+|my\s+|our\s+|the\s+)?(small|local|new|tiny|online|family|outbound|inbound|growing|startup|non-?profit|\d+)\b/i;

/**
 * The business name when it is a real name: printed with the same capitals (a name, not words of
 * the sentence) and not a description of a kind of business.
 */
export function properName(name: string, text: string): string {
  if (!name || DESCRIPTION.test(name) || !/[A-Z]/.test(name)) return '';
  return text.replace(/\s+/g, ' ').includes(name) ? name : '';
}

/** Who the lead is called: the business, else the poster, else the account or place it was posted in. */
export function postLeadName(p: JudgedPost): string {
  if (p.business) return p.business;
  if (p.poster) return p.poster;
  if (p.handle) return `@${p.handle}`;
  // No name: what they asked for tells one post from another.
  return truncate(`${NETWORK_LABEL[p.network]} post${p.place ? ` in ${p.place}` : ''}: ${p.need}`, 90);
}

/** True when the lead can be reached: the post prints a contact, or a named business can be looked up. */
export function reachablePost(p: JudgedPost): boolean {
  return Boolean(p.emails.length || p.phones.length || p.website || p.business);
}

/** The post as a candidate for the researchers. Only a named business gets its website looked up. */
export function candidateFromPost(p: JudgedPost): WebCandidate {
  const name = postLeadName(p);
  const quote = truncate(`${p.title} ${p.snippet}`.replace(/\s+/g, ' ').trim(), 160);
  return {
    company: name,
    ...(p.business && p.poster && p.poster !== p.business ? { person: p.poster } : {}),
    website: p.website,
    country: p.country,
    signal: `Asked on ${NETWORK_LABEL[p.network]} for ${p.need}${p.service ? ` (${p.service})` : ''}`,
    email: p.emails[0],
    phone: p.phones[0],
    sourceUrl: p.url,
    sourceTitle: `${p.poster || name} on ${NETWORK_LABEL[p.network]}: “${quote}”`,
    noSiteSearch: !p.business && !p.website,
    keepWithoutContact: true,
  };
}

/** Mark a prospect built from a post as found on that network, with the post as its first source. */
export function attachPost(prospect: Prospect, p: JudgedPost): void {
  prospect.discoveredVia = p.network;
  prospect.post = { url: p.url, network: p.network, ...(p.poster ? { poster: p.poster } : {}), ...(p.business ? { business: p.business } : {}) };
  const first = prospect.sources[0];
  if (first && first.url === p.url) first.type = sourceType(p.network);
}
