import { Worker } from 'bullmq';
import { LEAD_QUEUE_NAME, type LeadJobData } from './queues.js';
import { redisConnection } from './redis.js';
import { pool } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { failRun, markDeliveryUnknown, prepareAgentRuntime, startLeadRun } from '../agents/runtime.js';
import { DeliveryUnknownError } from '../crm/client.js';

/**
 * Each job runs the graph until it either finishes or parks at the approval
 * gate. Parking completes the job: the continuation lives in the Postgres
 * checkpoint, not in this process, so a run can wait for a reviewer for days
 * without occupying a worker slot.
 *
 * Concurrency is bounded because the CRM runs with QUEUE_CONNECTION=sync —
 * every call we make executes inside a PHP request.
 */
const CONCURRENCY = 3;

const worker = new Worker<LeadJobData>(
  LEAD_QUEUE_NAME,
  async (job) => {
    const { eventId, occurredAt, lead } = job.data;
    logger.info({ jobId: job.id, eventId, leadId: lead.id }, 'lead event received by worker');

    await pool.query(
      `INSERT INTO runs (event_id, lead_key, status, current_step)
       VALUES ($1, $2, 'running', 'agent')
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId, lead.id],
    );

    const { status } = await startLeadRun({
      eventId,
      eventType: 'lead.eligible',
      occurredAt,
      lead,
    });

    if (status === 'awaiting_approval') {
      logger.info({ eventId }, 'run parked for human approval; job completed without holding a worker');
    }
    return status;
  },
  { connection: redisConnection(), concurrency: CONCURRENCY },
);

worker.on('completed', (job, status) => {
  logger.info({ jobId: job.id, status }, 'lead job completed');
});

worker.on('failed', (job, error) => {
  if (job === undefined) return;
  const { eventId } = job.data;

  // A send whose outcome is unknown must not be hammered by BullMQ retries.
  // It is recorded for the reconciliation sweep instead, and the sweep needs a
  // row in a state it can query for — logging alone leaves it invisible.
  if (error instanceof DeliveryUnknownError) {
    logger.error(
      { jobId: job.id, leadId: error.leadId, idempotencyKey: error.idempotencyKey },
      'delivery unknown — parked for reconciliation, not retried',
    );
    void markDeliveryUnknown(eventId, error.idempotencyKey).catch((dbError: unknown) => {
      logger.error({ err: dbError, eventId }, 'could not record delivery_unknown');
    });
    return;
  }

  logger.error({ jobId: job.id, err: error }, 'lead job failed');

  /*
   * Only the last attempt is a real failure. Marking the run dead while retries
   * remain would report a failed job that is about to succeed a second later,
   * and a transient CRM blip would look like a lost lead.
   */
  const attempts = job.opts.attempts ?? 1;
  if (job.attemptsMade >= attempts) {
    void failRun(eventId, error instanceof Error ? error.message : String(error)).catch((dbError: unknown) => {
      logger.error({ err: dbError, eventId }, 'could not record run failure');
    });
  }
});

const boot = async (): Promise<void> => {
  await prepareAgentRuntime();
  logger.info({ queue: LEAD_QUEUE_NAME, concurrency: CONCURRENCY }, 'worker started');
};

void boot().catch((error: unknown) => {
  logger.fatal({ err: error }, 'worker failed to start');
  process.exit(1);
});

const shutdown = async (signal: string): Promise<void> => {
  logger.info({ signal }, 'worker shutting down');
  await worker.close();
  await pool.end();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
