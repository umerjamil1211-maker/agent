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

  /*
   * Regression: AgentController::show selects the lead columns straight from MySQL,
   * so every varchar nobody filled in arrives as JSON null, not as an absent key.
   * Hand-built fixtures all used undefined, so the real payload was never covered
   * and intake rejected live leads with a 400 on lead.phone and friends.
   */
  it('accepts the null columns a real CRM row produces', () => {
    const result = leadEventSchema.safeParse({
      ...validEvent,
      lead: {
        id: 64043,
        name: 'Macwill E2E Test',
        email: 'macwill-e2e@example.invalid',
        phone: null,
        country: 'Pakistan',
        occupation: null,
        job_title: null,
        area_of_research: 'Nanotechnology materials',
        type_of_research: 'Experimental',
        title_of_research: 'Graphene oxide composites',
        target_journal: 'Solar Energy Materials',
        target_indexing: null,
        target_quartile: 'Q1',
        budget: '2500',
        brand: null,
        medium: null,
        domain: null,
        lead_status: 'Follow up',
        invalid_lead: null,
      },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      const { lead } = result.data;
      // The int id is normalised to the string every downstream consumer expects.
      expect(lead.id).toBe('64043');
      expect(lead.phone).toBeUndefined();
      expect(lead.area_of_research).toBe('Nanotechnology materials');
    }
  });
});
