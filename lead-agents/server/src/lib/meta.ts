import type { MarketingAd, MarketingCampaign, MarketingPost, MetaAdsSettings } from '@prisma/client';
import { prisma } from './db.js';
import { decryptSecret } from './secret.js';
import { errorMessage } from './util.js';

/**
 * Meta Marketing API (graph.facebook.com) for one brand's ad account, Facebook Page and Instagram.
 *
 * Money safety: every campaign, ad set and ad is created PAUSED. It starts spending only when the
 * operator presses "Go live" (setCampaignStatus ACTIVE). The campaign carries its own daily budget
 * and an end date, so a forgotten campaign stops by itself.
 */

const GRAPH = 'https://graph.facebook.com';
const TIMEOUT_MS = 30_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export class MetaError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

export interface MetaConnection {
  token: string;
  version: string;
  adAccount: string; // act_123
  pageId: string;
  instagramUserId: string | null;
  currency: string;
  pageName: string | null;
}

/** "123" or "act_123" → "act_123". */
export function adAccountPath(id: string): string {
  const digits = id.trim().replace(/^act_/i, '');
  return `act_${digits}`;
}

/** A brand's Meta settings (id = brand id), created empty on first use. */
export async function getMetaSettings(brandId: string): Promise<MetaAdsSettings> {
  return prisma.metaAdsSettings.upsert({ where: { id: brandId }, create: { id: brandId }, update: {} });
}

export function metaConfigured(s: Pick<MetaAdsSettings, 'adAccountId' | 'pageId' | 'accessTokenEnc'>): boolean {
  return Boolean(s.adAccountId && s.pageId && s.accessTokenEnc);
}

export function connectionOf(s: MetaAdsSettings): MetaConnection {
  if (!metaConfigured(s)) throw new MetaError('Connect Meta first: fill in the ad account ID, Page ID and access token under Marketing → Meta connection');
  return {
    token: decryptSecret(s.accessTokenEnc!),
    version: s.apiVersion,
    adAccount: adAccountPath(s.adAccountId!),
    pageId: s.pageId!,
    instagramUserId: s.instagramUserId,
    currency: s.currency ?? 'USD',
    pageName: s.pageName,
  };
}

type Params = Record<string, string | number | boolean | object | undefined | null>;

/** Graph API values go as form fields; objects and arrays as JSON, as Meta expects. */
export function formBody(params: Params): URLSearchParams {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return body;
}

/** One Graph API call. Meta's own error message (often with a user-facing hint) is passed on. */
export async function graph<T>(conn: Pick<MetaConnection, 'token' | 'version'>, method: 'GET' | 'POST' | 'DELETE', path: string, params: Params = {}): Promise<T> {
  const url = new URL(`${GRAPH}/${conn.version}/${path.replace(/^\//, '')}`);
  let body: URLSearchParams | undefined;
  if (method !== 'POST') {
    for (const [k, v] of formBody(params)) url.searchParams.set(k, v);
  } else {
    body = formBody(params);
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${conn.token}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new MetaError(`Could not reach Meta: ${errorMessage(error)}`);
  }
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string; error_user_title?: string; error_user_msg?: string; code?: number } };
  if (!response.ok || data.error) {
    const e = data.error ?? {};
    const detail = e.error_user_msg ? `${e.error_user_title ? `${e.error_user_title}: ` : ''}${e.error_user_msg}` : e.message;
    // 190 = the token expired or was revoked (a Facebook sign-in lasts about 60 days).
    const hint = e.code === 190 ? ' (the Facebook connection expired or was revoked: press Continue with Facebook again under Marketing → Connections)' : '';
    throw new MetaError(`Meta: ${detail ?? `HTTP ${response.status}`}${hint}`, e.code);
  }
  return data as T;
}

// ---------------------------------------------------------------- connection

export interface ConnectionCheck {
  accountName: string;
  currency: string;
  accountActive: boolean;
  pageName: string;
  instagramUserId: string | null;
  instagramUsername: string | null;
}

/** Reads the ad account and Page with the saved token: proves the connection works. */
export async function checkConnection(s: MetaAdsSettings): Promise<ConnectionCheck> {
  if (!s.pageId || !s.accessTokenEnc) throw new MetaError('Fill in the Facebook Page ID and the access token first');
  const conn = { token: decryptSecret(s.accessTokenEnc), version: s.apiVersion, pageId: s.pageId };
  // Without an ad account the connection still serves posts and the inbox; ads need one.
  const account = s.adAccountId
    ? await graph<{ name?: string; currency?: string; account_status?: number }>(conn, 'GET', adAccountPath(s.adAccountId), { fields: 'name,currency,account_status' })
    : null;
  const page = await graph<{ name?: string; instagram_business_account?: { id: string; username?: string } }>(conn, 'GET', conn.pageId, {
    fields: 'name,instagram_business_account{id,username}',
  });
  return {
    accountName: account ? (account.name ?? adAccountPath(s.adAccountId!)) : 'No ad account (posts and inbox only)',
    currency: account?.currency ?? 'USD',
    accountActive: account ? account.account_status === 1 : true,
    pageName: page.name ?? conn.pageId,
    instagramUserId: page.instagram_business_account?.id ?? null,
    instagramUsername: page.instagram_business_account?.username ?? null,
  };
}

// ---------------------------------------------------------------- campaigns

/** Currencies Meta counts in whole units; every other currency is in cents (minor units). */
const WHOLE_UNIT_CURRENCIES = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);

/** A budget in major units (e.g. 20 USD) as Meta's integer amount (2000). */
export function budgetAmount(major: number, currency: string): number {
  return WHOLE_UNIT_CURRENCIES.has(currency.toUpperCase()) ? Math.round(major) : Math.round(major * 100);
}

export const GOALS = {
  leads: { label: 'Get enquiries', objective: 'OUTCOME_TRAFFIC', optimization: 'LINK_CLICKS', hint: 'Sends people to your contact or landing page' },
  traffic: { label: 'Website visits', objective: 'OUTCOME_TRAFFIC', optimization: 'LINK_CLICKS', hint: 'As many clicks to the website as the budget buys' },
  awareness: { label: 'Brand awareness', objective: 'OUTCOME_AWARENESS', optimization: 'REACH', hint: 'Shows the ads to as many people as possible' },
  engagement: { label: 'Engagement', objective: 'OUTCOME_ENGAGEMENT', optimization: 'POST_ENGAGEMENT', hint: 'Likes, comments and shares' },
} as const;
export type Goal = keyof typeof GOALS;

export const CTA_TYPES = ['LEARN_MORE', 'SIGN_UP', 'CONTACT_US', 'GET_QUOTE', 'BOOK_NOW', 'SHOP_NOW', 'APPLY_NOW', 'SUBSCRIBE', 'DOWNLOAD'] as const;

/** EU countries: Meta's Digital Services Act fields (beneficiary, payer) are required to target them. */
const EU = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);

export interface InterestRef {
  name: string;
  id?: string;
}

/** Meta's interest IDs for the AI's interest words; words Meta does not know are skipped. */
export async function resolveInterests(conn: MetaConnection, interests: InterestRef[]): Promise<InterestRef[]> {
  const out: InterestRef[] = [];
  for (const interest of interests.slice(0, 10)) {
    if (interest.id) {
      out.push(interest);
      continue;
    }
    const found = await graph<{ data?: { id: string; name: string }[] }>(conn, 'GET', 'search', { type: 'adinterest', q: interest.name, limit: 1 }).catch(() => ({ data: [] }));
    const hit = found.data?.[0];
    if (hit) out.push({ id: hit.id, name: hit.name });
  }
  return out;
}

export function targetingFor(c: Pick<MarketingCampaign, 'countries' | 'ageMin' | 'ageMax'>, interests: InterestRef[], instagram: boolean) {
  return {
    geo_locations: { countries: c.countries.length ? c.countries : ['US'] },
    age_min: Math.max(18, c.ageMin),
    age_max: Math.min(65, c.ageMax),
    publisher_platforms: instagram ? ['facebook', 'instagram'] : ['facebook'],
    facebook_positions: ['feed'],
    ...(instagram ? { instagram_positions: ['stream'] } : {}),
    ...(interests.some((i) => i.id) ? { flexible_spec: [{ interests: interests.filter((i) => i.id).map((i) => ({ id: i.id, name: i.name })) }] } : {}),
    // Keep the audience the operator approved, not Meta's automatic expansion.
    targeting_automation: { advantage_audience: 0 },
  };
}

/** Upload an image (read from its URL) to the ad account; returns Meta's image hash. */
export async function uploadImage(conn: MetaConnection, imageUrl: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(imageUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new MetaError(`Could not download the ad image ${imageUrl}: ${errorMessage(error)}`);
  }
  const type = response.headers.get('content-type') ?? '';
  if (!response.ok || !/^image\/(png|jpe?g|webp|gif)/i.test(type)) throw new MetaError(`The ad image ${imageUrl} is not a PNG, JPG, WEBP or GIF image`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) throw new MetaError('The ad image is larger than 8 MB');
  const data = await graph<{ images?: Record<string, { hash: string }> }>(conn, 'POST', `${conn.adAccount}/adimages`, { bytes: bytes.toString('base64') });
  const hash = Object.values(data.images ?? {})[0]?.hash;
  if (!hash) throw new MetaError('Meta did not return an image hash');
  return hash;
}

export interface LaunchResult {
  campaignId: string;
  adSetId: string;
  ads: { id: string; creativeId?: string; adId?: string; error?: string }[];
}

/**
 * Create the approved campaign on Meta, everything PAUSED: campaign (with the daily budget and an end
 * date) → ad set (audience) → one creative + ad per approved variant. Ads that fail are reported
 * one by one; the campaign stands if at least one ad was created.
 */
export async function createPausedCampaign(conn: MetaConnection, campaign: MarketingCampaign, ads: MarketingAd[]): Promise<LaunchResult> {
  const goal = GOALS[(campaign.goal as Goal) in GOALS ? (campaign.goal as Goal) : 'traffic'];
  const created = await graph<{ id: string }>(conn, 'POST', `${conn.adAccount}/campaigns`, {
    name: campaign.name,
    objective: goal.objective,
    status: 'PAUSED',
    special_ad_categories: [],
    daily_budget: budgetAmount(campaign.dailyBudget, conn.currency),
    bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
  });

  const interests = await resolveInterests(conn, (campaign.interests as unknown as InterestRef[]) ?? []);
  const start = new Date(Date.now() + 10 * 60 * 1000);
  const end = new Date(start.getTime() + Math.max(1, campaign.days) * 24 * 60 * 60 * 1000);
  const eu = campaign.countries.some((c) => EU.has(c));
  const adSet = await graph<{ id: string }>(conn, 'POST', `${conn.adAccount}/adsets`, {
    name: `${campaign.name} · audience`,
    campaign_id: created.id,
    billing_event: 'IMPRESSIONS',
    optimization_goal: goal.optimization,
    destination_type: goal.objective === 'OUTCOME_TRAFFIC' ? 'WEBSITE' : undefined,
    targeting: targetingFor(campaign, interests, Boolean(conn.instagramUserId)),
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    status: 'PAUSED',
    ...(eu && conn.pageName ? { dsa_beneficiary: conn.pageName, dsa_payor: conn.pageName } : {}),
  });

  const results: LaunchResult['ads'] = [];
  for (const ad of ads) {
    try {
      if (!ad.imageUrl) throw new MetaError('No image: add an image URL to this ad');
      const imageHash = await uploadImage(conn, ad.imageUrl);
      const creative = await graph<{ id: string }>(conn, 'POST', `${conn.adAccount}/adcreatives`, {
        name: `${campaign.name} · ${ad.headline}`.slice(0, 100),
        object_story_spec: {
          page_id: conn.pageId,
          ...(conn.instagramUserId ? { [igField(conn.version)]: conn.instagramUserId } : {}),
          link_data: {
            link: campaign.landingUrl,
            message: ad.primaryText,
            name: ad.headline,
            ...(ad.description ? { description: ad.description } : {}),
            image_hash: imageHash,
            call_to_action: { type: ad.cta, value: { link: campaign.landingUrl } },
          },
        },
      });
      const metaAd = await graph<{ id: string }>(conn, 'POST', `${conn.adAccount}/ads`, {
        name: ad.headline.slice(0, 100),
        adset_id: adSet.id,
        creative: { creative_id: creative.id },
        status: 'PAUSED',
      });
      results.push({ id: ad.id, creativeId: creative.id, adId: metaAd.id });
    } catch (error) {
      results.push({ id: ad.id, error: errorMessage(error) });
    }
  }
  return { campaignId: created.id, adSetId: adSet.id, ads: results };
}

/** The Instagram identity field of a creative: renamed in Graph API v22. */
export function igField(version: string): 'instagram_actor_id' | 'instagram_user_id' {
  const major = Number(version.match(/^v(\d+)/)?.[1] ?? 21);
  return major >= 22 ? 'instagram_user_id' : 'instagram_actor_id';
}

/** Switch a created campaign (and its ad set and ads) on or off. */
export async function setCampaignStatus(conn: MetaConnection, campaign: MarketingCampaign, ads: MarketingAd[], status: 'ACTIVE' | 'PAUSED'): Promise<void> {
  if (!campaign.metaCampaignId) throw new MetaError('This campaign is not on Meta yet');
  if (status === 'ACTIVE') {
    // Children first, so nothing is left paused under a live campaign.
    for (const ad of ads) if (ad.metaAdId) await graph(conn, 'POST', ad.metaAdId, { status });
    if (campaign.metaAdSetId) await graph(conn, 'POST', campaign.metaAdSetId, { status });
  }
  await graph(conn, 'POST', campaign.metaCampaignId, { status });
}

export interface Insights {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  ctr: number;
  cpc: number;
  leads: number;
}

/** Results of a campaign so far. */
export async function campaignInsights(conn: MetaConnection, metaCampaignId: string): Promise<Insights> {
  const data = await graph<{ data?: Record<string, unknown>[] }>(conn, 'GET', `${metaCampaignId}/insights`, {
    fields: 'spend,impressions,reach,clicks,ctr,cpc,actions',
    date_preset: 'maximum',
  });
  return parseInsights(data.data?.[0]);
}

export function parseInsights(row: Record<string, unknown> | undefined): Insights {
  const n = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? Number(v) || 0 : 0);
  const actions = Array.isArray(row?.actions) ? (row.actions as { action_type?: string; value?: string }[]) : [];
  const leads = actions.filter((a) => /lead|contact|submit_application|complete_registration/i.test(a.action_type ?? '')).reduce((sum, a) => sum + n(a.value), 0);
  return { spend: n(row?.spend), impressions: n(row?.impressions), reach: n(row?.reach), clicks: n(row?.clicks), ctr: n(row?.ctr), cpc: n(row?.cpc), leads };
}

// ---------------------------------------------------------------- organic posts

/** The Page's own token (posting as the Page needs it; the saved token can read it). */
async function pageToken(conn: PostConnection): Promise<string> {
  const page = await graph<{ access_token?: string }>(conn, 'GET', conn.pageId, { fields: 'access_token' });
  if (!page.access_token) throw new MetaError('The token cannot post as this Page: it needs the pages_manage_posts permission');
  return page.access_token;
}

/** What publishing a post needs: the Page and its Instagram, no ad account. */
export type PostConnection = Pick<MetaConnection, 'token' | 'version' | 'pageId' | 'instagramUserId'>;

/** Publish an approved post on the Facebook Page or Instagram. Returns the post's ID on Meta. */
export async function publishPost(conn: PostConnection, post: MarketingPost): Promise<string> {
  const text = post.link && post.platform === 'instagram' ? `${post.text}\n\n${post.link}` : post.text;
  if (post.platform === 'instagram') {
    if (!conn.instagramUserId) throw new MetaError('No Instagram business account is linked to the Page: link one in Meta Business Suite, then test the connection again');
    if (!post.imageUrl) throw new MetaError('Instagram posts need an image: add an image URL');
    const container = await graph<{ id: string }>(conn, 'POST', `${conn.instagramUserId}/media`, { image_url: post.imageUrl, caption: text });
    const published = await graph<{ id: string }>(conn, 'POST', `${conn.instagramUserId}/media_publish`, { creation_id: container.id });
    return published.id;
  }
  const asPage = { ...conn, token: await pageToken(conn) };
  if (post.imageUrl) {
    const photo = await graph<{ post_id?: string; id: string }>(asPage, 'POST', `${conn.pageId}/photos`, { url: post.imageUrl, caption: post.link ? `${post.text}\n\n${post.link}` : post.text });
    return photo.post_id ?? photo.id;
  }
  const feed = await graph<{ id: string }>(asPage, 'POST', `${conn.pageId}/feed`, { message: post.text, ...(post.link ? { link: post.link } : {}) });
  return feed.id;
}

/**
 * Delete a published post from the Facebook Page. Instagram's API has no way for an app to delete a
 * post, so an Instagram post is refused here with where to do it instead.
 */
export async function deletePublishedPost(conn: PostConnection, post: Pick<MarketingPost, 'platform' | 'externalId'>): Promise<void> {
  if (post.platform === 'instagram') throw new MetaError('Instagram does not let apps delete a post: delete it in the Instagram app (… → Delete), then remove it here');
  if (!post.externalId) throw new MetaError('This post has no Facebook id to delete');
  const asPage = { ...conn, token: await pageToken(conn) };
  await graph<{ success?: boolean }>(asPage, 'DELETE', post.externalId);
}
