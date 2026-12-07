import { Worker } from 'bullmq';
import { LEAD_QUEUE_NAME, type LeadJobData } from './queues.js';
import { redisConnection } from './redis.js';
import { pool } from '../db/pool.js';
import { logger } from '../lib/logger.js';

const worker = new Worker<LeadJobData>(
  LEAD_QUEUE_NAME,
  async (job) => {
    const { eventId, lead } = job.data;
    logger.info({ jobId: job.id, eventId, leadId: lead.id }, 'lead event received by worker');

    // Phase 1 placeholder: prove the pipeline works end to end.
    // Phase 2 replaces this body with the LangGraph run for the lead.
    await pool.query(
      `INSERT INTO runs (event_id, lead_key, status, current_step)
       VALUES ($1, $2, 'pending', 'queued')
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId, lead.id],
    );
  },
  { connection: redisConnection(), concurrency: 5 },
);

worker.on('completed', (job) => {
  logger.info({ jobId: job.id }, 'lead job completed');
});

worker.on('failed', (job, error) => {
  logger.error({ jobId: job?.id, err: error }, 'lead job failed');
});

logger.info({ queue: LEAD_QUEUE_NAME }, 'worker started');

const shutdown = async (signal: string): Promise<void> => {
  logger.info({ signal }, 'worker shutting down');
  await worker.close();
  await pool.end();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
