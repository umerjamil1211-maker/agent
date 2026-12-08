import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { logger } from '../lib/logger.js';

/** Monitoring failures must never stop durable work. A heartbeat is not a job. */
export function createWorkerMonitor(db: Pick<Pool, 'query'>) {
  const id = randomUUID();
  let status: 'online' | 'degraded' = 'online';
  let lastTick = Date.now();
  let pending: Promise<void> | undefined;
  let stopped = false;
  async function write(value: 'online' | 'degraded' | 'stopped') {
    try {
      await db.query(`INSERT INTO workflow_workers(id,status) VALUES($1,$2)
        ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,updated_at=now()`, [id, value]);
    } catch { logger.warn('Worker monitoring unavailable; workflow continues'); }
  }
  function heartbeat() {
    if (pending || stopped) return;
    pending = write(Date.now() - lastTick < 60000 ? status : 'degraded')
      .finally(() => { pending = undefined; });
  }
  heartbeat();
  const timer = setInterval(heartbeat, 15000);
  timer.unref();
  return {
    tick(ok: boolean) { status = ok ? 'online' : 'degraded'; lastTick = Date.now(); heartbeat(); },
    async close() { stopped = true; clearInterval(timer); await pending; await write('stopped'); },
  };
}
