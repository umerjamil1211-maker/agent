import type { Migration } from '../migrate.js';
export default {
  id: '004',
  sql: `
    CREATE TABLE mailbox_cursors (
      mailbox_key TEXT PRIMARY KEY,
      uid_validity TEXT NOT NULL,
      last_uid BIGINT NOT NULL CHECK (last_uid >= 0),
      status TEXT NOT NULL DEFAULT 'ready',
      last_error TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE mailbox_exceptions (
      mailbox_key TEXT NOT NULL,
      uid_validity TEXT NOT NULL,
      uid BIGINT NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (mailbox_key, uid_validity, uid)
    );
  `,
} satisfies Migration;
