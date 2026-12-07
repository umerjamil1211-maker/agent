/**
 * Harness process A: run a lead through the graph until it parks at the
 * approval gate, then exit. Nothing is held in memory — the next process has to
 * pick the run up purely from the Postgres checkpoint.
 *
 *   pnpm exec tsx tools/e2e-park.ts <eventId>
 */
import { setCrmClient, startLeadRun } from '../src/agents/runtime.js';
import { pool } from '../src/db/pool.js';
import { createFakeCrm } from './e2e-fake-crm.js';

const eventId = process.argv[2] ?? `e2e-${Date.now()}`;

// A realistic payload shaped straight from publication_crm.leads columns.
const event = {
  eventId,
  eventType: 'lead.eligible' as const,
  occurredAt: new Date().toISOString(),
  lead: {
    id: '900101',
    name: 'Process Restart Test',
    email: 'restart@test.example',
    country: 'PK',
    area_of_research: 'Renewable energy storage',
    type_of_research: 'Experimental',
    target_journal: 'Applied Energy',
    target_quartile: 'Q1',
    lead_status: 'Follow up',
  },
};

setCrmClient(createFakeCrm());

const { status } = await startLeadRun(event);
console.log(`PARKED event=${eventId} status=${status}`);

await pool.end();
