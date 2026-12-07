/**
 * Harness process B: a brand new process that knows nothing except the event id.
 * It resumes the parked run from the Postgres checkpoint and reports whether a
 * send happened.
 *
 *   pnpm exec tsx tools/e2e-resume.ts <eventId> [approved|rejected]
 *
 * Run it twice to prove the second invocation does not send again.
 */
import { setCrmClient, resumeLeadRun } from '../src/agents/runtime.js';
import { pool } from '../src/db/pool.js';
import { countSends, createFakeCrm } from './e2e-fake-crm.js';

const eventId = process.argv[2];
const decision = (process.argv[3] ?? 'approved') === 'rejected' ? 'rejected' : 'approved';

if (!eventId) {
  console.error('usage: tsx tools/e2e-resume.ts <eventId> [approved|rejected]');
  process.exit(2);
}

setCrmClient(createFakeCrm());

const sendsBefore = countSends();

const { status } = await resumeLeadRun(eventId, {
  decision,
  by: 'e2e-harness',
  at: new Date().toISOString(),
});

const sendsAfter = countSends();

const row = await pool.query(
  `SELECT status, verdict, approved_by, mail_sent_record_id, notes
     FROM runs WHERE event_id = $1`,
  [eventId],
);

console.log(
  JSON.stringify(
    {
      eventId,
      decision,
      status,
      sendsThisProcess: sendsAfter - sendsBefore,
      sendsTotal: sendsAfter,
      run: row.rows[0] ?? null,
    },
    null,
    2,
  ),
);

await pool.end();
