import { createHash } from 'node:crypto';
import { simpleParser } from 'mailparser';
import type { Pool } from 'pg';
import { z } from 'zod';

export interface InboundReply {
  messageId: string; inReplyTo: string[]; from: string; subject: string; text: string; receivedAt: string;
}
export interface MailboxSource {
  open(): Promise<{ uidValidity: string; uidNext: number }>;
  list(first: number, last: number): Promise<Array<{ uid: number; size: number; receivedAt: string }>>;
  read(uid: number): Promise<Buffer>;
  close(): Promise<void>;
}
export interface MailboxConfig {
  key: string; host: string; port: number; user: string; password: string; folder: string; startUid: number;
}

export function mailboxConfig(values: Record<string, unknown>): MailboxConfig | null {
  if (values.MAILBOX_ENABLED !== 'true') return null;
  const parsed = z.object({ IMAP_HOST: z.string().min(1).max(250), IMAP_PORT: z.coerce.number().int().min(1).max(65535).default(993),
    MAILBOX_USER: z.string().min(1).max(250), MAILBOX_PASS: z.string().min(1), MAILBOX_FOLDER: z.string().min(1).max(250).default('INBOX'),
    MAILBOX_START_UID: z.coerce.number().int().min(1).max(4294967295),
  }).safeParse(values);
  // No validation error includes a credential value.
  if (!parsed.success) throw new Error('mailbox_configuration_required');
  const v = parsed.data;
  return { key: createHash('sha256').update(JSON.stringify([v.IMAP_HOST.toLowerCase(), v.IMAP_PORT, v.MAILBOX_USER, v.MAILBOX_FOLDER])).digest('hex'),
    host: v.IMAP_HOST, port: v.IMAP_PORT, user: v.MAILBOX_USER, password: v.MAILBOX_PASS, folder: v.MAILBOX_FOLDER, startUid: v.MAILBOX_START_UID };
}

class MessageException extends Error {}
const MAX_BYTES = 1048576;
export async function parseReply(raw: Buffer, fallback: string, receivedAt: string): Promise<InboundReply> {
  if (raw.length > MAX_BYTES) throw new MessageException('message_too_large');
  let mail;
  try { mail = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true, maxHtmlLengthToParse: MAX_BYTES }); }
  catch { throw new MessageException('mime_invalid'); }
  const addresses = mail.from?.value ?? [];
  const address = addresses[0]?.address?.toLowerCase();
  if (addresses.length !== 1 || !z.email().max(250).safeParse(address).success) throw new MessageException('sender_ambiguous');
  const ids = (value: string) => value.match(/<[^<>\s]{1,246}>/g) ?? [];
  const refs = [mail.inReplyTo ?? '', ...(Array.isArray(mail.references) ? mail.references : [mail.references ?? ''])];
  return { messageId: ids(mail.messageId ?? '')[0] ?? `<${fallback}@mailbox.invalid>`,
    inReplyTo: [...new Set(refs.flatMap(ids))].slice(0, 50), from: address!,
    subject: (mail.subject ?? '').replace(/[\r\n\u0000]/g, ' ').slice(0, 250),
    text: (mail.text ?? '').replace(/\u0000/g, '').slice(0, 10000), receivedAt };
}

export async function pollMailbox(db: Pool, config: Pick<MailboxConfig, 'key' | 'startUid'>, source: MailboxSource,
  deliver: (reply: InboundReply) => Promise<unknown>): Promise<void> {
  const connection = await db.connect();
  const lockKey = `mailbox:${config.key}`;
  let locked = false;
  let lost = false;
  const onLost = () => { lost = true; void source.close().catch(() => {}); };
  connection.on('error', onLost);
  try {
    locked = (await connection.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', [lockKey])).rows[0].locked;
    if (!locked) return;
    const remote = await source.open();
    z.object({ uidValidity: z.string().regex(/^\d+$/), uidNext: z.number().int().min(1).max(4294967296) }).parse(remote);
    await connection.query('INSERT INTO mailbox_cursors(mailbox_key,uid_validity,last_uid) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [config.key, remote.uidValidity, config.startUid - 1]);
    const saved = (await connection.query('SELECT * FROM mailbox_cursors WHERE mailbox_key=$1', [config.key])).rows[0];
    if (saved.uid_validity !== remote.uidValidity || saved.status === 'blocked') {
      await connection.query("UPDATE mailbox_cursors SET status='blocked',last_error='uid_validity_changed',updated_at=now() WHERE mailbox_key=$1", [config.key]);
      throw new Error('uid_validity_changed');
    }
    const first = Number(saved.last_uid) + 1;
    // Bounded UID windows also handle gaps/expunges without an unbounded SEARCH.
    const last = Math.min(remote.uidNext - 1, first + 99);
    const messages = first <= last ? await source.list(first, last) : [];
    for (const message of messages.sort((a, b) => a.uid - b.uid)) {
      if (lost) throw new Error('mailbox_lock_lost');
      if (!Number.isSafeInteger(message.uid) || message.uid < first || message.uid > last) throw new Error('invalid_mailbox_uid');
      let reply: InboundReply | undefined;
      try {
        if (message.size > MAX_BYTES) throw new MessageException('message_too_large');
        const fallback = createHash('sha256').update(`${config.key}:${remote.uidValidity}:${message.uid}`).digest('hex');
        reply = await parseReply(await source.read(message.uid), fallback, message.receivedAt);
      } catch (error) {
        if (!(error instanceof MessageException)) throw error;
        // The original remains in the mailbox, unread and undeleted. Staff can inspect it by UID.
        await connection.query('INSERT INTO mailbox_exceptions(mailbox_key,uid_validity,uid,reason) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [config.key, remote.uidValidity, message.uid, error.message]);
      }
      if (lost) throw new Error('mailbox_lock_lost');
      if (reply) z.object({ leadId: z.string().nullable(), kind: z.enum(['reply', 'opt_out', 'needs_review']) }).parse(await deliver(reply));
      // CRM commits first. A crash in this gap replays the same Message-ID, never loses the reply.
      await connection.query('UPDATE mailbox_cursors SET last_uid=$2,updated_at=now() WHERE mailbox_key=$1', [config.key, message.uid]);
    }
    await connection.query("UPDATE mailbox_cursors SET last_uid=GREATEST(last_uid,$2),status='ready',last_error=NULL,updated_at=now() WHERE mailbox_key=$1", [config.key, last]);
  } catch (error) {
    if (locked && !lost) await connection.query("UPDATE mailbox_cursors SET status=CASE WHEN status='blocked' THEN status ELSE 'retrying' END,last_error=CASE WHEN status='blocked' THEN last_error ELSE 'mailbox_dependency_unavailable' END,updated_at=now() WHERE mailbox_key=$1", [config.key]);
    throw error;
  } finally {
    await source.close().catch(() => {});
    if (locked && !lost) await connection.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [lockKey]).catch(() => { lost = true; });
    connection.removeListener('error', onLost);
    connection.release(lost);
  }
}
