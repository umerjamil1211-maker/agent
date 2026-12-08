import { Command, MemorySaver } from '@langchain/langgraph';
import { describe, expect, it } from 'vitest';
import { buildLeadAgent } from '../src/agents/graph.js';
import type { CrmClient } from '../src/crm/client.js';
import type { CrmLead } from '../src/schemas/lead-event.js';

/**
 * The safety property these tests exist for: an email is sent at most once per
 * run, no matter how many times the process is restarted or a reviewer clicks.
 */

interface Recorded {
  sends: string[];
  statuses: string[];
  flags: string[];
}

function fakeCrm(recorded: Recorded, options: { alreadySent?: boolean } = {}): CrmClient {
  return {
    async getLead() {
      return {};
    },
    async updateStatus(_leadId, input) {
      recorded.statuses.push(input.status);
      return { lead_status_id: 1 };
    },
    async flagForHuman(_leadId, input) {
      recorded.flags.push(input.reason);
      return { queued_for: 'human' };
    },
    async claimSend(_leadId, input) {
      recorded.sends.push(input.idempotencyKey);
      return {
        mail_sent_config_id: 7,
        mail_sent_record_id: 4211,
        already_sent: options.alreadySent ?? false,
      };
    },
    async findSendByClaim() {
      return null;
    },
  };
}

const qualifiedLead: CrmLead = {
  id: '1001',
  name: 'Aisha Khan',
  email: 'aisha@uni.example',
  country: 'PK',
  area_of_research: 'Machine learning',
  type_of_research: 'Empirical',
  target_journal: 'Nature MI',
  target_quartile: 'Q1',
  lead_status: 'Follow up',
};

const sparseLead: CrmLead = {
  id: '1002',
  name: 'Nobody Reachable',
  country: 'PK',
};

const invalidLead: CrmLead = {
  id: '1003',
  name: 'Spam Entry',
  email: 'spam@example.test',
  invalid_lead: true,
};

function thread(eventId: string) {
  return { configurable: { thread_id: eventId } };
}

describe('lead agent graph', () => {
  it('never interprets an unknown claim as proof of a sent email', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const crm = fakeCrm(recorded);
    crm.claimSend = async () => ({ mail_sent_config_id: 7, mail_sent_record_id: null, state: 'unknown', already_sent: true });
    const agent = buildLeadAgent({ crm, checkpointer: new MemorySaver() });
    const config = thread('evt-unknown');
    await agent.invoke({ eventId: 'evt-unknown', leadId: qualifiedLead.id, lead: qualifiedLead }, config);
    const result = await agent.invoke(new Command({ resume: { decision: 'approved', by: 'reviewer', at: new Date().toISOString() } }), config);
    expect(result.status).toBe('delivery_unknown');
    expect(recorded.statuses).toEqual([]);
  });

  it('does not prepare email outreach for a phone-only lead', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });
    const result = await agent.invoke({ eventId: 'phone-only', leadId: '1001', lead: { ...qualifiedLead, email: undefined, phone: '+123456789' } }, thread('phone-only'));
    expect(result.status).toBe('escalated');
    expect(result.draft).toBeNull();
  });

  it('parks a qualified lead at the approval gate without sending', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });

    const result = await agent.invoke(
      { eventId: 'evt-park', leadId: qualifiedLead.id, lead: qualifiedLead, notes: [] },
      thread('evt-park'),
    );

    expect(result.status).toBe('awaiting_approval');
    expect(recorded.sends).toEqual([]);
    expect(result.draft?.subject).toContain('Machine learning');
  });

  it('sends exactly once when the reviewer approves', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const checkpointer = new MemorySaver();
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer });
    const config = thread('evt-approve');

    await agent.invoke(
      { eventId: 'evt-approve', leadId: qualifiedLead.id, lead: qualifiedLead, notes: [] },
      config,
    );

    const resumed = await agent.invoke(
      new Command({
        resume: { decision: 'approved', by: 'crm-user-9', at: new Date().toISOString() },
      }),
      config,
    );

    expect(resumed.status).toBe('sent');
    expect(recorded.sends).toEqual(['evt-approve:send']);
    expect(resumed.sendClaim?.result?.mail_sent_record_id).toBe(4211);
    // Sending must not overwrite the CRM's Email Sent status with Follow up.
    expect(recorded.statuses).toEqual([]);
  });

  it('sends nothing when the reviewer rejects', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });
    const config = thread('evt-reject');

    await agent.invoke(
      { eventId: 'evt-reject', leadId: qualifiedLead.id, lead: qualifiedLead, notes: [] },
      config,
    );

    const resumed = await agent.invoke(
      new Command({ resume: { decision: 'rejected', by: 'crm-user-9', at: new Date().toISOString() } }),
      config,
    );

    expect(resumed.status).toBe('rejected');
    expect(recorded.sends).toEqual([]);
  });

  it('does not send twice when a completed run is resumed again', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const checkpointer = new MemorySaver();
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer });
    const config = thread('evt-double');
    const decision = { decision: 'approved' as const, by: 'crm-user-9', at: new Date().toISOString() };

    await agent.invoke(
      { eventId: 'evt-double', leadId: qualifiedLead.id, lead: qualifiedLead, notes: [] },
      config,
    );
    await agent.invoke(new Command({ resume: decision }), config);
    // A second approve click on a finished thread must not re-enter send.
    await agent.invoke(new Command({ resume: decision }), config);

    expect(recorded.sends).toHaveLength(1);
  });

  it('survives a worker restart: a new graph over the same checkpoint sends once', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const checkpointer = new MemorySaver();
    const config = thread('evt-restart');

    // Process A: runs up to the gate, then dies.
    const first = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer });
    await first.invoke(
      { eventId: 'evt-restart', leadId: qualifiedLead.id, lead: qualifiedLead, notes: [] },
      config,
    );

    // Process B: fresh graph object, same durable checkpoint.
    const second = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer });
    const resumed = await second.invoke(
      new Command({
        resume: { decision: 'approved', by: 'crm-user-9', at: new Date().toISOString() },
      }),
      config,
    );

    expect(resumed.status).toBe('sent');
    expect(recorded.sends).toEqual(['evt-restart:send']);
  });

  it('does not re-run earlier nodes when a parked run is resumed', async () => {
    // Guards the assumption behind the draft-stability rule: a node before the
    // interrupt must execute once per run, or the text sent could differ from
    // the text approved (and would re-bill a Claude call each time).
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });
    const config = thread('evt-rerun');

    await agent.invoke(
      { eventId: 'evt-rerun', leadId: qualifiedLead.id, lead: qualifiedLead, notes: [] },
      config,
    );

    const resumed = await agent.invoke(
      new Command({
        resume: { decision: 'approved', by: 'crm-user-9', at: new Date().toISOString() },
      }),
      config,
    );

    const qualifies = resumed.notes.filter((n: string) => n.startsWith('qualify:'));
    const drafts = resumed.notes.filter((n: string) => n.startsWith('draft:'));
    expect(qualifies).toHaveLength(1);
    expect(drafts).toHaveLength(1);
  });

  it('escalates an unreachable lead instead of emailing it', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });

    const result = await agent.invoke(
      { eventId: 'evt-sparse', leadId: sparseLead.id, lead: sparseLead, notes: [] },
      thread('evt-sparse'),
    );

    expect(result.status).toBe('escalated');
    expect(recorded.sends).toEqual([]);
    expect(recorded.flags).toHaveLength(1);
  });

  it('escalates a lead the CRM already marked invalid', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });

    await agent.invoke(
      { eventId: 'evt-invalid', leadId: invalidLead.id, lead: invalidLead, notes: [] },
      thread('evt-invalid'),
    );

    expect(recorded.flags[0]).toContain('invalid');
    expect(recorded.sends).toEqual([]);
  });

  it('appends notes rather than overwriting them', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });

    const result = await agent.invoke(
      { eventId: 'evt-notes', leadId: qualifiedLead.id, lead: qualifiedLead, notes: [] },
      thread('evt-notes'),
    );

    expect(result.notes.filter((note: string) => note.startsWith('qualify:'))).toHaveLength(1);
    expect(result.notes.some((note: string) => note.startsWith('draft:'))).toBe(true);
  });
});

// Guards against the reducer being rewritten by accident: notes must concatenate.
describe('LeadState notes reducer', () => {
  it('concatenates across nodes', async () => {
    const recorded: Recorded = { sends: [], statuses: [], flags: [] };
    const agent = buildLeadAgent({ crm: fakeCrm(recorded), checkpointer: new MemorySaver() });
    const result = await agent.invoke(
      { eventId: 'evt-reduce', leadId: sparseLead.id, lead: sparseLead, notes: [] },
      thread('evt-reduce'),
    );
    expect(result.notes.length).toBeGreaterThan(1);
  });
});
