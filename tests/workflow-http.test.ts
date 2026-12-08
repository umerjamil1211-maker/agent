import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import pg from 'pg';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import initial from '../src/db/migrations/001-init.js';
import workflowMigration from '../src/db/migrations/003-workflow.js';
import mailboxMigration from '../src/db/migrations/004-mailbox.js';
import { WorkflowStore } from '../src/workflow/store.js';
import { createWorkflowRuntime } from '../src/workflow/runtime.js';
import { createWorkflowWorker } from '../src/workflow/worker-system.js';
import { createWorkflowClient } from '../src/crm/workflow.js';
import { candidateSchema, type CompanyPolicy, type DraftRecord } from '../src/agents/contracts.js';
import { pollMailbox } from '../src/mail/replies.js';
import { followupEventSchema } from '../src/schemas/lead-event.js';

// Opt-in only. Real Laravel/MySQL, PostgreSQL checkpoints and Redis; fixture research/AI.
// The isolated PHP router forces reserved-recipient local capture on every request.
describe.skipIf(process.env.RUN_CRM_TESTS !== '1')('queued workflow across the real Laravel HTTP boundary', () => {
  it.each(['due', 'reply', 'pending-reply', 'rejected'] as const)('runs four specialists, restarts at review and handles a follow-up: %s', async (outcome) => {
    if (env.NODE_ENV === 'production') throw new Error('Local/test CRM only');
    const suffix = randomBytes(16).toString('hex');
    const run = `http-test-${suffix}`;
    const schema = `test_http_${suffix}`;
    const token = randomBytes(32).toString('hex');
    const admin = new pg.Pool({ connectionString: env.DATABASE_URL });
    const db = new pg.Pool({ connectionString: env.DATABASE_URL, options: `-c search_path=${schema}` });
    const store = new WorkflowStore(db);
    let php: ChildProcess | undefined;
    let system: Awaited<ReturnType<typeof createWorkflowWorker>> | undefined;
    let base = '';
    let created = false;
    let serverErrors = '';
    let ready = false;
    let startupFailure = '';
    let clock = new Date().toISOString();
    interface Inspection { messages: number; claims: number; mime: string; control: { opted_out: boolean }; handoffs: number; followupStatus: string; }
    const fixtureFetch: typeof fetch = async (url, options = {}) => {
      const response = await fetch(url, { ...options, headers: { ...options.headers, 'x-contract-token': token, 'x-contract-now': clock }, signal: AbortSignal.timeout(20000) });
      if (!response.ok && response.status !== 401) throw new Error(`Contract HTTP ${response.status}: ${await response.text()}`);
      return response;
    };
    async function fixture<T = Record<string, unknown>>(path: string, body?: unknown): Promise<T> {
      const response = await fixtureFetch(`${base}/__contract/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!response.ok) throw new Error(`Fixture ${path} failed (${response.status}): ${await response.text()}`);
      return await response.json() as T;
    }
    async function waitStatus(status: string, key = run) {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const row = (await db.query('SELECT status,last_error FROM workflow_runs WHERE event_id=$1', [key])).rows[0];
        if (row?.status === status) return;
        if (row?.last_error && row.status !== 'scheduled') throw new Error(`Workflow stopped: ${row.status}/${row.last_error}`);
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`Workflow did not reach ${status}`);
    }
    try {
      await admin.query(`CREATE SCHEMA ${schema}`); created = true;
      for (const migration of [initial, workflowMigration, mailboxMigration]) await db.query(migration.sql);
      const saver = new PostgresSaver(db, undefined, { schema }); await saver.setup();
      const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
      const port = (probe.address() as { port: number }).port; await new Promise<void>((r) => probe.close(() => r()));
      base = `http://127.0.0.1:${port}`;
      // Laravel also reads DATABASE_URL; never leak the automation PostgreSQL URL into its MySQL config.
      const phpEnvironment = { ...process.env }; delete phpEnvironment.DATABASE_URL;
      php = spawn(process.env.PHP_BINARY ?? 'C:/wamp64/bin/php/php8.0.30/php.exe', ['-d', 'display_errors=0', '-S', `127.0.0.1:${port}`, resolve('tools/workflow-http-router.php')], {
        cwd: resolve('.'), env: { ...phpEnvironment, APP_ENV: 'testing', MACWILL_CONTRACT_TOKEN: token, MACWILL_CONTRACT_RUN: run, MACWILL_EVENT_SECRET: env.CRM_EVENT_SECRET }, stdio: ['ignore', 'ignore', 'pipe'],
      });
      php.stderr?.on('data', (data: Buffer) => { serverErrors = (serverErrors + data.toString()).slice(-5000); });
      let spawnError = false; php.on('error', () => { spawnError = true; });
      for (let n = 0; n < 100; n++) {
        if (spawnError) throw new Error('PHP test server could not start');
        try { ready = (await fixture('ready')).ready === true; } catch (error) { startupFailure = String(error).slice(0, 1000); }
        if (ready) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!ready) throw new Error(`PHP fixture startup failed: ${startupFailure}; ${serverErrors.slice(-500)}`);
      const crm = createWorkflowClient({ baseUrl: base, fetchImpl: fixtureFetch });
      const unauthorized = await fixtureFetch(`${base}/api/agent/workflow/decisions`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: '{"keys":[]}' });
      expect(unauthorized.status).toBe(401);
      const { leadId } = await fixture<{ leadId: string }>('seed', {});
      const candidate = candidateSchema.parse({ identityKey: run, name: run, country: 'AE', institution: 'Fixture University', role: 'Researcher',
        profileUrl: 'https://example.invalid/faculty', authorIds: ['https://openalex.org/A1'], identityUncertain: false,
        contacts: [{ kind: 'email', value: `${run}@example.invalid`, source: 'https://example.invalid/faculty', observedAt: new Date().toISOString() }],
        language: 'en', languageSource: 'https://example.invalid/faculty', publications: [{ id: 'W1', title: 'Fixture solar research', year: 2026, url: 'https://openalex.org/W1', source: 'openalex' }], missing: [], sources: [] });
      const policy: CompanyPolicy = { approved: true, countries: ['AE'], minimumScore: 3, services: [{ id: 'editing', description: 'Fixture editing' }], signature: 'Fixture only' };
      const calls: string[] = [];
      const runtime = () => createWorkflowRuntime(store, { discover: async () => [], dependencies: async () => ({ policy,
        checkpointer: new PostgresSaver(db, undefined, { schema }),
        crm: { ...crm, saveProfile: async (input) => { calls.push('qualification'); return crm.saveProfile(input); } },
        researcher: async () => { calls.push('research'); return candidate; },
        analyst: async () => { calls.push('analysis'); return { analysis: { summary: 'Fixture solar research', publicationId: 'W1', service: 'editing', reason: 'Possible fit only', weakEvidence: false, identityMismatch: false, interestConfirmed: false }, usage: { model: 'fixture', inputTokens: 1, outputTokens: 1 } }; },
        outreach: async () => { calls.push('outreach'); return { draft: { recipient: `${run}@example.invalid`, language: 'en', channel: 'email', subject: 'Fixture research', body: 'Source https://openalex.org/W1. May we help?', citedPublicationIds: ['W1'] }, usage: { model: 'fixture', inputTokens: 1, outputTokens: 1 } }; },
      }) });
      await store.enqueueSeed(run, { leadId }); await store.enqueueSeed(run, { leadId });
      system = await createWorkflowWorker({ store, runtime: runtime(), crm, queueName: schema });
      await system.tick(); await waitStatus('awaiting_approval');
      expect(calls).toEqual(['research', 'analysis', 'qualification', 'outreach']);
      expect((await fixture('inspect')).messages).toBe(0);
      await system.close(); system = undefined;
      await fixture('review', { action: 'approve', version: 1 });
      await fixture('review', { action: 'edit', version: 1, subject: 'Reviewed exact subject', body: 'Exact reviewer-approved test body.' });
      const edited = await crm.getDraft(run);
      expect(edited.status).toBe('pending'); expect(edited.version).toBe(2);
      await fixture('review', { action: 'approve', version: 2 });
      system = await createWorkflowWorker({ store, runtime: runtime(), crm, queueName: schema });
      await system.tick(); await system.tick(); await waitStatus('test_sent');
      const approved = await crm.getDraft(run);
      await crm.sendDraft({ key: run, version: approved.version, contentHash: approved.contentHash });
      const inspection = await fixture<Inspection>('inspect');
      expect(inspection.messages).toBe(1); expect(inspection.claims).toBe(1);
      expect(inspection.mime).toContain('Exact reviewer-approved test body.');
      expect(calls).toEqual(['research', 'analysis', 'qualification', 'outreach']);
      const dueAt = new Date(Date.parse(clock) + 86400000).toISOString();
      const event = followupEventSchema.parse(await fixture('followup', { dueAt }));
      await store.acceptFollowup(event); await store.acceptFollowup(event);
      await system.tick(); await waitStatus('awaiting_approval', event.eventId);
      const pending = await crm.getDraft(event.eventId); expect(pending.status).toBe('pending');
      expect(calls).toEqual(['research', 'analysis', 'qualification', 'outreach', 'outreach']);
      if (outcome === 'rejected') {
        await fixture('review', { key: event.eventId, action: 'reject', version: 1 });
        expect((await crm.pendingDecisions([event.eventId])).decisions).toMatchObject([{ decision: 'rejected' }]);
        await system.tick(); await system.tick(); await waitStatus('rejected', event.eventId);
        expect((await fixture('inspect')).messages).toBe(1);
        return;
      }
      let followup = pending;
      if (outcome !== 'pending-reply') {
        followup = await fixture<DraftRecord>('review', { key: event.eventId, action: 'approve', version: 1 });
        expect((await crm.pendingDecisions([event.eventId])).decisions).toHaveLength(0);
        // A decision delivered before the due date must remain a durable timed wait.
        await store.enqueueReview(event.eventId, { decision: 'approved', by: followup.approvedBy!, version: followup.version, contentHash: followup.contentHash });
        await system.tick(); await waitStatus('scheduled', event.eventId);
        expect((await fixture('inspect')).messages).toBe(1);
      }
      await system.close(); system = undefined;
      if (outcome === 'due') {
        clock = new Date(Date.parse(dueAt) + 1000).toISOString();
        await db.query('UPDATE workflow_tasks SET next_attempt_at=now() WHERE event_id=$1', [event.eventId]);
        system = await createWorkflowWorker({ store, runtime: runtime(), crm, queueName: schema });
        await system.tick(); await waitStatus('test_sent', event.eventId);
        expect(await fixture('inspect')).toMatchObject({ messages: 2, claims: 2, followupStatus: 'test_sent' });
        return;
      }
      const sent = await crm.lookup(run); expect(sent.state).toBe('test_sent');
      const replyText = outcome === 'pending-reply' ? 'Thanks, please share more details.' : 'Please UNSUBSCRIBE';
      const raw = Buffer.from(`From: ${run}@example.invalid\r\nMessage-ID: <reply-${suffix}@example.invalid>\r\nIn-Reply-To: ${sent.messageId}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${replyText}`);
      const source = () => ({ async open() { return { uidValidity: '123', uidNext: 2 }; }, async list() { return [{ uid: 1, size: raw.length, receivedAt: new Date().toISOString() }]; }, async read() { return raw; }, async close() {} });
      await pollMailbox(db, { key: run, startUid: 1 }, source(), crm.recordReply);
      await pollMailbox(db, { key: run, startUid: 1 }, source(), crm.recordReply);
      const final = await fixture<Inspection>('inspect');
      expect(Number(final.control.opted_out)).toBe(outcome === 'pending-reply' ? 0 : 1);
      expect(final.handoffs).toBe(1); expect(final.followupStatus).toBe('cancelled');
      if (outcome === 'pending-reply') {
        expect((await crm.pendingDecisions([event.eventId])).decisions).toMatchObject([{ decision: 'cancelled', by: null }]);
      }
      expect((await crm.sendDraft({ key: followup.key, version: followup.version, contentHash: followup.contentHash })).state).toBe('blocked');
      await db.query('UPDATE workflow_tasks SET next_attempt_at=now() WHERE event_id=$1', [event.eventId]);
      system = await createWorkflowWorker({ store, runtime: runtime(), crm, queueName: schema });
      await system.tick(); await system.tick(); await waitStatus('blocked', event.eventId);
      expect((await fixture('inspect')).messages).toBe(1);
    } finally {
      await system?.close();
      try {
        if (base && php && php.exitCode === null) {
          try { if (ready) await fixture('cleanup', {}); } finally { php.kill(); await once(php, 'exit'); }
        }
      } finally {
        await db.end(); if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
      }
    }
  }, 60000);
});
