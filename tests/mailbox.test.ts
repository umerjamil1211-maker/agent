import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { parseReply, mailboxConfig, pollMailbox, type MailboxSource } from '../src/mail/replies.js';
import migration from '../src/db/migrations/004-mailbox.js';
import { createImapSource } from '../src/mail/imap.js';
import type { ImapFlow } from 'imapflow';

const mime = Buffer.from('From: Researcher <researcher@example.invalid>\r\nTo: staff@example.invalid\r\nMessage-ID: <reply@example.invalid>\r\nIn-Reply-To: <outgoing@example.invalid>\r\nReferences: <earlier@example.invalid> <outgoing@example.invalid>\r\nSubject: =?UTF-8?B?UmU6IFJlc2VhcmNo?=\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nPlease UNSUBSCRIBE');
const received = '2026-12-07T10:00:00.000Z';

describe('read-only mailbox boundary', () => {
  it('requests verified TLS, read-only selection, UID fetches and a bounded body', async () => {
    const calls: unknown[] = [];
    const fake = {
      on() {}, async connect() {}, close() {},
      mailbox: { uidValidity: 123n, uidNext: 3 },
      async getMailboxLock(path: string, options: unknown) { calls.push([path, options]); return { release() {} }; },
      async *fetch(range: string, query: unknown, options: unknown) { calls.push([range, query, options]); yield { uid: 2, size: 123, internalDate: new Date(received) }; },
      async fetchOne(uid: string, query: unknown, options: unknown) { calls.push([uid, query, options]); return { source: mime }; },
    };
    const config = mailboxConfig({ MAILBOX_ENABLED: 'true', IMAP_HOST: 'mail.example.invalid', MAILBOX_USER: 'staff', MAILBOX_PASS: 'fixture', MAILBOX_START_UID: 1 })!;
    const source = createImapSource(config, (options) => { calls.push(options); return fake as unknown as ImapFlow; });
    try {
      expect(await source.open()).toEqual({ uidValidity: '123', uidNext: 3 });
      expect(await source.list(2, 2)).toEqual([{ uid: 2, size: 123, receivedAt: received }]);
      expect(await source.read(2)).toEqual(mime);
    } finally { await source.close(); }
    expect(calls[0]).toMatchObject({ secure: true, tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }, logger: false });
    expect(calls[1]).toEqual(['INBOX', { readOnly: true }]);
    expect(calls[2]).toEqual(['2:2', { uid: true, size: true, internalDate: true }, { uid: true }]);
    expect(calls[3]).toEqual(['2', { source: { start: 0, maxLength: 1048577 } }, { uid: true }]);
  });
  it('decodes MIME and preserves exact message references for CRM linkage', async () => {
    expect(await parseReply(mime, 'fallback', received)).toEqual({ messageId: '<reply@example.invalid>',
      inReplyTo: ['<outgoing@example.invalid>', '<earlier@example.invalid>'], from: 'researcher@example.invalid',
      subject: 'Re: Research', text: 'Please UNSUBSCRIBE', receivedAt: received });
  });
  it('extracts Arabic HTML as text without passing executable markup to CRM', async () => {
    const raw = Buffer.from('From: researcher@example.invalid\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>لا تتواصل</p><script>alert(1)</script>');
    const reply = await parseReply(raw, 'uid-1', received);
    expect(reply.text).toContain('لا تتواصل');
    expect(reply.text).not.toContain('<script>');
    expect(reply.messageId).toBe('<uid-1@mailbox.invalid>');
    expect(reply.inReplyTo).toEqual([]);
  });
  it('refuses ambiguous senders and oversized messages instead of guessing identity', async () => {
    await expect(parseReply(Buffer.from('From: a@example.invalid, b@example.invalid\r\n\r\nHello'), 'uid-2', received)).rejects.toThrow('sender_ambiguous');
    await expect(parseReply(Buffer.alloc(1048577), 'uid-3', received)).rejects.toThrow('message_too_large');
  });
  it('is disabled by default and requires explicit credentials plus start UID', () => {
    expect(mailboxConfig({})).toBeNull();
    expect(() => mailboxConfig({ MAILBOX_ENABLED: 'true' })).toThrow();
    const config = mailboxConfig({ MAILBOX_ENABLED: 'true', IMAP_HOST: 'mail.example.invalid', MAILBOX_USER: 'staff@example.invalid', MAILBOX_PASS: 'fixture-only', MAILBOX_START_UID: '1' });
    expect(config).toMatchObject({ host: 'mail.example.invalid', port: 993, folder: 'INBOX', startUid: 1 });
    expect(() => mailboxConfig({ MAILBOX_ENABLED: 'true', IMAP_HOST: 'mail.example.invalid', MAILBOX_USER: 'staff@example.invalid', MAILBOX_PASS: 'fixture-only' })).toThrow();
  });
});

describe.skipIf(process.env.RUN_DB_TESTS !== '1')('durable IMAP handoff against PostgreSQL', () => {
  const schema = `test_mail_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: env.DATABASE_URL });
  const db = new pg.Pool({ connectionString: env.DATABASE_URL, options: `-c search_path=${schema}` });
  beforeAll(async () => {
    if (env.NODE_ENV === 'production') throw new Error('Local/test only');
    await admin.query(`CREATE SCHEMA ${schema}`); await db.query(migration.sql);
  });
  beforeEach(async () => { await db.query('TRUNCATE mailbox_cursors, mailbox_exceptions'); });
  afterAll(async () => { await db.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); });
  const config = { key: 'fixture-mailbox', startUid: 1 };
  const source = (validity = '100', size = mime.length): MailboxSource => ({
    async open() { return { uidValidity: validity, uidNext: 3 }; },
    async list(first, last) { return [1, 2].filter((uid) => uid >= first && uid <= last).map((uid) => ({ uid, size, receivedAt: received })); },
    async read() { return mime; }, async close() {},
  });
  const cursor = async () => (await db.query('SELECT * FROM mailbox_cursors')).rows[0];
  it('does not advance past an unacknowledged CRM reply and resumes after restart', async () => {
    const sent: string[] = [];
    await expect(pollMailbox(db, config, source(), async () => { throw new Error('CRM unavailable'); })).rejects.toThrow();
    expect((await cursor()).last_uid).toBe('0')
    await pollMailbox(db, config, source(), async (reply) => { sent.push(reply.messageId); return { leadId: '123', kind: 'reply' }; });
    expect((await cursor()).last_uid).toBe('2')
    await pollMailbox(db, config, source(), async () => { throw new Error('Already checkpointed messages must not replay'); });
    expect(sent).toEqual(['<reply@example.invalid>', '<reply@example.invalid>']);
  });
  it('serializes competing pollers and refuses a UIDVALIDITY reset', async () => {
    let handedOff = 0;
    const deliver = async () => { handedOff++; await new Promise((r) => setTimeout(r, 20)); return { leadId: '123', kind: 'reply' }; };
    await Promise.all([pollMailbox(db, config, source(), deliver), pollMailbox(db, config, source(), deliver)]);
    expect(handedOff).toBe(2);
    await expect(pollMailbox(db, config, source('101'), deliver)).rejects.toThrow('uid_validity_changed');
    expect(handedOff).toBe(2);
    expect((await cursor()).status).toBe('blocked');
  });
  it('quarantines oversized messages without fetching their bodies or losing later progress', async () => {
    const inbox = source('100', 2000000);
    inbox.read = async () => { throw new Error('Oversized body must not be fetched'); };
    await pollMailbox(db, config, inbox, async () => { throw new Error('No valid reply'); });
    expect((await db.query('SELECT reason FROM mailbox_exceptions')).rows).toEqual([{ reason: 'message_too_large' }, { reason: 'message_too_large' }]);
    expect((await cursor()).last_uid).toBe('2')
  });
  it('requires a valid CRM acknowledgment before advancing the cursor', async () => {
    await expect(pollMailbox(db, config, source(), async () => ({ ok: true }))).rejects.toThrow();
    expect((await cursor()).last_uid).toBe('0')
  });
});
