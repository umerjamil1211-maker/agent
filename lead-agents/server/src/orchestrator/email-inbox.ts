import type { SmtpAccount, SocialInteraction } from '@prisma/client';
import { bus } from '../events/bus.js';
import { getBrand } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { readNewEmails, replySubject, type IncomingEmail } from '../lib/email-inbox.js';
import { logger } from '../lib/logger.js';
import { MailerError, sendThreadReply } from '../lib/mailer.js';
import { errorMessage, truncate } from '../lib/util.js';

/**
 * The email side of the inbox: every brand mailbox with "Read inbox" on is checked, each email a
 * person wrote becomes an inbox item the Social replier drafts an answer to, and the operator
 * sends it. Bounces and "unsubscribe" replies put the address on the do-not-email list; auto-replies,
 * newsletters and the brand's own mail are skipped.
 */

export interface EmailSyncResult {
  fetched: number;
  added: number;
  bounced: number;
  unsubscribed: number;
  problems: string[];
}

async function note(brandId: string, type: string, message: string, level: 'info' | 'success' | 'warn' | 'error' = 'info') {
  await bus.event({ brandId, agent: 'system', type, message, level }).catch(() => undefined);
}

async function suppress(email: string, reason: string) {
  await prisma.suppression.upsert({ where: { email }, create: { email, reason }, update: {} }).catch(() => undefined);
}

/** The lead this address belongs to, if the brand has one. */
async function leadFor(brandId: string, email: string) {
  return prisma.lead.findFirst({ where: { brandId, email: { equals: email, mode: 'insensitive' } }, select: { id: true, name: true } });
}

/** What the brand wrote that this email answers: our outreach draft, or our last reply in the thread. */
async function earlierFromUs(brandId: string, email: IncomingEmail): Promise<string> {
  const ids = [email.inReplyTo, ...email.references].filter((v): v is string => Boolean(v));
  if (ids.length) {
    const send = await prisma.emailSend.findFirst({ where: { messageId: { in: ids }, draftId: { not: null } }, orderBy: { sentAt: 'desc' }, select: { draftId: true } });
    if (send?.draftId) {
      const draft = await prisma.draft.findUnique({ where: { id: send.draftId }, select: { subject: true, body: true } });
      if (draft) return `Our email "${draft.subject}":\n${draft.body}`;
    }
  }
  const last = await prisma.socialInteraction.findFirst({ where: { brandId, platform: 'email', threadId: email.threadId, status: 'SENT' }, orderBy: { sentAt: 'desc' }, select: { replyText: true } });
  return last?.replyText ? `Our last reply:\n${last.replyText}` : '';
}

async function take(brandId: string, account: SmtpAccount, email: IncomingEmail, result: EmailSyncResult) {
  if (email.kind === 'own' || email.kind === 'auto' || email.kind === 'bulk') return;

  if (email.kind === 'bounce') {
    for (const address of email.bounced) {
      await suppress(address, 'bounced');
      result.bounced += 1;
      const lead = await leadFor(brandId, address);
      await note(brandId, 'email_bounced', `Email to ${address}${lead ? ` (${lead.name})` : ''} bounced: added to the do-not-email list`, 'warn');
    }
    return;
  }

  const exists = await prisma.socialInteraction.findUnique({ where: { platform_externalId: { platform: 'email', externalId: email.messageId } }, select: { id: true } });
  if (exists) return;
  const lead = await leadFor(brandId, email.fromEmail);

  if (email.kind === 'unsubscribe') {
    await suppress(email.fromEmail, 'asked to unsubscribe by email');
    result.unsubscribed += 1;
    await note(brandId, 'email_unsubscribed', `${email.fromName} <${email.fromEmail}> asked to stop emails: added to the do-not-email list`, 'warn');
  } else {
    // A newer email in a thread replaces the unanswered draft of the older one.
    await prisma.socialInteraction.updateMany({
      where: { brandId, platform: 'email', threadId: email.threadId, status: { in: ['NEW', 'DRAFTED'] } },
      data: { status: 'IGNORED', error: 'A newer email came in this thread' },
    });
  }

  await prisma.socialInteraction.create({
    data: {
      brandId,
      mailboxId: account.id,
      platform: 'email',
      kind: 'email',
      externalId: email.messageId,
      threadId: email.threadId,
      replyTo: email.replyTo,
      subject: truncate(email.subject, 300),
      context: truncate(await earlierFromUs(brandId, email), 3000),
      authorName: truncate(email.fromName, 120),
      authorId: email.fromEmail,
      text: truncate(email.text, 4000) || '(empty email)',
      receivedAt: email.date,
      isLead: Boolean(lead),
      ...(email.kind === 'unsubscribe' ? { status: 'IGNORED', intent: 'other', summary: 'Asked to stop emails: added to the do-not-email list' } : {}),
    },
  });
  if (email.kind === 'email') {
    result.added += 1;
    if (lead) await note(brandId, 'lead_replied', `${lead.name} replied by email: “${truncate(email.subject || email.text, 70)}”. A reply draft is waiting in Marketing → Inbox`, 'success');
  }
}

/** Check every mailbox of the brand that has "Read inbox" on. A mailbox that fails is reported; the others still count. */
export async function syncEmail(brandId: string): Promise<EmailSyncResult> {
  const result: EmailSyncResult = { fetched: 0, added: 0, bounced: 0, unsubscribed: 0, problems: [] };
  const all = await prisma.smtpAccount.findMany({ where: { brandId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] });
  const ownEmails = all.map((a) => a.fromEmail);
  for (const account of all.filter((a) => a.readInbox)) {
    try {
      const read = await readNewEmails(account, ownEmails);
      result.fetched += read.emails.length;
      for (const email of read.emails) {
        try {
          await take(brandId, account, email, result);
        } catch (error) {
          logger.warn({ err: errorMessage(error), account: account.label }, 'email inbox: one email could not be saved');
        }
      }
      await prisma.smtpAccount.update({ where: { id: account.id }, data: { imapLastUid: read.lastUid, imapUidValidity: read.uidValidity, imapCheckedAt: new Date(), imapError: null } });
    } catch (error) {
      const message = errorMessage(error).slice(0, 500);
      result.problems.push(message);
      await prisma.smtpAccount.update({ where: { id: account.id }, data: { imapError: message, imapCheckedAt: new Date() } });
    }
  }
  return result;
}

/** Brands with at least one mailbox to read. */
export async function emailBrands(): Promise<string[]> {
  const rows = await prisma.smtpAccount.findMany({ where: { readInbox: true }, select: { brandId: true }, distinct: ['brandId'] });
  return rows.map((r) => r.brandId);
}

/** Send the operator's approved answer from the mailbox the email came to, in the same thread. */
export async function sendEmailReply(item: SocialInteraction, reply: string): Promise<SocialInteraction> {
  const account = item.mailboxId ? await prisma.smtpAccount.findUnique({ where: { id: item.mailboxId } }) : null;
  if (!account) throw new MailerError('The mailbox this email came to was removed: add it again under SMTP accounts to reply from it');
  const to = item.replyTo ?? item.authorId;
  if (!to) throw new MailerError('This email has no address to answer');
  const brand = await getBrand(item.brandId);
  try {
    const messageId = await sendThreadReply(account, brand, {
      to,
      subject: replySubject(item.subject ?? ''),
      text: reply,
      inReplyTo: item.externalId,
      references: [...new Set([item.threadId, item.externalId])],
    });
    const saved = await prisma.socialInteraction.update({ where: { id: item.id }, data: { status: 'SENT', replyText: reply, replyExternalId: messageId, sentAt: new Date(), error: null } });
    await note(item.brandId, 'inbox_replied', `Replied to ${item.authorName} by email from ${account.fromEmail}: “${truncate(reply, 70)}”`, 'success');
    return saved;
  } catch (error) {
    await prisma.socialInteraction.update({ where: { id: item.id }, data: { status: 'FAILED', replyText: reply, error: errorMessage(error).slice(0, 1000) } });
    throw error;
  }
}
