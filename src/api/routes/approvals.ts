import type { FastifyInstance } from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';

// Review decisions belong to the authenticated CRM, never an automation bearer.
export function authorized(header: string | string[] | undefined): boolean {
  const expected = env.APPROVAL_API_TOKEN;
  if (!expected) return false;
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw === undefined) return false;
  // "Bearer <token>" is what almost every client sends, so accept it as well as
  // the bare value; rejecting it would look like a wrong token, not a format miss.
  const got = raw.replace(/^Bearer\s+/i, '');
  // Hashing first keeps the comparison constant time even when the lengths differ,
  // which plain === would leak one byte at a time.
  return timingSafeEqual(createHash('sha256').update(got).digest(), createHash('sha256').update(expected).digest());
}

export async function approvalRoutes(app: FastifyInstance): Promise<void> {
  // What a reviewer needs to decide: the draft and why the agent picked it.
  app.get('/approvals', async (request, reply) => {
    if (!authorized(request.headers.authorization)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const result = await pool.query(
      `SELECT event_id, lead_id, status, notes, updated_at
         FROM workflow_runs
        WHERE status = 'awaiting_approval'
        ORDER BY updated_at ASC
        LIMIT 50`,
    );
    return reply.send({ pending: result.rows });
  });

  app.post<{ Params: { eventId: string } }>('/approvals/:eventId', async (request, reply) => {
    if (!authorized(request.headers.authorization)) {
      request.log.warn({ eventId: request.params.eventId }, 'approval attempt without a valid token');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    return reply.code(410).send({ error: 'crm_review_required', reviewPath: '/agent-review' });
  });
}
