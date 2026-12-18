import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { LinkedInSettings, MarketingPost } from '@prisma/client';
import { config } from '../config.js';
import { prisma } from './db.js';
import { decryptSecret, encryptSecret } from './secret.js';

/**
 * LinkedIn's official API for one brand's connected account (OAuth 2.0, 3-legged).
 *
 * What LinkedIn lets an app do, and so what the agent does:
 * - post as the member who connected (w_member_social, open to every app);
 * - post as a company page and read / answer the comments on its posts (r/w_organization_social,
 *   rw_organization_admin), once LinkedIn approved the app for the Community Management API
 *   (LINKEDIN_PAGES=true).
 * LinkedIn gives no API for direct messages, connection requests, or comments on other people's
 * posts to ordinary apps, and its terms forbid doing them with a bot: the agent never does.
 *
 * Nothing here publishes by itself: posts and replies go out only after the operator approves them.
 */

const AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const API = 'https://api.linkedin.com';
const TIMEOUT_MS = 30_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export class LinkedInError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export const MEMBER_SCOPES = ['openid', 'profile', 'w_member_social'];
export const PAGE_SCOPES = ['r_organization_social', 'w_organization_social', 'rw_organization_admin'];

export function linkedinConfigured(): boolean {
  return Boolean(config.LINKEDIN_CLIENT_ID && config.LINKEDIN_CLIENT_SECRET);
}

export function wantedScopes(): string[] {
  return config.LINKEDIN_PAGES ? [...MEMBER_SCOPES, ...PAGE_SCOPES] : MEMBER_SCOPES;
}

// ---------------------------------------------------------------- OAuth state

/** The key the OAuth state is signed with: derived from the app secret, never sent anywhere. */
function stateKey(): Buffer {
  return createHmac('sha256', 'linkedin-oauth-state').update(config.LINKEDIN_CLIENT_SECRET ?? '').digest();
}

const STATE_TTL_MS = 15 * 60_000;

/** A signed, short-lived state naming the brand: the callback trusts nothing else. */
export function signState(brandId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ b: brandId, t: now, n: randomBytes(8).toString('hex') })).toString('base64url');
  const sig = createHmac('sha256', stateKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** The brand id in a state this server signed in the last 15 minutes, else null. */
export function verifyState(state: string, now = Date.now()): string | null {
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

export function authorizeUrl(brandId: string): string {
  if (!linkedinConfigured()) throw new LinkedInError('LinkedIn is not set up on this server: put LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET in server/.env and restart the API');
  const url = new URL(AUTH_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.LINKEDIN_CLIENT_ID!);
  url.searchParams.set('redirect_uri', config.LINKEDIN_REDIRECT_URL);
  url.searchParams.set('state', signState(brandId));
  url.searchParams.set('scope', wantedScopes().join(' '));
  return url.toString();
}

interface TokenReply {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenReply> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, client_id: config.LINKEDIN_CLIENT_ID ?? '', client_secret: config.LINKEDIN_CLIENT_SECRET ?? '' }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await response.json().catch(() => ({}))) as Partial<TokenReply> & { error?: string; error_description?: string };
  if (!response.ok || !data.access_token) throw new LinkedInError(`LinkedIn: ${data.error_description ?? data.error ?? `HTTP ${response.status}`}`, response.status);
  return data as TokenReply;
}

function tokenFields(t: TokenReply, now = Date.now()) {
  return {
    accessTokenEnc: encryptSecret(t.access_token),
    expiresAt: new Date(now + t.expires_in * 1000),
    ...(t.refresh_token
      ? { refreshTokenEnc: encryptSecret(t.refresh_token), refreshExpiresAt: t.refresh_token_expires_in ? new Date(now + t.refresh_token_expires_in * 1000) : null }
      : {}),
    ...(t.scope ? { scopes: t.scope.split(/[\s,]+/).filter(Boolean) } : {}),
  };
}

export async function getLinkedInSettings(brandId: string): Promise<LinkedInSettings> {
  return prisma.linkedInSettings.upsert({ where: { id: brandId }, create: { id: brandId }, update: {} });
}

/** The OAuth callback: trade the code for a token, read who connected and which pages they run. */
export async function completeConnection(brandId: string, code: string): Promise<LinkedInSettings> {
  const token = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: config.LINKEDIN_REDIRECT_URL });
  const access = token.access_token;
  const me = await apiCall<{ sub: string; name?: string }>(access, 'GET', '/v2/userinfo', undefined, false);
  const scopes = token.scope ? token.scope.split(/[\s,]+/) : wantedScopes();
  const organizations = scopes.includes('rw_organization_admin') ? await adminOrganizations(access).catch(() => []) : [];
  await getLinkedInSettings(brandId);
  return prisma.linkedInSettings.update({
    where: { id: brandId },
    data: {
      ...tokenFields(token),
      memberUrn: `urn:li:person:${me.sub}`,
      memberName: me.name ?? null,
      organizations,
      organizationUrn: organizations[0]?.urn ?? null,
      organizationName: organizations[0]?.name ?? null,
      connectedAt: new Date(),
      lastError: null,
    },
  });
}

/** A valid access token, refreshed when it is about to expire (and LinkedIn gave a refresh token). */
export async function accessToken(s: LinkedInSettings): Promise<string> {
  if (!s.accessTokenEnc) throw new LinkedInError('LinkedIn is not connected: press Connect LinkedIn under Marketing → Connections');
  const soon = Date.now() + 5 * 60_000;
  if (s.expiresAt && s.expiresAt.getTime() > soon) return decryptSecret(s.accessTokenEnc);
  if (s.refreshTokenEnc && (!s.refreshExpiresAt || s.refreshExpiresAt.getTime() > soon)) {
    const token = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decryptSecret(s.refreshTokenEnc) });
    await prisma.linkedInSettings.update({ where: { id: s.id }, data: { ...tokenFields(token), lastError: null } });
    return token.access_token;
  }
  throw new LinkedInError('The LinkedIn connection has expired (LinkedIn tokens last 60 days): press Connect LinkedIn again');
}

// ---------------------------------------------------------------- API calls

export async function apiCall<T>(token: string, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, rest = true): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(rest ? { 'LinkedIn-Version': config.LINKEDIN_API_VERSION, 'X-Restli-Protocol-Version': '2.0.0' } : {}),
      ...(method === 'DELETE' ? { 'X-RestLi-Method': 'DELETE' } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!response.ok) {
    const message = (data as { message?: string }).message;
    throw new LinkedInError(`LinkedIn: ${linkedinHint(response.status, message)}`, response.status);
  }
  // Created entities come back in a header, not the body.
  const id = response.headers.get('x-restli-id') ?? response.headers.get('x-linkedin-id');
  return (id && typeof data === 'object' && data ? { ...data, id: (data as { id?: string }).id ?? id } : data) as T;
}

/** LinkedIn's message, with what to do about the common refusals. */
export function linkedinHint(status: number, message: string | undefined): string {
  const base = message ?? `HTTP ${status}`;
  if (status === 401) return `${base} (the connection expired or was revoked: press Connect LinkedIn again)`;
  if (status === 403) return `${base} (the app lacks this permission: company pages need LinkedIn's Community Management API approval)`;
  if (status === 426 || /version/i.test(base)) return `${base} (set LINKEDIN_API_VERSION in server/.env to a current YYYYMM version)`;
  return base;
}

/** The company pages the member administers. */
export async function adminOrganizations(token: string): Promise<{ urn: string; name: string }[]> {
  const acls = await apiCall<{ elements?: { organization?: string; organizationTarget?: string }[] }>(token, 'GET', '/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=20');
  const urns = [...new Set((acls.elements ?? []).map((e) => e.organization ?? e.organizationTarget).filter((u): u is string => Boolean(u)))];
  const pages: { urn: string; name: string }[] = [];
  for (const urn of urns.slice(0, 20)) {
    const id = urn.split(':').pop()!;
    const org = await apiCall<{ localizedName?: string }>(token, 'GET', `/rest/organizations/${id}`).catch(() => ({}) as { localizedName?: string });
    pages.push({ urn, name: org.localizedName ?? urn });
  }
  return pages;
}

/**
 * LinkedIn post text is "little text": these characters are markup and must be escaped to show as
 * written (an unescaped "(" can make the API drop the rest of the post).
 */
export function escapeLittleText(text: string): string {
  return text.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);
}

/** Upload an image for a post; returns its urn:li:image. */
async function uploadImage(token: string, owner: string, imageUrl: string): Promise<string> {
  const init = await apiCall<{ value: { uploadUrl: string; image: string } }>(token, 'POST', '/rest/images?action=initializeUpload', { initializeUploadRequest: { owner } });
  const image = await fetch(imageUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!image.ok) throw new LinkedInError(`Could not download the image (HTTP ${image.status})`);
  const bytes = Buffer.from(await image.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) throw new LinkedInError('The image is larger than 8 MB');
  const put = await fetch(init.value.uploadUrl, { method: 'PUT', headers: { authorization: `Bearer ${token}` }, body: bytes, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!put.ok) throw new LinkedInError(`LinkedIn refused the image upload (HTTP ${put.status})`);
  return init.value.image;
}

/** Who a post goes out as: the connected member, or the chosen company page. */
export function postAuthor(s: LinkedInSettings, platform: string): string {
  if (platform === 'linkedin_page') {
    if (!s.organizationUrn) throw new LinkedInError('No LinkedIn company page is chosen: connect with page access (LINKEDIN_PAGES=true) and pick the page under Marketing → Connections');
    return s.organizationUrn;
  }
  if (!s.memberUrn) throw new LinkedInError('LinkedIn is not connected: press Connect LinkedIn under Marketing → Connections');
  return s.memberUrn;
}

/** The body of a LinkedIn post: text, plus an image or a link preview. */
export function postBody(author: string, post: Pick<MarketingPost, 'text' | 'link'>, image?: string, linkTitle?: string) {
  return {
    author,
    commentary: escapeLittleText(post.text),
    visibility: 'PUBLIC',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
    ...(image ? { content: { media: { id: image } } } : post.link ? { content: { article: { source: post.link, title: linkTitle ?? post.link } } } : {}),
  };
}

/** Publish an approved post on LinkedIn. Returns the post's URN. */
export async function publishLinkedInPost(s: LinkedInSettings, post: MarketingPost, linkTitle?: string): Promise<string> {
  const token = await accessToken(s);
  const author = postAuthor(s, post.platform);
  const image = post.imageUrl ? await uploadImage(token, author, post.imageUrl) : undefined;
  const created = await apiCall<{ id?: string }>(token, 'POST', '/rest/posts', postBody(author, post, image, linkTitle));
  if (!created.id) throw new LinkedInError('LinkedIn did not return the new post’s id');
  return created.id;
}

// ---------------------------------------------------------------- comments (company page)

export interface LinkedInComment {
  urn: string;
  actor: string;
  text: string;
  createdAt: Date;
}

/** Comments on one of the page's posts, newest first. */
export async function postComments(token: string, postUrn: string): Promise<LinkedInComment[]> {
  const data = await apiCall<{ elements?: { $URN?: string; commentUrn?: string; id?: string; actor?: string; message?: { text?: string }; created?: { time?: number } }[] }>(
    token,
    'GET',
    `/rest/socialActions/${encodeURIComponent(postUrn)}/comments?count=50`,
  );
  return (data.elements ?? [])
    .map((c) => ({
      urn: c.commentUrn ?? c.$URN ?? (c.id ? `urn:li:comment:(${postUrn},${c.id})` : ''),
      actor: c.actor ?? '',
      text: c.message?.text ?? '',
      createdAt: new Date(c.created?.time ?? Date.now()),
    }))
    .filter((c) => c.urn && c.text.trim());
}

/** Answer a comment as the company page. Returns the reply's URN. */
export async function replyToComment(token: string, actor: string, postUrn: string, commentUrn: string, text: string): Promise<string> {
  const created = await apiCall<{ id?: string; commentUrn?: string }>(token, 'POST', `/rest/socialActions/${encodeURIComponent(postUrn)}/comments`, {
    actor,
    object: postUrn,
    parentComment: commentUrn,
    message: { text },
  });
  return created.commentUrn ?? created.id ?? '';
}

/** The comment's own id: the last number in urn:li:comment:(urn:li:activity:1,2). */
export function commentIdOf(commentUrn: string): string | null {
  return /,\s*(\d+)\)\s*$/.exec(commentUrn)?.[1] ?? null;
}

/** Like a comment as the company page. */
export async function likeComment(token: string, actor: string, commentUrn: string): Promise<void> {
  await apiCall(token, 'POST', `/rest/reactions?actor=${encodeURIComponent(actor)}`, { root: commentUrn, reactionType: 'LIKE' });
}

/** Delete a comment on one of the page's posts. */
export async function deleteComment(token: string, actor: string, postUrn: string, commentUrn: string): Promise<void> {
  const id = commentIdOf(commentUrn);
  if (!id) throw new LinkedInError('This LinkedIn comment has no id to delete');
  await apiCall(token, 'DELETE', `/rest/socialActions/${encodeURIComponent(postUrn)}/comments/${id}?actor=${encodeURIComponent(actor)}`);
}

/** Delete a post the brand published on LinkedIn. */
export async function deleteLinkedInPost(s: LinkedInSettings, postUrn: string): Promise<void> {
  await apiCall(await accessToken(s), 'DELETE', `/rest/posts/${encodeURIComponent(postUrn)}`);
}
