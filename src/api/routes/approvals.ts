import type { FastifyInstance } from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { resumeLeadRun } from '../../agents/runtime.js';

/**
 * The human gate.
 *
 * Nothing in the system can send email. This endpoint is the only thing that can
 * release a parked run into the send node, which is why it fails closed: no
 * token configured means no approvals accepted, not an open door.
 */

const decisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  /** CRM user id or name; written to the timeline so a human owns the call. */
  by: z.string().trim().min(1),
  note: z.string().trim().max(2000).optional(),
});

function authorized(header: string | string[] | undefined): boolean {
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
      `SELECT event_id, lead_key, status, verdict, notes, updated_at
         FROM runs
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

    const { eventId } = request.params;
    const parsed = decisionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_decision', issues: parsed.error.issues });
    }

    const existing = await pool.query(
      'SELECT event_id, status FROM runs WHERE event_id = $1',
      [eventId],
    );
    if (existing.rowCount === 0) {
      return reply.code(404).send({ error: 'unknown_run', eventId });
    }

    const current = existing.rows[0]?.status as string | undefined;
    if (current !== 'awaiting_approval') {
      // Double-clicking approve must not send twice.
      return reply.code(409).send({ error: 'not_awaiting_approval', eventId, status: current });
    }

    const decision = { ...parsed.data, at: new Date().toISOString() };

    try {
      const { status } = await resumeLeadRun(eventId, decision);
      return reply.code(200).send({ eventId, status });
    } catch (error) {
      request.log.error({ err: error, eventId }, 'resume failed');
      await pool.query(
        `UPDATE runs SET status = 'failed', notes = notes || $2::text[], updated_at = now()
          WHERE event_id = $1`,
        [eventId, [`approval: resume failed — ${error instanceof Error ? error.message : 'unknown'}`]],
      );
      return reply.code(500).send({ error: 'resume_failed', eventId });
    }
  });
}
