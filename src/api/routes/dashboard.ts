import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { pool } from '../../db/pool.js';
import { authorized } from './approvals.js';
import { dashboardPage } from '../dashboard-page.js';
import { companyPolicyStatus } from '../../workflow/policy.js';

export async function dashboardRoutes(app: FastifyInstance, options: { db?: Pick<Pool, 'query'> } = {}) {
  const db = options.db ?? pool;
  app.get('/', async (_, reply) => reply.redirect('/dashboard'));
  app.get('/dashboard', async (_, reply) => reply
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Referrer-Policy', 'no-referrer')
    .header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    .type('text/html; charset=utf-8').send(dashboardPage));
  app.get('/dashboard/data', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!authorized(request.headers.authorization)) return reply.code(401).send({ error: 'unauthorized' });
    try {
      // The operator may only start work the company policy already approved,
      // so the approved countries are shared with the page instead of typed in.
      const { policy, reason } = companyPolicyStatus();
      const [runs, tasks, totals, activity, usage, workers, taskTotals] = await Promise.all([
        db.query(`SELECT event_id,lead_id,seed->>'name' AS name,status,notes,last_error,created_at,updated_at
          FROM workflow_runs ORDER BY updated_at DESC LIMIT 100`),
        db.query(`SELECT id,event_id,kind,status,attempts,last_error,next_attempt_at,updated_at FROM workflow_tasks ORDER BY updated_at DESC LIMIT 100`),
        db.query(`SELECT status,count(*)::int AS count FROM workflow_runs GROUP BY status`),
        db.query(`SELECT event_id,stage,active,updated_at,stage_started_at,
          (active AND updated_at > now()-interval '60 seconds') AS live
          FROM workflow_activity WHERE active OR event_id IN
            (SELECT event_id FROM workflow_runs ORDER BY updated_at DESC LIMIT 100)
            OR event_id IN (SELECT event_id FROM workflow_activity ORDER BY updated_at DESC LIMIT 100)
          ORDER BY updated_at DESC`),
        db.query(`SELECT model,sum(input_tokens)::text AS input_tokens,sum(output_tokens)::text AS output_tokens
          FROM workflow_usage WHERE created_at>=date_trunc('day',now()) GROUP BY model`),
        db.query(`SELECT id,status,started_at,updated_at,
          (status='online' AND updated_at > now()-interval '60 seconds') AS live
          FROM workflow_workers ORDER BY updated_at DESC LIMIT 50`),
        db.query(`SELECT status,count(*)::int AS count FROM workflow_tasks GROUP BY status`),
      ]);
      return { runs: runs.rows, tasks: tasks.rows, totals: totals.rows, activity: activity.rows,
        usage: usage.rows, workers: workers.rows, taskTotals: taskTotals.rows, fetchedAt: new Date().toISOString(),
        policy: policy ? { approved: policy.approved, countries: policy.countries, minimumScore: policy.minimumScore, services: policy.services.length } : null,
        policyReason: reason };
    } catch (error) {
      request.log.warn({ err: error }, 'dashboard data unavailable');
      return reply.code(503).send({ error: 'dashboard_unavailable', message: 'Dashboard data unavailable. Check database connectivity and run pending migrations.' });
    }
  });
}
