import { Queue, Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { logger } from '../lib/logger.js';
import type { createWorkflowClient } from '../crm/workflow.js';
import type { WorkflowStore } from './store.js';
import type { createWorkflowRuntime } from './runtime.js';

export async function createWorkflowWorker(options: {
  store: WorkflowStore; runtime: ReturnType<typeof createWorkflowRuntime>;
  crm?: Pick<ReturnType<typeof createWorkflowClient>, 'pendingDecisions' | 'lookup'>;
  queueName?: string;
}) {
  const { store, runtime, crm } = options;
  const name = options.queueName ?? 'main-agent-workflow';
  const queue = new Queue<{ taskId: string }>(name, { connection: redisConnection(),
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: { age: 3600, count: 500 } } });
  const worker = new Worker<{ taskId: string }>(name, (job) => store.execute(job.data.taskId, runtime.handle),
    { connection: redisConnection(), concurrency: 3, autorun: false });
  worker.on('error', () => logger.error('workflow worker connection error'));
  worker.on('failed', (job) => logger.error({ jobId: job?.id }, 'workflow wake-up failed; durable task retained'));
  queue.on('error', () => logger.error('workflow queue connection error'));
  await worker.waitUntilReady();
  void worker.run().catch(() => logger.error('workflow worker stopped unexpectedly'));
  return {
    async tick() {
      const pending = await store.pending();
      for (const task of pending) {
        // Re-dispatch until PostgreSQL records completion, including after Redis loss.
        await queue.add('workflow', { taskId: task.id }, { jobId: `${task.id}-${Math.floor(Date.now() / 30000)}` });
      }
      if (!crm) return;
      const waiting = (await store.db.query("SELECT event_id FROM workflow_runs WHERE status='awaiting_approval' ORDER BY updated_at LIMIT 200")).rows as Array<{ event_id: string }>;
      if (waiting.length) {
        const keys = waiting.map((r) => r.event_id);
        const result = await crm.pendingDecisions(keys);
        for (const decision of result.decisions) {
          if (keys.includes(decision.key)) await store.enqueueReview(decision.key, decision);
        }
        // Rotate polling fairly even when none of this page has a decision yet.
        await store.db.query('UPDATE workflow_runs SET updated_at=now() WHERE event_id=ANY($1::text[])', [keys]);
      }
      const unknown = (await store.db.query("SELECT event_id FROM workflow_runs WHERE status='delivery_unknown' ORDER BY updated_at LIMIT 20")).rows as Array<{ event_id: string }>;
      for (const run of unknown) {
        const result = await crm.lookup(run.event_id);
        const status = result.state === 'sent' || result.state === 'test_sent' ? result.state : 'delivery_unknown';
        await store.db.query("UPDATE workflow_runs SET status=$2,updated_at=now() WHERE event_id=$1 AND status='delivery_unknown'", [run.event_id, status]);
      }
    },
    async close() { await worker.close(); await queue.close(); },
  };
}
