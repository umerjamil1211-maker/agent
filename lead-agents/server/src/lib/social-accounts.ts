import type { LinkedInSettings, MetaAdsSettings, SocialAccount } from '@prisma/client';
import { bus } from '../events/bus.js';
import { prisma } from './db.js';
import { getLinkedInSettings, LinkedInError } from './linkedin-api.js';
import { getMetaSettings, MetaError } from './meta.js';
import { pagesOf } from './meta-oauth.js';
import type { PageConnection } from './meta-inbox.js';
import { decryptSecret } from './secret.js';
import { errorMessage, truncate } from './util.js';

/**
 * A brand's own social accounts: every Facebook Page, Instagram business account and LinkedIn company
 * page its sign-ins can use, plus the signed-in LinkedIn member. Each one is switched on by the
 * operator, has a daily limit and a pause between actions, and is paused when the network refuses it.
 * A post or reply always goes out from its own account: work is never moved to another one.
 */

export type AccountPlatform = 'facebook' | 'instagram' | 'linkedin_page' | 'linkedin';
export const ACCOUNT_PLATFORMS: AccountPlatform[] = ['facebook', 'instagram', 'linkedin_page', 'linkedin'];

export class AccountBlocked extends Error {}

interface Offered {
  platform: AccountPlatform;
  externalId: string;
  name: string;
  pageId?: string | null;
  /** The account the brand already used before accounts existed: switched on when first seen. */
  current: boolean;
}

function offeredByMeta(meta: MetaAdsSettings): Offered[] {
  if (!meta.accessTokenEnc) return [];
  const pages = pagesOf(meta);
  // A pasted token has no page list: the one page it was set up with is the account.
  const list = pages.length
    ? pages
    : meta.pageId
    ? [{ id: meta.pageId, name: meta.pageName ?? meta.pageId, instagramUserId: meta.instagramUserId, instagramUsername: meta.instagramUsername }]
    : [];
  const out: Offered[] = [];
  for (const p of list) {
    out.push({ platform: 'facebook', externalId: p.id, name: p.name, current: p.id === meta.pageId });
    if (p.instagramUserId) {
      out.push({ platform: 'instagram', externalId: p.instagramUserId, name: p.instagramUsername ? `@${p.instagramUsername}` : `${p.name} (Instagram)`, pageId: p.id, current: p.id === meta.pageId });
    }
  }
  return out;
}

function offeredByLinkedIn(li: LinkedInSettings): Offered[] {
  if (!li.accessTokenEnc) return [];
  const out: Offered[] = [];
  if (li.memberUrn) out.push({ platform: 'linkedin', externalId: li.memberUrn, name: li.memberName ?? 'LinkedIn profile', current: true });
  const orgs = (Array.isArray(li.organizations) ? li.organizations : []) as { urn: string; name: string }[];
  for (const o of orgs) out.push({ platform: 'linkedin_page', externalId: o.urn, name: o.name, current: o.urn === li.organizationUrn });
  return out;
}

/** Bring the brand's account list in line with what its sign-ins offer now. */
export async function syncAccounts(brandId: string): Promise<void> {
  const [meta, li] = await Promise.all([getMetaSettings(brandId), getLinkedInSettings(brandId)]);
  const offered = [...offeredByMeta(meta), ...offeredByLinkedIn(li)];
  const existing = await prisma.socialAccount.findMany({ where: { brandId } });
  const key = (platform: string, externalId: string) => `${platform}:${externalId}`;
  const known = new Map(existing.map((a) => [key(a.platform, a.externalId), a]));
  const seen = new Set<string>();
  for (const o of offered) {
    const k = key(o.platform, o.externalId);
    seen.add(k);
    const row = known.get(k);
    if (!row) {
      await prisma.socialAccount.create({ data: { brandId, platform: o.platform, externalId: o.externalId, name: o.name, pageId: o.pageId ?? null, enabled: o.current } });
    } else if (row.name !== o.name || row.pageId !== (o.pageId ?? null) || !row.available) {
      await prisma.socialAccount.update({ where: { id: row.id }, data: { name: o.name, pageId: o.pageId ?? null, available: true } });
    }
  }
  const gone = existing.filter((a) => a.available && !seen.has(key(a.platform, a.externalId))).map((a) => a.id);
  if (gone.length) await prisma.socialAccount.updateMany({ where: { id: { in: gone } }, data: { available: false } });
}

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/** Posts published + replies sent from each account today. */
export async function usageToday(accountIds: string[]): Promise<Map<string, number>> {
  const since = startOfToday();
  const [posts, replies] = await Promise.all([
    prisma.marketingPost.groupBy({ by: ['accountId'], where: { accountId: { in: accountIds }, status: 'PUBLISHED', publishedAt: { gte: since } }, _count: { _all: true } }),
    prisma.socialInteraction.groupBy({ by: ['accountId'], where: { accountId: { in: accountIds }, status: 'SENT', sentAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const used = new Map<string, number>();
  for (const row of [...posts, ...replies]) if (row.accountId) used.set(row.accountId, (used.get(row.accountId) ?? 0) + row._count._all);
  return used;
}

export async function listAccounts(brandId: string) {
  await syncAccounts(brandId);
  const accounts = await prisma.socialAccount.findMany({ where: { brandId }, orderBy: [{ platform: 'asc' }, { createdAt: 'asc' }] });
  const used = await usageToday(accounts.map((a) => a.id));
  return accounts.map((a) => serializeAccount(a, used.get(a.id) ?? 0));
}

export function serializeAccount(a: SocialAccount, usedToday: number) {
  const next = a.lastActionAt ? new Date(a.lastActionAt.getTime() + a.minGapMinutes * 60_000) : null;
  return {
    id: a.id,
    platform: a.platform,
    externalId: a.externalId,
    name: a.name,
    enabled: a.enabled,
    available: a.available,
    health: a.health,
    healthReason: a.healthReason,
    pausedAt: a.pausedAt?.toISOString() ?? null,
    dailyLimit: a.dailyLimit,
    minGapMinutes: a.minGapMinutes,
    usedToday,
    lastActionAt: a.lastActionAt?.toISOString() ?? null,
    nextActionAt: next && next.getTime() > Date.now() ? next.toISOString() : null,
  };
}

/** The platform of the account a post or inbox item belongs to. */
export function accountPlatform(platform: string): AccountPlatform {
  if (platform === 'facebook' || platform === 'instagram' || platform === 'linkedin_page') return platform;
  // Inbox items from the company page are stored as "linkedin"; posts as the member are "linkedin".
  return 'linkedin';
}

/**
 * The account a post or reply goes out from: the one it names, else the brand's default for the
 * platform (the page chosen under Connections, else the first one switched on).
 */
export async function accountFor(brandId: string, platform: AccountPlatform, accountId?: string | null): Promise<SocialAccount> {
  await syncAccounts(brandId);
  if (accountId) {
    const named = await prisma.socialAccount.findFirst({ where: { id: accountId, brandId } });
    if (!named) throw new AccountBlocked('The account this was set to go out from no longer exists: pick another one');
    if (named.platform !== platform) throw new AccountBlocked(`${named.name} is not a ${platform} account`);
    return named;
  }
  const accounts = await prisma.socialAccount.findMany({ where: { brandId, platform, available: true }, orderBy: { createdAt: 'asc' } });
  const [meta, li] = await Promise.all([getMetaSettings(brandId), getLinkedInSettings(brandId)]);
  const chosen = platform === 'facebook' ? meta.pageId : platform === 'instagram' ? meta.instagramUserId : platform === 'linkedin_page' ? li.organizationUrn : li.memberUrn;
  const account = accounts.find((a) => a.externalId === chosen && a.enabled) ?? accounts.find((a) => a.enabled);
  if (!account) {
    throw new AccountBlocked(
      accounts.length
        ? `No ${LABEL[platform]} account is switched on for this brand: switch one on under Marketing → Connections → Accounts`
        : `No ${LABEL[platform]} account is connected for this brand: connect it under Marketing → Connections`,
    );
  }
  return account;
}

const LABEL: Record<AccountPlatform, string> = { facebook: 'Facebook Page', instagram: 'Instagram', linkedin_page: 'LinkedIn company page', linkedin: 'LinkedIn profile' };

/** Why the account may not post or reply right now, or null when it may. */
export async function blockedReason(account: SocialAccount, now = Date.now()): Promise<string | null> {
  if (!account.available) return `${account.name} is no longer in the connected sign-in: connect it again or pick another account`;
  if (!account.enabled) return `${account.name} is switched off for this brand`;
  if (account.health !== 'ok') return `${account.name} is paused: ${account.healthReason ?? 'the network refused it'}. Fix it, then press Resume`;
  const used = (await usageToday([account.id])).get(account.id) ?? 0;
  if (used >= account.dailyLimit) return `${account.name} reached its limit of ${account.dailyLimit} posts and replies today`;
  if (account.lastActionAt) {
    const wait = account.lastActionAt.getTime() + account.minGapMinutes * 60_000 - now;
    if (wait > 0) return `${account.name} waits ${Math.ceil(wait / 60_000)} more minute(s) between posts and replies`;
  }
  return null;
}

export async function assertAllowed(account: SocialAccount): Promise<void> {
  const reason = await blockedReason(account);
  if (reason) throw new AccountBlocked(reason);
}

export async function recordAction(account: SocialAccount): Promise<void> {
  await prisma.socialAccount.update({ where: { id: account.id }, data: { lastActionAt: new Date() } });
}

/**
 * Errors that say the account itself is in trouble: the sign-in expired or was revoked, a permission
 * is missing, the network blocked or restricted it, or it hit a rate limit.
 * Meta codes: 190 token, 10 / 200-299 permission, 368 blocked for policy, 4 / 17 / 32 / 613 rate limit.
 */
export function accountProblem(error: unknown): string | null {
  const message = errorMessage(error);
  if (error instanceof MetaError) {
    const c = error.code;
    if (c === 190) return 'the Facebook sign-in expired or was revoked';
    if (c === 368) return 'Facebook blocked this action on the account (policy or spam protection)';
    if (c === 4 || c === 17 || c === 32 || c === 613) return 'Facebook rate limit reached';
    if (c === 10 || (c !== undefined && c >= 200 && c < 300)) return 'a Facebook permission is missing or was removed';
  }
  if (error instanceof LinkedInError) {
    if (error.status === 401) return 'the LinkedIn sign-in expired or was revoked';
    if (error.status === 403) return 'LinkedIn refused the account (permission or restriction)';
    if (error.status === 429) return 'LinkedIn rate limit reached';
  }
  if (/\b(restricted|suspended|disabled|checkpoint|temporarily blocked)\b/i.test(message)) return 'the network restricted the account';
  return null;
}

/** After a failed post or reply: pause the account when the failure is about the account itself. */
export async function reportFailure(account: SocialAccount, error: unknown): Promise<boolean> {
  const problem = accountProblem(error);
  if (!problem) return false;
  await prisma.socialAccount.update({
    where: { id: account.id },
    data: { health: 'paused', healthReason: `${problem} (${truncate(errorMessage(error), 200)})`, pausedAt: new Date() },
  });
  await bus
    .event({
      brandId: account.brandId,
      agent: 'system',
      type: 'account_paused',
      level: 'error',
      message: `Paused ${account.name} (${LABEL[account.platform as AccountPlatform] ?? account.platform}): ${problem}. Nothing goes out from it until you press Resume under Marketing → Connections → Accounts.`,
      data: { accountId: account.id, platform: account.platform },
    })
    .catch(() => undefined);
  return true;
}

// ---------------------------------------------------------------- connections from an account

/** The Facebook Page behind a Facebook or Instagram account, with the brand's Meta sign-in. */
export async function metaPageOf(account: SocialAccount): Promise<PageConnection> {
  const meta = await getMetaSettings(account.brandId);
  if (!meta.accessTokenEnc) throw new MetaError('Meta is not connected for this brand: press Continue with Facebook under Marketing → Connections');
  const token = decryptSecret(meta.accessTokenEnc);
  if (account.platform === 'instagram') {
    if (!account.pageId) throw new MetaError(`${account.name} is not linked to a Facebook Page`);
    return { token, version: meta.apiVersion, pageId: account.pageId, instagramUserId: account.externalId, instagramUsername: account.name.replace(/^@/, '') };
  }
  const page = pagesOf(meta).find((p) => p.id === account.externalId);
  return {
    token,
    version: meta.apiVersion,
    pageId: account.externalId,
    instagramUserId: page?.instagramUserId ?? (account.externalId === meta.pageId ? meta.instagramUserId : null),
    instagramUsername: page?.instagramUsername ?? null,
  };
}

/** The brand's LinkedIn sign-in, set to act as this account (a company page or the member). */
export async function linkedinAs(account: SocialAccount): Promise<LinkedInSettings> {
  const li = await getLinkedInSettings(account.brandId);
  return account.platform === 'linkedin_page' ? { ...li, organizationUrn: account.externalId, organizationName: account.name } : li;
}
