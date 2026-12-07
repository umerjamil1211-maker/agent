import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { pool } from '../db/pool.js';
import { logger } from '../lib/logger.js';

/**
 * The checkpointer is what makes the human-approval gate cheap.
 *
 * A run that is waiting for a reviewer is stored as rows in Postgres, not as a
 * live promise in a worker. Restarting the worker, deploying new code or waiting
 * a weekend for someone to read an inbox costs nothing.
 */

let saver: PostgresSaver | undefined;

export function getCheckpointer(): PostgresSaver {
  // Reuses the application pool on purpose: one connection budget, one place to
  // watch for saturation, and checkpoints land in the same database as `runs`.
  saver ??= new PostgresSaver(pool);
  return saver;
}

/** Idempotent; creates the checkpoint tables on first use. */
export async function setupCheckpointer(): Promise<void> {
  await getCheckpointer().setup();
  logger.debug('checkpointer tables ready');
}
