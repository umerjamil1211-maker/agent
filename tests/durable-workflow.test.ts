import { randomUUID, createHmac } from 'node:crypto';
import { eventsRoutes } from '../src/api/routes/events.js';
import pg from 'pg';
import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import initial from '../src/db/migrations/001-init.js';
import migration from '../src/db/migrations/003-workflow.js';
import { WorkflowStore } from '../src/workflow/store.js';
import { ProviderError } from '../src/providers/http.js';
import { SendDeferred } from '../src/agents/main.js';
import { createWorkflowRuntime } from '../src/workflow/runtime.js';
import { MemorySaver } from '@langchain/langgraph';
import { candidateSchema } from '../src/agents/contracts.js';
import { createWorkflowWorker } from '../src/workflow/worker-system.js';
import Fastify from 'fastify';
import { workflowRoutes } from '../src/api/routes/workflow.js';

// Explicit opt-in: uses a disposable schema in the configured local database.
describe.skipIf(process.env.RUN_DB_TESTS !== '1')('durable workflow inbox against PostgreSQL', () => {
  const schema = `test_workflow_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: env.DATABASE_URL });
  const db = new pg.Pool({ connectionString: env.DATABASE_URL, options: `-c search_path=${schema}` });
  const store = new WorkflowStore(db);
  beforeAll(async () => {
    if (env.NODE_ENV === 'production') throw new Error('Integration fixtures forbidden in production');
    await admin.query(`CREATE SCHEMA ${schema}`);
    await db.query(initial.sql);
    await db.query(migration.sql);
  });
  beforeEach(async () => { await db.query('TRUNCATE workflow_tasks, workflow_runs, processed_events, workflow_budgets, workflow_usage'); });
  afterAll(async () => { await db.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); });
  const event = (id: string) => ({ eventId: id, eventType: 'lead.eligible' as const, occurredAt: new Date().toISOString(), lead: { id: '123', name: 'Reserved test researcher' } });

  it('durably accepts a lead without Redis and atomically deduplicates concurrent deliveries', async () => {
    const results = await Promise.all([store.acceptLead(event('one')), store.acceptLead(event('one'))]);
    expect(results.filter((r) => r.accepted)).toHaveLength(1);
    const tasks = await store.pending();
    expect(tasks).toHaveLength(1);
    expect((await db.query('SELECT status FROM workflow_runs')).rows).toEqual([{ status: 'queued' }]);
  });
  it('authenticates and deduplicates a staff follow-up event with its schedule intact', async () => {
    const app = Fastify();
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
      request.rawBody = String(body); done(null, JSON.parse(String(body)));
    });
    await app.register(eventsRoutes, { store });
    const eventId = `followup-${'a'.repeat(64)}`;
    const body = JSON.stringify({ eventId, eventType: 'followup.requested', occurredAt: '2026-12-07T00:00:00Z', leadId: '123', parentKey: 'intro', dueAt: '2027-01-01T09:00:00+00:00' });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers = { 'content-type': 'application/json', 'x-macwill-timestamp': timestamp, 'x-macwill-signature': createHmac('sha256', env.CRM_EVENT_SECRET).update(`${timestamp}.${body}`).digest('hex') };
    try {
      expect((await app.inject({ method: 'POST', url: '/events/followup', headers: { 'content-type': 'application/json' }, payload: body })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/events/followup', headers, payload: body })).statusCode).toBe(202);
      expect((await app.inject({ method: 'POST', url: '/events/followup', headers, payload: body })).statusCode).toBe(200);
      expect((await db.query('SELECT event_id,seed FROM workflow_runs')).rows).toEqual([{ event_id: eventId, seed: { leadId: '123', followup: { parentKey: 'intro', dueAt: '2027-01-01T09:00:00+00:00' } } }]);
      expect(await store.pending()).toHaveLength(1);
    } finally { await app.close(); }
  });
  it('serializes two workers and completes an accepted task only once', async () => {
    const { taskId } = await store.acceptLead(event('two'));
    let executed = 0;
    const process = async () => { executed++; await new Promise((r) => setTimeout(r, 30)); };
    await Promise.all([store.execute(taskId, process), store.execute(taskId, process)]);
    await store.execute(taskId, process);
    expect(executed).toBe(1);
    expect((await db.query('SELECT status, attempts FROM workflow_tasks WHERE id=$1', [taskId])).rows[0]).toEqual({ status: 'done', attempts: 1 });
  });
  it('keeps a transient failure recoverable and exposes exhausted retries', async () => {
    const { taskId } = await store.acceptLead(event('three'));
    await store.execute(taskId, async () => { throw new Error('private provider payload must not be stored'); });
    let row = (await db.query('SELECT * FROM workflow_tasks WHERE id=$1', [taskId])).rows[0];
    expect(row.status).toBe('pending');
    expect(row.last_error).not.toContain('private provider');
    await db.query("UPDATE workflow_tasks SET attempts=4, next_attempt_at=now() WHERE id=$1", [taskId]);
    await store.execute(taskId, async () => { throw new Error('unavailable'); });
    row = (await db.query('SELECT * FROM workflow_tasks WHERE id=$1', [taskId])).rows[0];
    expect(row.status).toBe('failed');
    expect((await db.query('SELECT status FROM workflow_runs WHERE event_id=$1', [row.event_id])).rows[0].status).toBe('failed');
  });
  it('persists time-gated sends without exhausting failure retries or waking early', async () => {
    const { taskId } = await store.acceptLead(event('scheduled'));
    const retryAt = new Date(Date.now() + 3600000).toISOString();
    for (let n = 0; n < 7; n++) {
      await db.query('UPDATE workflow_tasks SET next_attempt_at=now() WHERE id=$1', [taskId]);
      await store.execute(taskId, async () => { throw new SendDeferred('quiet_hours', retryAt); });
    }
    const row = (await db.query('SELECT * FROM workflow_tasks WHERE id=$1', [taskId])).rows[0];
    expect(row.status).toBe('pending'); expect(row.attempts).toBe(0);
    expect(row.next_attempt_at.toISOString()).toBe(retryAt);
    expect(await store.pending()).toEqual([]);
    expect((await db.query('SELECT status FROM workflow_runs')).rows[0].status).toBe('scheduled');
    await db.query('UPDATE workflow_tasks SET next_attempt_at=now() WHERE id=$1', [taskId]);
    await store.execute(taskId, async () => {});
    expect((await db.query('SELECT status FROM workflow_tasks')).rows[0].status).toBe('done');
  });
  it('recovers a task left unacknowledged by a prior worker', async () => {
    const { taskId } = await store.acceptLead(event('four'));
    // Simulate a process that counted its attempt and then died before completion.
    await db.query('UPDATE workflow_tasks SET attempts=1 WHERE id=$1', [taskId]);
    const recovered: string[] = [];
    await store.execute(taskId, async (task) => { recovered.push(task.id); });
    expect(recovered).toEqual([taskId]);
  });
  it('dispatches discovery children durably and records the Main Agent outcome', async () => {
    const policy = { approved: false, countries: ['AE'], minimumScore: 3, services: [{ id: 'editing', description: 'Editing' }], signature: 'Test' };
    const candidate = candidateSchema.parse({ identityKey: 'openalex:A1', name: 'Test researcher', role: null, institution: null, country: 'AE', profileUrl: null, authorIds: [], contacts: [], language: null, languageSource: null, identityUncertain: true, publications: [], sources: [], missing: ['identity'] });
    let researched = 0;
    const runtime = createWorkflowRuntime(store, {
      discover: async () => [{ authorId: 'A1' }, { authorId: 'A2' }],
      dependencies: async () => ({ policy, checkpointer: new MemorySaver(),
        researcher: async () => { researched++; return candidate; },
        analyst: async () => { throw new Error('No paid analysis for ambiguous evidence'); },
        outreach: async () => { throw new Error('No outreach for ambiguous evidence'); },
        crm: { saveProfile: async () => ({ leadId: '123', eligible: false, reason: 'identity_review_required' }),
          saveDraft: async () => { throw new Error('No draft expected'); }, getDraft: async () => { throw new Error('No draft expected'); },
          sendDraft: async () => { throw new Error('No send expected'); } },
      }),
    });
    const batch = await store.enqueueDiscovery({ requestId: 'batch-1', discipline: 'Energy', countries: ['AE'], limit: 2 });
    await store.execute(batch.taskId, runtime.handle);
    await store.execute(batch.taskId, runtime.handle);
    const children = (await db.query("SELECT id FROM workflow_tasks WHERE kind='lead' AND payload->>'authorId' IS NOT NULL")).rows;
    expect(children).toHaveLength(2);
    const system = await createWorkflowWorker({ store, runtime, queueName: schema });
    try {
      await system.tick();
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const remaining = await db.query("SELECT id FROM workflow_tasks WHERE kind='lead' AND payload->>'authorId' IS NOT NULL AND status<>'done'");
        if (!remaining.rowCount) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally { await system.close(); }
    expect(researched).toBe(2);
    expect((await db.query("SELECT status FROM workflow_runs WHERE seed->>'authorId' IS NOT NULL")).rows).toEqual([{ status: 'needs_review' }, { status: 'needs_review' }]);
  });
  it('accepts authenticated discovery through the API and lists the durable task', async () => {
    const original = env.APPROVAL_API_TOKEN;
    env.APPROVAL_API_TOKEN = 'local-test-operator-token';
    const app = Fastify();
    await app.register(workflowRoutes, { store });
    const headers = { authorization: `Bearer ${env.APPROVAL_API_TOKEN}` };
    try {
      expect((await app.inject({ method: 'POST', url: '/workflow/discover', payload: {} })).statusCode).toBe(401);
      const response = await app.inject({ method: 'POST', url: '/workflow/discover', headers, payload: { requestId: 'api-test', discipline: 'Energy', countries: ['AE'], limit: 2 } });
      expect(response.statusCode).toBe(202);
      const tasks = await app.inject({ url: '/workflow/tasks', headers });
      expect(tasks.json().tasks[0].id).toBe(response.json().taskId);
    } finally { env.APPROVAL_API_TOKEN = original; await app.close(); }
  });
  it('atomically enforces a shared budget across concurrent reservations', async () => {
    const results = await Promise.allSettled([store.reserve('test-ai', 7, 10), store.reserve('test-ai', 7, 10)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });
  it('releases an unused reservation so a retried call does not double-charge the daily budget', async () => {
    await store.reserve('settle-ai', 40000, 100000);
    await store.release('settle-ai', 39000);
    await expect(store.reserve('settle-ai', 60000, 100000)).resolves.toBeUndefined();
    const row = (await db.query("SELECT reserved FROM workflow_budgets WHERE bucket='settle-ai'")).rows[0];
    expect(Number(row.reserved)).toBe(61000);
    await store.release('settle-ai', 90000);
    const floored = (await db.query("SELECT reserved FROM workflow_budgets WHERE bucket='settle-ai'")).rows[0];
    expect(Number(floored.reserved)).toBe(0);
  });
  it('stores a safe provider detail, never the failure message', async () => {
    // The generic reason made three provider 404s undiagnosable from the dashboard.
    const { taskId } = await store.acceptLead(event('detail'));
    await store.execute(taskId, async () => { throw new ProviderError('crossref', 404); });
    const row = (await db.query('SELECT last_error FROM workflow_tasks WHERE id=$1', [taskId])).rows[0];
    expect(row.last_error).toBe('dependency_or_validation_error(crossref:404)');
    expect(row.last_error).not.toContain('failed');
  });
});
