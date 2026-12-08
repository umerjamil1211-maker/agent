import type { FastifyInstance } from 'fastify';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { verifySignature } from '../../lib/signature.js';
import { WorkflowStore } from '../../workflow/store.js';
import { leadEventSchema, followupEventSchema } from '../../schemas/lead-event.js';

export async function eventsRoutes(app: FastifyInstance, options: { store?: WorkflowStore } = {}): Promise<void> {
  const store = options.store ?? new WorkflowStore(pool);
  app.post('/events/followup', async (request, reply) => {
    const verdict = verifySignature({ rawBody: request.rawBody ?? '',
      timestamp: headerValue(request.headers['x-macwill-timestamp']), signature: headerValue(request.headers['x-macwill-signature']), secret: env.CRM_EVENT_SECRET });
    if (!verdict.ok) return reply.code(401).send({ error: 'unauthorized' });
    const parsed = followupEventSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_followup_event' });
    const result = await store.acceptFollowup(parsed.data);
    return reply.code(result.accepted ? 202 : 200).send({ status: result.accepted ? 'accepted' : 'duplicate', runId: result.eventId });
  });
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

    // Inbox, task, and run commit atomically. Redis outages cannot lose accepted work.
    const result = await store.acceptLead(event);

    if (!result.accepted) {
      request.log.info({ eventId: event.eventId }, 'duplicate event ignored');
      return reply.code(200).send({ status: 'duplicate', eventId: event.eventId });
    }

    request.log.info({ eventId: event.eventId, leadId: event.lead.id }, 'event accepted');
    return reply.code(202).send({ status: 'accepted', eventId: event.eventId, runId: result.eventId });
  });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
