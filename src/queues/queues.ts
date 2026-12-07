import { Queue } from 'bullmq';
import { redisConnection } from './redis.js';

export const LEAD_QUEUE_NAME = 'lead-processing';

export interface LeadJobData {
  eventId: string;
  lead: {
    id: string;
    name?: string;
    institution?: string;
    country?: string;
    email?: string;
  };
}

// NameType is widened to string so jobs can carry readable names such as 'lead.eligible'.
export const leadQueue = new Queue<LeadJobData, void, string>(LEAD_QUEUE_NAME, {
  connection: redisConnection(),
  defaultJobOptions: {
    // Bounded retries with growing waits, as the operations notes require.
    attempts: 5,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 86_400 },
  },
});
