import { ImapFlow, type ImapFlowOptions, type MailboxLockObject } from 'imapflow';
import type { MailboxConfig, MailboxSource } from './replies.js';

export function createImapSource(config: MailboxConfig,
  factory: (options: ImapFlowOptions) => ImapFlow = (options) => new ImapFlow(options)): MailboxSource {
  const client = factory({ host: config.host, port: config.port, secure: true,
    auth: { user: config.user, pass: config.password }, tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    logger: false, disableAutoIdle: true, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 });
  let lock: MailboxLockObject | undefined;
  let failed = false;
  client.on('error', () => { failed = true; });
  const healthy = () => { if (failed) throw new Error('imap_unavailable'); };
  return {
    async open() {
      await client.connect();
      lock = await client.getMailboxLock(config.folder, { readOnly: true });
      if (!client.mailbox) throw new Error('imap_mailbox_missing');
      return { uidValidity: String(client.mailbox.uidValidity), uidNext: client.mailbox.uidNext };
    },
    async list(first, last) {
      healthy();
      const messages = [];
      // Finish FETCH before issuing another IMAP command; nested fetches deadlock.
      for await (const message of client.fetch(`${first}:${last}`, { uid: true, size: true, internalDate: true }, { uid: true })) {
        if (!Number.isFinite(message.size) || !message.internalDate) throw new Error('imap_metadata_missing');
        messages.push({ uid: message.uid, size: message.size!, receivedAt: new Date(message.internalDate).toISOString() });
      }
      healthy();
      return messages;
    },
    async read(uid) {
      healthy();
      const message = await client.fetchOne(String(uid), { source: { start: 0, maxLength: 1048577 } }, { uid: true });
      if (!message || !message.source) throw new Error('imap_message_unavailable');
      return message.source;
    },
    async close() { lock?.release(); lock = undefined; client.close(); },
  };
}
