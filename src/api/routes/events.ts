import type { FastifyInstance } from 'fastify';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { verifySignature } from '../../lib/signature.js';
import { leadQueue } from '../../queues/queues.js';
import { leadEventSchema } from '../../schemas/lead-event.js';

export async function eventsRoutes(app: FastifyInstance): Promise<void> {
  app.post('/events/lead', async (request, reply) => {
    // 1. Authenticate over the exact bytes that were signed.
    const verdict = verifySignature({
      rawBody: request.rawBody ?? '',
      timestamp: headerValue(request.headers['x-macwill-timestamp']),
      signature: headerValue(request.headers['x-macwill-signature']),
      secret: env.CRM_EVENT_SECRET,
    });

    if (!verdict.ok) {
      request.log.warn({ reason: verdict.reason }, 'rejected unsigned CRM event');
      return reply.code(401).send({ error: 'unauthorized', reason: verdict.reason });
    }

    // 2. Validate before anything enters the queue. A missing lead id stops here.
    const parsed = leadEventSchema.safeParse(request.body);
    if (!parsed.success) {
      request.log.warn({ issues: parsed.error.issues }, 'rejected malformed CRM event');
      return reply.code(400).send({ error: 'invalid_event', issues: parsed.error.issues });
    }

    const event = parsed.data;

    // 3. Deduplicate in Postgres, so a repeated event can never open a second run.
    const inserted = await pool.query(
      `INSERT INTO processed_events (event_id) VALUES ($1)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [event.eventId],
    );

    if (inserted.rowCount === 0) {
      request.log.info({ eventId: event.eventId }, 'duplicate event ignored');
      return reply.code(200).send({ status: 'duplicate', eventId: event.eventId });
    }

    // 4. jobId doubles as a second guard inside BullMQ.
    await leadQueue.add(
      'lead.eligible',
      { eventId: event.eventId, occurredAt: event.occurredAt, lead: event.lead },
      { jobId: event.eventId },
    );

    request.log.info({ eventId: event.eventId, leadId: event.lead.id }, 'event accepted');
    return reply.code(202).send({ status: 'accepted', eventId: event.eventId });
  });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
