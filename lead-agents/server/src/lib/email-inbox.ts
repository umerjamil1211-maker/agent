import type { SmtpAccount } from '@prisma/client';
import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import { decryptSecret } from './secret.js';
import { errorMessage, truncate } from './util.js';

/**
 * Reading a brand mailbox over IMAP with the same login its SMTP account sends with. Only new
 * mail is read (by UID), nothing is marked read, moved or deleted: the mailbox stays as it was.
 */

/** At most this many emails are read per check, so a full mailbox cannot tie up a sync. */
export const MAX_EMAILS_PER_CHECK = 40;
/** The first check of a mailbox reads only this far back: older mail is history, not something to answer now. */
export const FIRST_CHECK_DAYS = 3;
/** Bytes of each email downloaded: enough for the text, not for large attachments. */
const MAX_SOURCE_BYTES = 1_000_000;

/** IMAP server for an account: the one set, else its SMTP host with smtp. changed to imap. */
export function imapHostFor(account: Pick<SmtpAccount, 'host' | 'imapHost'>): string {
  if (account.imapHost?.trim()) return account.imapHost.trim();
  const host = account.host.trim().toLowerCase();
  if (host === 'smtp.office365.com' || host === 'smtp-mail.outlook.com') return 'outlook.office365.com';
  return host.replace(/^smtp\./, 'imap.');
}

export interface IncomingEmail {
  uid: number;
  messageId: string;
  /** The first email of the thread (References), or this one. */
  threadId: string;
  inReplyTo: string | null;
  references: string[];
  fromEmail: string;
  fromName: string;
  /** Where an answer goes: Reply-To when set, else From. */
  replyTo: string;
  subject: string;
  text: string;
  date: Date;
  kind: EmailKind;
  /** Bounces: the addresses that could not be delivered to. */
  bounced: string[];
}

/** email = a person wrote; the rest are set aside without a reply draft. */
export type EmailKind = 'email' | 'own' | 'bounce' | 'auto' | 'bulk' | 'unsubscribe';

const BOUNCE_FROM = /^(mailer-daemon|postmaster|mail-daemon|bounce[s]?)@/i;
const BOUNCE_SUBJECT = /undeliver|delivery (status notification|failure|has failed)|mail delivery (failed|subsystem)|returned mail|failure notice|could not be delivered/i;
const AUTO_SUBJECT = /^(auto(matic)?[ -]?reply|out of (the )?office|away from|on (annual )?leave|autoresponse|i am (currently )?(out|away))/i;
const NOREPLY_FROM = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|newsletter|news|updates|marketing|info-noreply)@/i;
const UNSUBSCRIBE = /\b(unsubscribe|remove me|stop (emailing|sending)|take me off|opt[ -]?out)\b/i;

interface HeaderView {
  get(name: string): unknown;
}

function headerText(headers: HeaderView, name: string): string {
  const value = headers.get(name);
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && 'value' in (value as object)) return String((value as { value: unknown }).value ?? '');
  return String(value);
}

/** What an email is, from its sender, subject and headers. */
export function classifyEmail(input: { fromEmail: string; subject: string; text: string; headers: HeaderView; ownEmails: string[] }): EmailKind {
  const from = input.fromEmail.toLowerCase();
  if (input.ownEmails.some((e) => e.toLowerCase() === from)) return 'own';
  if (BOUNCE_FROM.test(from) || (BOUNCE_SUBJECT.test(input.subject) && /mailer|postmaster|daemon|delivery/i.test(from + input.subject))) return 'bounce';
  const autoSubmitted = headerText(input.headers, 'auto-submitted').toLowerCase();
  if ((autoSubmitted && autoSubmitted !== 'no') || input.headers.get('x-autoreply') != null || input.headers.get('x-autorespond') != null || AUTO_SUBJECT.test(input.subject)) return 'auto';
  // A short email that asks to stop: the answer to our List-Unsubscribe header, or a person saying so.
  const body = stripQuoted(input.text);
  if (/^\s*unsubscribe\s*$/i.test(input.subject) || (body.length < 300 && UNSUBSCRIBE.test(`${input.subject} ${body}`))) return 'unsubscribe';
  const precedence = headerText(input.headers, 'precedence').toLowerCase();
  if (['bulk', 'list', 'junk'].includes(precedence) || input.headers.get('list-id') != null || input.headers.get('list-unsubscribe') != null || NOREPLY_FROM.test(from)) return 'bulk';
  return 'email';
}

/** The new part of a reply: quoted earlier messages and the "On … wrote:" line are dropped. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const next = lines[i + 1] ?? '';
    if (/^\s*On .{4,200}wrote:\s*$/i.test(line)) break;
    if (/^\s*On .{4,200}$/i.test(line) && /wrote:\s*$/i.test(next)) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && /^\s*(Sent|Date):\s/i.test(lines[i + 1] ?? '')) break;
    if (/^\s*>/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The addresses a bounce says could not be delivered to. */
export function bouncedRecipients(text: string, headers: HeaderView): string[] {
  const found = new Set<string>();
  for (const v of headerText(headers, 'x-failed-recipients').split(',')) if (v.includes('@')) found.add(v.trim().toLowerCase());
  for (const m of text.matchAll(/(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)>?/gi)) found.add(m[1]!.toLowerCase());
  if (!found.size) {
    // Gmail / Exchange wording: "Your message wasn't delivered to someone@example.com"
    const m = text.match(/(?:wasn't|was not|could not be|couldn't be) delivered to\s+<?([^\s<>@]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)/i);
    if (m) found.add(m[1]!.toLowerCase());
  }
  return [...found];
}

/** "Re: " in front of the subject, once. */
export function replySubject(subject: string): string {
  const s = subject.trim() || '(no subject)';
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

function firstAddress(value: AddressObject | AddressObject[] | undefined): { address: string; name: string } | null {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  for (const group of list) for (const a of group.value) if (a.address) return { address: a.address.toLowerCase(), name: a.name?.trim() ?? '' };
  return null;
}

function referencesOf(mail: ParsedMail): string[] {
  const r = mail.references;
  return (Array.isArray(r) ? r : r ? r.split(/\s+/) : []).map((v) => v.trim()).filter(Boolean);
}

export function toIncoming(uid: number, mail: ParsedMail, ownEmails: string[]): IncomingEmail | null {
  const from = firstAddress(mail.from);
  if (!from) return null;
  const replyTo = firstAddress(mail.replyTo) ?? from;
  const subject = mail.subject?.trim() ?? '';
  const rawText = mail.text ?? (typeof mail.html === 'string' ? mail.html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ') : '');
  const references = referencesOf(mail);
  const messageId = mail.messageId?.trim() || `<uid-${uid}-${(mail.date ?? new Date()).getTime()}@local>`;
  const kind = classifyEmail({ fromEmail: from.address, subject, text: rawText, headers: mail.headers, ownEmails });
  return {
    uid,
    messageId,
    threadId: references[0] ?? (typeof mail.inReplyTo === 'string' ? mail.inReplyTo : null) ?? messageId,
    inReplyTo: typeof mail.inReplyTo === 'string' ? mail.inReplyTo.trim() : null,
    references,
    fromEmail: from.address,
    fromName: from.name || from.address.split('@')[0]!,
    replyTo: replyTo.address,
    subject,
    text: truncate(stripQuoted(rawText) || rawText.trim(), 6000),
    date: mail.date ?? new Date(),
    kind,
    bounced: kind === 'bounce' ? bouncedRecipients(rawText, mail.headers) : [],
  };
}

function client(account: SmtpAccount): ImapFlow {
  return new ImapFlow({
    host: imapHostFor(account),
    port: account.imapPort,
    secure: account.imapPort === 993,
    auth: { user: account.username ?? account.fromEmail, pass: account.passwordEnc ? decryptSecret(account.passwordEnc) : '' },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

export class ImapError extends Error {}

function explain(account: SmtpAccount, error: unknown): ImapError {
  const message = errorMessage(error);
  const e = error as { authenticationFailed?: boolean; responseText?: string };
  if (e.authenticationFailed || /auth|login|credentials|invalid/i.test(`${message} ${e.responseText ?? ''}`)) {
    return new ImapError(`${account.label}: IMAP login failed on ${imapHostFor(account)}${/gmail/i.test(account.host) ? ' (Gmail needs IMAP turned on and an app password)' : ''}`);
  }
  return new ImapError(`${account.label}: could not read the inbox on ${imapHostFor(account)}:${account.imapPort} (${truncate(e.responseText ?? message, 200)})`);
}

/** Log in to the mailbox and log out again, without reading anything. */
export async function verifyImap(account: SmtpAccount): Promise<void> {
  const c = client(account);
  try {
    await c.connect();
    await c.logout();
  } catch (error) {
    c.close();
    throw explain(account, error);
  }
}

export interface MailboxRead {
  emails: IncomingEmail[];
  lastUid: number | null;
  uidValidity: string;
}

/**
 * New emails in the account's INBOX since the last check (`lastUid` for the same `uidValidity`),
 * or from the last FIRST_CHECK_DAYS days on the first check. Oldest first.
 */
export async function readNewEmails(account: SmtpAccount, ownEmails: string[]): Promise<MailboxRead> {
  const c = client(account);
  try {
    await c.connect();
    const lock = await c.getMailboxLock('INBOX', { readOnly: true });
    try {
      const box = c.mailbox;
      const uidValidity = box ? String(box.uidValidity) : '';
      const sameBox = account.imapUidValidity === uidValidity && account.imapLastUid != null;
      let uids: number[];
      if (sameBox) {
        uids = ((await c.search({ uid: `${account.imapLastUid! + 1}:*` }, { uid: true })) || []).filter((u) => u > account.imapLastUid!);
      } else {
        uids = (await c.search({ since: new Date(Date.now() - FIRST_CHECK_DAYS * 24 * 60 * 60 * 1000) }, { uid: true })) || [];
      }
      uids.sort((a, b) => a - b);
      const batch = uids.slice(0, MAX_EMAILS_PER_CHECK);
      const emails: IncomingEmail[] = [];
      if (batch.length) {
        for await (const msg of c.fetch(batch.join(','), { uid: true, source: { start: 0, maxLength: MAX_SOURCE_BYTES } }, { uid: true })) {
          if (!msg.source) continue;
          try {
            const parsed = toIncoming(msg.uid, await simpleParser(msg.source), ownEmails);
            if (parsed) emails.push(parsed);
          } catch {
            // An email that cannot be parsed is skipped; the next ones still count.
          }
        }
      }
      // Nothing new on a first check: start from the newest message so the next check reads only what arrives.
      const newest = batch.length ? batch[batch.length - 1]! : sameBox ? account.imapLastUid : box && box.uidNext ? box.uidNext - 1 : null;
      return { emails: emails.sort((a, b) => a.uid - b.uid), lastUid: newest, uidValidity };
    } finally {
      lock.release();
    }
  } catch (error) {
    throw explain(account, error);
  } finally {
    await c.logout().catch(() => c.close());
  }
}
