import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CrmClient } from '../src/crm/client.js';

/**
 * Stand-in for the Laravel CRM used by the local end-to-end harness, until the
 * /api/agent/* routes exist.
 *
 * The outbox is a file, not memory, so two separate node processes can be shown
 * to produce exactly one send. That is the property under test.
 */
export const OUTBOX_FILE = resolve(import.meta.dirname, 'e2e-outbox.log');

export function createFakeCrm(): CrmClient {
  return {
    async getLead(leadId) {
      return { id: leadId };
    },

    async updateStatus(leadId, input) {
      appendFileSync(
        OUTBOX_FILE,
        `STATUS\t${leadId}\t${input.status}\t${input.idempotencyKey}\n`,
      );
      return { lead_status_id: 1 };
    },

    async flagForHuman(leadId, input) {
      appendFileSync(OUTBOX_FILE, `FLAG\t${leadId}\t${input.reason}\t${input.idempotencyKey}\n`);
      return { queued_for: 'human' };
    },

    async claimSend(leadId, input) {
      appendFileSync(OUTBOX_FILE, `SEND\t${leadId}\t${input.idempotencyKey}\n`);
      // A real CRM hands back a fresh lead_status row id per message. Reusing one
      // number would collide with runs_mail_sent_record_id_key, which exists
      // precisely to prove two runs cannot claim the same send.
      return { mail_sent_config_id: 7, mail_sent_record_id: 4211 + countSends(), already_sent: false };
    },

    async findSendByClaim() {
      return null;
    },
  };
}

export function countSends(): number {
  if (!existsSync(OUTBOX_FILE)) return 0;
  return readFileSync(OUTBOX_FILE, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('SEND\t')).length;
}
