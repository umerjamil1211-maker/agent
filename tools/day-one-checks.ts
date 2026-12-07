/**
 * Day-one acceptance checks for the Phase 1 foundation.
 *
 * Exercises the running API over HTTP against live Postgres and Redis, then
 * inspects the queue directly. Run with: pnpm exec tsx tools/day-one-checks.ts
 *
 * Requires the API server (pnpm dev) to be running and NO worker, so that
 * enqueued jobs stay in the queue and are countable.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { env } from '../src/config/env.js';
import { redisConnection } from '../src/queues/redis.js';
import { LEAD_QUEUE_NAME, leadQueue } from '../src/queues/queues.js';
import { pool } from '../src/db/pool.js';

const BASE = `http://${env.HOST}:${env.PORT}`;

let failures = 0;

function check(name: string, pass: boolean, detail: string): void {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  —  ${detail}`);
  if (!pass) failures += 1;
}

async function postEvent(body: string, sign = true): Promise<{ status: number; json: unknown }> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (sign) {
    headers['x-macwill-signature'] = createHmac('sha256', env.CRM_EVENT_SECRET).update(`${timestamp}.${body}`).digest('hex');
    headers['x-macwill-timestamp'] = timestamp;
  }
  const res = await fetch(`${BASE}/events/lead`, { method: 'POST', headers, body });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function queueCounts(): Promise<number> {
  const queue = new Queue(LEAD_QUEUE_NAME, { connection: redisConnection() });
  try {
    const counts = await queue.getJobCounts('waiting', 'delayed', 'active', 'completed', 'failed');
    return (counts.waiting ?? 0) + (counts.delayed ?? 0) + (counts.active ?? 0) + (counts.completed ?? 0) + (counts.failed ?? 0);
  } finally {
    await queue.close();
  }
}

// 1. health
const health = await fetch(`${BASE}/health`);
const healthBody = (await health.json()) as Record<string, unknown>;
check('health endpoint', health.status === 200, `HTTP ${health.status} ${JSON.stringify(healthBody)}`);

// 2. tampered / missing signature is rejected before anything is stored
const unsigned = await postEvent(JSON.stringify({ eventId: `no-sig-${randomUUID()}` }), false);
check('unsigned request rejected', unsigned.status === 401, `HTTP ${unsigned.status} ${JSON.stringify(unsigned.json)}`);

// 3. schema violation is rejected before anything is queued
const beforeBad = await queueCounts();
const missingLeadId = await postEvent(
  JSON.stringify({
    eventId: `bad-${randomUUID()}`,
    eventType: 'lead.eligible',
    occurredAt: new Date().toISOString(),
    lead: { name: 'No Id', institution: 'X', country: 'PK' },
  }),
);
const afterBad = await queueCounts();
check('event without lead id rejected', missingLeadId.status === 400, `HTTP ${missingLeadId.status} ${JSON.stringify(missingLeadId.json)}`);
check('nothing queued for rejected event', afterBad === beforeBad, `queue ${beforeBad} -> ${afterBad}`);

// 4. one valid event, delivered twice, produces exactly one job
const eventId = `e2e-${randomUUID()}`;
const leadPayload = {
  eventId,
  eventType: 'lead.eligible',
  occurredAt: new Date().toISOString(),
  lead: { id: '900001', name: 'Day One Check', institution: 'Test University', country: 'PK', email: 'dayone@example.test' },
};
const body = JSON.stringify(leadPayload);

const beforeFirst = await queueCounts();
const first = await postEvent(body);
const afterFirst = await queueCounts();
check('first delivery accepted', first.status === 202, `HTTP ${first.status} ${JSON.stringify(first.json)}`);
check('first delivery queued one job', afterFirst === beforeFirst + 1, `queue ${beforeFirst} -> ${afterFirst}`);

const second = await postEvent(body);
const afterSecond = await queueCounts();
check('duplicate delivery flagged', second.status === 200, `HTTP ${second.status} ${JSON.stringify(second.json)}`);
check('duplicate did not enqueue', afterSecond === afterFirst, `queue ${afterFirst} -> ${afterSecond}`);

// 5. the dedupe row really is in Postgres
const rows = await pool.query('SELECT event_id FROM processed_events WHERE event_id = $1', [eventId]);
check('processed_events holds one row', rows.rowCount === 1, `rowCount ${rows.rowCount}`);

// Importing the queue name also constructs the module-level `leadQueue`, whose
// Redis connection would otherwise hold the event loop open forever now that we
// let it drain instead of calling exit(). Nothing here adds jobs through it.
await leadQueue.close();
await pool.end();
console.log(failures === 0 ? '\nALL DAY-ONE CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
// exit() here abandoned fetch's still-open keep-alive sockets, which on Windows
// aborts with 0xC0000409 and reports failure even when every check passed.
// The pool is already closed above, so letting the loop drain exits cleanly.
process.exitCode = failures === 0 ? 0 : 1;
