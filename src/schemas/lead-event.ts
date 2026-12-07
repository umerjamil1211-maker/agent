import { z } from 'zod';

/**
 * Inbound event from the Laravel CRM, emitted after an eligible lead is committed.
 *
 * PLACEHOLDER SHAPE — confirm every field name with the Laravel developer before
 * Phase 2. Only `eventId` and `lead.id` are treated as contract-critical here,
 * because the day-one check depends on them.
 */
export const leadEventSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.literal('lead.eligible'),
  occurredAt: z.string().min(1),
  lead: z.object({
    id: z.string().min(1),
    name: z.string().min(1).optional(),
    institution: z.string().min(1).optional(),
    country: z.string().min(1).optional(),
    email: z.string().email().optional(),
  }),
});
export type LeadEvent = z.infer<typeof leadEventSchema>;
