import type { SocialInteraction } from '@prisma/client';
import { draftSocialReply } from '../agents/social-replier.js';
import { config } from '../config.js';
import { bus } from '../events/bus.js';
import { getBrand } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { accessToken, deleteComment, likeComment, LinkedInError, postComments, replyToComment } from '../lib/linkedin-api.js';
import { logger } from '../lib/logger.js';
import { MetaError } from '../lib/meta.js';
import { asPage, directMessages, facebookComments, instagramComments, moderateMetaComment, sendMetaReply, type CommentAction, type InboxItem } from '../lib/meta-inbox.js';
import { accountFor, accountPlatform, assertAllowed, linkedinAs, metaPageOf, recordAction, reportFailure, syncAccounts } from '../lib/social-accounts.js';
import { errorMessage, truncate } from '../lib/util.js';
import { emailBrands, sendEmailReply, syncEmail } from './email-inbox.js';

/**
 * The inbox of one brand: comments and direct messages from Facebook, Instagram and the LinkedIn
 * company page, and emails to the brand mailboxes that have "Read inbox" on, are fetched; the
 * Social replier drafts an answer to each, and the operator sends it (or ignores it). Nothing is
 * ever sent without the operator pressing Send.
 */

/** Drafts written per sync, so a flood of comments cannot tie up the model. */
const DRAFTS_PER_SYNC = 25;
/** Only items this recent are taken in: older ones are history, not something to answer now. */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export interface SyncResult {
  fetched: number;
  added: number;
  drafted: number;
  /** One line per network that could not be read, e.g. a missing permission. */
  problems: string[];
}

async function note(brandId: string, type: string, message: string, level: 'info' | 'success' | 'warn' | 'error' = 'info') {
  await bus.event({ brandId, agent: 'system', type, message, level }).catch(() => undefined);
}

/** A comment or message from any network (LinkedIn included). */
type Item = Omit<InboxItem, 'platform'> & { platform: InboxItem['platform'] | 'linkedin'; accountId: string };

/** Everything new on the brand's switched-on accounts. An account that fails is reported, the others still count. */
async function collect(brandId: string): Promise<{ items: Item[]; problems: string[] }> {
  const items: Item[] = [];
  const problems: string[] = [];
  await syncAccounts(brandId);
  const accounts = await prisma.socialAccount.findMany({ where: { brandId, enabled: true, available: true }, orderBy: { createdAt: 'asc' } });

  for (const account of accounts.filter((a) => a.platform === 'facebook' || a.platform === 'instagram')) {
    let page;
    try {
      page = await asPage(await metaPageOf(account));
    } catch (error) {
      problems.push(`${account.name}: ${errorMessage(error)}`);
      continue;
    }
    const reads: [string, () => Promise<InboxItem[]>][] =
      account.platform === 'facebook'
        ? [
            ['comments', () => facebookComments(page)],
            ['Messenger', () => directMessages(page, 'facebook')],
          ]
        : [
            ['comments', () => instagramComments(page)],
            ['Direct', () => directMessages(page, 'instagram')],
          ];
    for (const [label, read] of reads) {
      try {
        items.push(...(await read()).map((i) => ({ ...i, accountId: account.id })));
      } catch (error) {
        problems.push(`${account.name} ${label}: ${errorMessage(error)}`);
      }
    }
  }

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  for (const account of accounts.filter((a) => a.platform === 'linkedin_page')) {
    try {
      const token = await accessToken(await linkedinAs(account));
      const fallback = await accountFor(brandId, 'linkedin_page').catch(() => null);
      // The page's own posts; posts made before accounts existed belong to the default page.
      const posts = await prisma.marketingPost.findMany({
        where: {
          brandId,
          platform: 'linkedin_page',
          status: 'PUBLISHED',
          externalId: { not: null },
          publishedAt: { gte: since },
          OR: [{ accountId: account.id }, ...(fallback?.id === account.id ? [{ accountId: null }] : [])],
        },
        take: 15,
      });
      for (const post of posts) {
        for (const c of await postComments(token, post.externalId!)) {
          if (c.actor === account.externalId) continue;
          items.push({
            platform: 'linkedin',
            kind: 'comment',
            externalId: c.urn,
            threadId: post.externalId!,
            replyTo: c.urn,
            context: post.text,
            authorName: 'LinkedIn member',
            authorId: c.actor,
            text: c.text,
            receivedAt: c.createdAt,
            accountId: account.id,
          });
        }
      }
    } catch (error) {
      problems.push(`${account.name} comments: ${errorMessage(error)}`);
    }
  }
  return { items, problems };
}

/** The account an inbox item came to (items from before accounts existed: the brand's default). */
async function accountOf(item: SocialInteraction) {
  const platform = item.platform === 'linkedin' ? 'linkedin_page' : accountPlatform(item.platform);
  return accountFor(item.brandId, platform, item.accountId);
}

/** Draft replies for items still without one (newest first). */
export async function draftPending(brandId: string, limit = DRAFTS_PER_SYNC): Promise<number> {
  const brand = await getBrand(brandId);
  const pending = await prisma.socialInteraction.findMany({ where: { brandId, status: 'NEW' }, orderBy: { receivedAt: 'desc' }, take: limit });
  let drafted = 0;
  for (const item of pending) {
    try {
      const draft = await draftSocialReply(brand, item);
      await prisma.socialInteraction.update({
        where: { id: item.id },
        data: {
          intent: draft.intent,
          // An email from one of the brand's leads stays a lead whatever the draft says.
          isLead: draft.isLead || item.isLead,
          summary: draft.summary,
          replyText: draft.reply || null,
          // Spam and "nothing to answer" are set aside, not answered; the operator can still reply.
          status: draft.reply ? 'DRAFTED' : 'IGNORED',
          error: null,
        },
      });
      drafted += 1;
    } catch (error) {
      logger.warn({ err: errorMessage(error), id: item.id }, 'social reply draft failed');
      await prisma.socialInteraction.update({ where: { id: item.id }, data: { error: `Draft failed: ${errorMessage(error).slice(0, 300)}` } });
      if (/AI model is offline/i.test(errorMessage(error))) break;
    }
  }
  return drafted;
}

/** Fetch new comments and messages for one brand and draft their replies. */
export async function syncInbox(brandId: string): Promise<SyncResult> {
  const [{ items, problems }, email] = await Promise.all([collect(brandId), syncEmail(brandId)]);
  problems.push(...email.problems);
  const fresh = items.filter((i) => Date.now() - i.receivedAt.getTime() < MAX_AGE_MS);
  let added = 0;
  for (const item of fresh) {
    const existing = await prisma.socialInteraction.findUnique({ where: { platform_externalId: { platform: item.platform, externalId: item.externalId } }, select: { id: true } });
    if (existing) continue;
    // A newer message in a conversation replaces the unanswered draft of the older one.
    if (item.kind === 'message') {
      await prisma.socialInteraction.updateMany({ where: { brandId, platform: item.platform, threadId: item.threadId, kind: 'message', status: { in: ['NEW', 'DRAFTED'] } }, data: { status: 'IGNORED', error: 'A newer message came in this conversation' } });
    }
    await prisma.socialInteraction.create({
      data: {
        brandId,
        accountId: item.accountId,
        platform: item.platform,
        kind: item.kind,
        externalId: item.externalId,
        threadId: item.threadId,
        replyTo: item.replyTo ?? null,
        context: truncate(item.context, 3000),
        authorName: truncate(item.authorName, 120),
        authorId: item.authorId ?? null,
        text: truncate(item.text, 4000),
        receivedAt: item.receivedAt,
      },
    });
    added += 1;
  }
  added += email.added;
  const drafted = await draftPending(brandId);
  if (added) {
    const brand = await getBrand(brandId);
    await note(brandId, 'inbox_new', `${brand.name}: ${added} new comment(s), message(s) or email(s), ${drafted} reply draft(s) waiting for you in Marketing → Inbox`, 'success');
  }
  return { fetched: items.length + email.fetched, added, drafted, problems };
}

/** Send the operator's approved reply. */
export async function sendReply(item: SocialInteraction, text: string): Promise<SocialInteraction> {
  if (item.status === 'SENT') throw new MetaError('This one is already answered');
  const reply = text.trim();
  if (!reply) throw new MetaError('Write a reply first');
  if (item.platform === 'email') return sendEmailReply(item, reply);
  // The reply goes out from the account the comment or message came to, within its limits.
  const account = await accountOf(item);
  await assertAllowed(account);
  try {
    let externalId: string;
    if (item.platform === 'linkedin') {
      externalId = await replyToComment(await accessToken(await linkedinAs(account)), account.externalId, item.threadId, item.replyTo ?? item.externalId, reply);
    } else {
      const page = await asPage(await metaPageOf(account));
      externalId = await sendMetaReply(page, item, reply);
    }
    await recordAction(account);
    const saved = await prisma.socialInteraction.update({ where: { id: item.id }, data: { status: 'SENT', replyText: reply, replyExternalId: externalId || null, sentAt: new Date(), error: null } });
    await note(item.brandId, 'inbox_replied', `Replied to ${item.authorName} on ${item.platform}: “${truncate(reply, 70)}”`, 'success');
    return saved;
  } catch (error) {
    const message = errorMessage(error).slice(0, 1000);
    await reportFailure(account, error);
    await prisma.socialInteraction.update({ where: { id: item.id }, data: { status: 'FAILED', accountId: account.id, replyText: reply, error: message } });
    throw error;
  }
}

const DONE: Record<CommentAction, string> = { like: 'Liked', hide: 'Hid', unhide: 'Showed again', delete: 'Deleted' };

/**
 * The operator's action on a comment: like it, hide it, show it again or delete it, as the brand.
 * LinkedIn lets the company page like and delete comments but has no hide.
 */
export async function moderateComment(item: SocialInteraction, action: CommentAction): Promise<SocialInteraction> {
  if (item.kind !== 'comment' || item.platform === 'email') throw new MetaError('Only comments can be liked, hidden or deleted');
  if (item.removedAt) throw new MetaError('This comment is already deleted');
  if (item.platform === 'linkedin') {
    if (action === 'hide' || action === 'unhide') throw new LinkedInError('LinkedIn has no way to hide a comment: delete it instead');
    const account = await accountOf(item);
    const token = await accessToken(await linkedinAs(account));
    const commentUrn = item.replyTo ?? item.externalId;
    if (action === 'like') await likeComment(token, account.externalId, commentUrn);
    else await deleteComment(token, account.externalId, item.threadId, commentUrn);
  } else {
    const page = await asPage(await metaPageOf(await accountOf(item)));
    await moderateMetaComment(page, item, action);
  }
  const now = new Date();
  const saved = await prisma.socialInteraction.update({
    where: { id: item.id },
    data:
      action === 'like'
        ? { likedAt: now }
        : action === 'hide'
          ? { hiddenAt: now }
          : action === 'unhide'
            ? { hiddenAt: null }
            : // A deleted comment needs no answer: it moves to Set aside.
              { removedAt: now, status: item.status === 'SENT' ? 'SENT' : 'IGNORED', error: null },
  });
  await note(item.brandId, `inbox_${action}`, `${DONE[action]} ${item.authorName}'s comment on ${item.platform}: “${truncate(item.text, 60)}”`, action === 'delete' ? 'warn' : 'success');
  return saved;
}

/** Brands with something to read: a Meta Page token, a LinkedIn company page or a mailbox with Read inbox on. */
async function connectedBrands(): Promise<string[]> {
  const [meta, li, accounts, mailboxes] = await Promise.all([
    prisma.metaAdsSettings.findMany({ where: { pageId: { not: null }, accessTokenEnc: { not: null } }, select: { id: true } }),
    prisma.linkedInSettings.findMany({ where: { accessTokenEnc: { not: null }, organizationUrn: { not: null } }, select: { id: true } }),
    prisma.socialAccount.findMany({ where: { enabled: true, available: true }, select: { brandId: true }, distinct: ['brandId'] }),
    emailBrands(),
  ]);
  return [...new Set([...meta.map((r) => r.id), ...li.map((r) => r.id), ...accounts.map((r) => r.brandId), ...mailboxes])];
}

/** Check every connected brand's inbox every INBOX_SYNC_MINUTES. */
export function startInboxSync(): () => void {
  if (config.INBOX_SYNC_MINUTES <= 0) return () => undefined;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const brandId of await connectedBrands()) {
        const result = await syncInbox(brandId).catch((error) => {
          logger.warn({ err: errorMessage(error), brandId }, 'inbox sync failed');
          return null;
        });
        if (result?.problems.length) logger.warn({ brandId, problems: result.problems }, 'inbox sync: some networks could not be read');
      }
    } finally {
      busy = false;
    }
  }, config.INBOX_SYNC_MINUTES * 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
