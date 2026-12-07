import { describe, expect, it } from 'vitest';
import { leadEventSchema } from '../src/schemas/lead-event.js';

const validEvent = {
  eventId: 'evt_01',
  eventType: 'lead.eligible',
  occurredAt: '2026-12-07T09:00:00Z',
  lead: {
    id: 'lead_01',
    name: 'Dr. Example',
    institution: 'Example University',
    country: 'AE',
    email: 'example@example.edu',
  },
};

describe('leadEventSchema', () => {
  it('accepts a well formed lead.eligible event', () => {
    expect(leadEventSchema.safeParse(validEvent).success).toBe(true);
  });

  // Day-one check: an event with no lead id must be rejected before the queue.
  it('rejects an event with no lead id', () => {
    const result = leadEventSchema.safeParse({
      ...validEvent,
      lead: { ...validEvent.lead, id: undefined },
    });

    expect(result.success).toBe(false);
  });

  it('rejects an unknown event type', () => {
    const result = leadEventSchema.safeParse({ ...validEvent, eventType: 'lead.created' });

    expect(result.success).toBe(false);
  });

  it('rejects a missing event id', () => {
    const result = leadEventSchema.safeParse({ ...validEvent, eventId: undefined });

    expect(result.success).toBe(false);
  });
});
