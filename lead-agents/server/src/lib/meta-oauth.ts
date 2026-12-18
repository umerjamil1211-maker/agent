import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { MetaAdsSettings } from '@prisma/client';
import { config } from '../config.js';
import { prisma } from './db.js';
import { adAccountPath, checkConnection, getMetaSettings, graph, MetaError } from './meta.js';
import { encryptSecret } from './secret.js';

/**
 * "Continue with Facebook": Meta's official sign-in (Facebook Login, OAuth 2.0) for one brand.
 *
 * One sign-in connects the Facebook Page, the Instagram professional account linked to that Page,
 * and (when the user has one) the ad account. The short-lived token Meta returns is traded for a
 * long-lived one (about 60 days), which is stored encrypted exactly like a pasted token: every other
 * part of the app (posts, inbox, ads) works the same either way.
 *
 * Nothing here publishes or spends: it only reads who signed in and what they manage.
 */

const DIALOG = 'https://www.facebook.com';
const GRAPH = 'https://graph.facebook.com';
const TIMEOUT_MS = 30_000;

/** Posts and the inbox on Facebook and Instagram, and ads. META_SCOPES replaces the list. */
export const DEFAULT_META_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_engagement',
  'pages_messaging',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_comments',
  'instagram_manage_messages',
  'business_management',
  'ads_management',
  'ads_read',
];

export function metaScopes(): string[] {
  return config.META_SCOPES ? config.META_SCOPES.split(/[\s,]+/).filter(Boolean) : DEFAULT_META_SCOPES;
}

export function metaAppConfigured(): boolean {
  return Boolean(config.META_APP_ID && config.META_APP_SECRET);
}

// ---------------------------------------------------------------- OAuth state

function stateKey(): Buffer {
  return createHmac('sha256', 'meta-oauth-state').update(config.META_APP_SECRET ?? '').digest();
}

const STATE_TTL_MS = 15 * 60_000;

/** A signed, short-lived state naming the brand: the callback trusts nothing else. */
export function signMetaState(brandId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ b: brandId, t: now, n: randomBytes(8).toString('hex') })).toString('base64url');
  const sig = createHmac('sha256', stateKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** The brand id in a state this server signed in the last 15 minutes, else null. */
export function verifyMetaState(state: string, now = Date.now()): string | null {
  const [payload, sig] = state.split('.');
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', stateKey()).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { b?: unknown; t?: unknown };
    if (typeof data.b !== 'string' || typeof data.t !== 'number') return null;
    if (now - data.t > STATE_TTL_MS || data.t > now + 60_000) return null;
    return data.b;
  } catch {
    return null;
  }
}

/** Facebook's sign-in page for this brand. */
export function metaAuthorizeUrl(brandId: string): string {
  if (!metaAppConfigured()) throw new MetaError('Facebook sign-in is not set up on this server: put META_APP_ID and META_APP_SECRET in server/.env and restart the API');
  const url = new URL(`${DIALOG}/${config.META_API_VERSION}/dialog/oauth`);
  url.searchParams.set('client_id', config.META_APP_ID!);
  url.searchParams.set('redirect_uri', config.META_REDIRECT_URL);
  url.searchParams.set('state', signMetaState(brandId));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', metaScopes().join(','));
  // Shows the Page / Instagram / ad account picker again when the user reconnects.
  url.searchParams.set('auth_type', 'rerequest');
  return url.toString();
}

// ---------------------------------------------------------------- token exchange

interface TokenReply {
  access_token: string;
  expires_in?: number;
}

async function tokenCall(params: Record<string, string>): Promise<TokenReply> {
  const url = new URL(`${GRAPH}/${config.META_API_VERSION}/oauth/access_token`);
  for (const [k, v] of Object.entries({ ...params, client_id: config.META_APP_ID ?? '', client_secret: config.META_APP_SECRET ?? '' })) url.searchParams.set(k, v);
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new MetaError(`Could not reach Facebook: ${error instanceof Error ? error.message : String(error)}`);
  }
  const data = (await response.json().catch(() => ({}))) as Partial<TokenReply> & { error?: { message?: string } };
  if (!response.ok || !data.access_token) throw new MetaError(`Facebook: ${data.error?.message ?? `HTTP ${response.status}`}`);
  return data as TokenReply;
}

export interface MetaPage {
  id: string;
  name: string;
  instagramUserId: string | null;
  instagramUsername: string | null;
}

export interface MetaAdAccount {
  /** Digits only, without act_. */
  id: string;
  name: string;
  currency: string;
  active: boolean;
}

export function pagesOf(s: Pick<MetaAdsSettings, 'pages'>): MetaPage[] {
  return Array.isArray(s.pages) ? (s.pages as unknown as MetaPage[]) : [];
}

export function adAccountsOf(s: Pick<MetaAdsSettings, 'adAccounts'>): MetaAdAccount[] {
  return Array.isArray(s.adAccounts) ? (s.adAccounts as unknown as MetaAdAccount[]) : [];
}

/** The Page to use: the one chosen before if the user still manages it, else the first with Instagram, else the first. */
export function choosePage(pages: MetaPage[], current: string | null): MetaPage | null {
  return pages.find((p) => p.id === current) ?? pages.find((p) => p.instagramUserId) ?? pages[0] ?? null;
}

/** The ad account to use: the one chosen before if still usable, else the first active one. Ads are optional. */
export function chooseAdAccount(accounts: MetaAdAccount[], current: string | null): MetaAdAccount | null {
  const digits = current?.replace(/^act_/i, '') ?? null;
  return accounts.find((a) => a.id === digits && a.active) ?? accounts.find((a) => a.active) ?? null;
}

/** The callback: trade the code for a long-lived token, read the Pages, Instagram accounts and ad accounts. */
export async function completeMetaConnection(brandId: string, code: string): Promise<MetaAdsSettings> {
  const short = await tokenCall({ code, redirect_uri: config.META_REDIRECT_URL });
  const long = await tokenCall({ grant_type: 'fb_exchange_token', fb_exchange_token: short.access_token }).catch(() => short);
  const conn = { token: long.access_token, version: config.META_API_VERSION };

  const me = await graph<{ id: string; name?: string }>(conn, 'GET', 'me', { fields: 'id,name' });
  const pageRows = await graph<{ data?: { id: string; name?: string; instagram_business_account?: { id: string; username?: string } }[] }>(conn, 'GET', 'me/accounts', {
    fields: 'id,name,instagram_business_account{id,username}',
    limit: 100,
  });
  const pages: MetaPage[] = (pageRows.data ?? []).map((p) => ({
    id: p.id,
    name: p.name ?? p.id,
    instagramUserId: p.instagram_business_account?.id ?? null,
    instagramUsername: p.instagram_business_account?.username ?? null,
  }));
  if (!pages.length) {
    throw new MetaError('This Facebook account manages no Page, or no Page was ticked while signing in: create a Page (or ask to be its admin), then press Continue with Facebook again and tick it');
  }
  // Ads are optional: a refusal here only means no ad account.
  const adRows = await graph<{ data?: { account_id: string; name?: string; currency?: string; account_status?: number }[] }>(conn, 'GET', 'me/adaccounts', {
    fields: 'account_id,name,currency,account_status',
    limit: 100,
  }).catch(() => ({ data: [] }));
  const adAccounts: MetaAdAccount[] = (adRows.data ?? []).map((a) => ({
    id: a.account_id,
    name: a.name ?? adAccountPath(a.account_id),
    currency: a.currency ?? 'USD',
    active: a.account_status === 1,
  }));

  const before = await getMetaSettings(brandId);
  const page = choosePage(pages, before.pageId);
  const account = chooseAdAccount(adAccounts, before.adAccountId);
  const now = Date.now();
  const saved = await prisma.metaAdsSettings.update({
    where: { id: brandId },
    data: {
      accessTokenEnc: encryptSecret(long.access_token),
      tokenExpiresAt: long.expires_in ? new Date(now + long.expires_in * 1000) : null,
      apiVersion: config.META_API_VERSION,
      connectedVia: 'oauth',
      connectedName: me.name ?? null,
      connectedAt: new Date(now),
      pages: pages as unknown as object[],
      adAccounts: adAccounts as unknown as object[],
      pageId: page?.id ?? null,
      adAccountId: account?.id ?? null,
      lastError: null,
      lastTestedAt: null,
    },
  });
  return testAndSave(saved);
}

/** Reads the Page, Instagram and ad account with the saved token and stores what it found. */
export async function testAndSave(s: MetaAdsSettings): Promise<MetaAdsSettings> {
  try {
    const info = await checkConnection(s);
    return await prisma.metaAdsSettings.update({
      where: { id: s.id },
      data: {
        accountName: info.accountName,
        currency: info.currency,
        pageName: info.pageName,
        instagramUserId: info.instagramUserId,
        instagramUsername: info.instagramUsername,
        lastTestedAt: new Date(),
        lastError: info.accountActive ? null : 'The ad account is not active (disabled, unsettled or closed): check it in Meta Ads Manager',
      },
    });
  } catch (error) {
    return prisma.metaAdsSettings.update({ where: { id: s.id }, data: { lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500), lastTestedAt: new Date() } });
  }
}
