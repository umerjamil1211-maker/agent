import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { discoverySchema } from '../../agents/contracts.js';
import { WorkflowStore } from '../../workflow/store.js';
import { authorized } from './approvals.js';

export async function workflowRoutes(app: FastifyInstance, options: { store?: WorkflowStore } = {}): Promise<void> {
  const store = options.store ?? new WorkflowStore(pool);
  app.addHook('preHandler', async (request, reply) => {
    if (!authorized(request.headers.authorization)) return reply.code(401).send({ error: 'unauthorized' });
  });
  app.post('/workflow/discover', async (request, reply) => {
    const parsed = discoverySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_discovery', issues: parsed.error.issues });
    const result = await store.enqueueDiscovery(parsed.data);
    return reply.code(result.accepted ? 202 : 200).send(result);
  });
  app.get('/workflow/runs', async (request, reply) => {
    const parsed = z.object({ before: z.string().datetime().optional(), status: z.string().max(40).optional() }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_filter' });
    const rows = await store.db.query(`SELECT event_id,lead_id,status,notes,usage,last_error,updated_at FROM workflow_runs
      WHERE ($1::timestamptz IS NULL OR updated_at<$1) AND ($2::text IS NULL OR status=$2) ORDER BY updated_at DESC LIMIT 100`,
    [parsed.data.before ?? null, parsed.data.status ?? null]);
    return { runs: rows.rows };
  });
  app.get('/workflow/tasks', async () => ({ tasks: (await store.db.query('SELECT id,event_id,kind,status,attempts,last_error,next_attempt_at,updated_at FROM workflow_tasks ORDER BY updated_at DESC LIMIT 100')).rows }));
  app.post<{ Params: { id: string } }>('/workflow/tasks/:id/retry', async (request, reply) => {
    // This only reopens failed dependencies. Completed/unknown sends cannot be retried.
    const result = await store.db.query(`UPDATE workflow_tasks SET status='pending',attempts=0,last_error=NULL,next_attempt_at=now(),updated_at=now()
      WHERE id=$1 AND status IN ('blocked','failed') AND NOT EXISTS (
        SELECT 1 FROM workflow_runs WHERE event_id=workflow_tasks.event_id AND status IN ('sent','test_sent','rejected','delivery_unknown')
      ) RETURNING id`, [request.params.id]);
    if (!result.rowCount) return reply.code(409).send({ error: 'task_not_retryable' });
    return reply.code(202).send({ taskId: request.params.id, status: 'pending' });
  });
  app.get('/workflow/metrics', async () => ({
    runs: (await store.db.query('SELECT status,count(*)::int AS count FROM workflow_runs GROUP BY status')).rows,
    tasks: (await store.db.query('SELECT status,count(*)::int AS count FROM workflow_tasks GROUP BY status')).rows,
    usage: (await store.db.query("SELECT model,sum(input_tokens)::bigint AS input_tokens,sum(output_tokens)::bigint AS output_tokens FROM workflow_usage WHERE created_at>=date_trunc('day',now()) GROUP BY model")).rows,
  }));
}
