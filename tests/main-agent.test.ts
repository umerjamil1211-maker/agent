import { Command, MemorySaver } from '@langchain/langgraph';
import { describe, expect, it } from 'vitest';
import { buildMainAgent, reviewDecisionSchema, type MainAgentDeps } from '../src/agents/main.js';
import { candidateSchema, type DraftRecord } from '../src/agents/contracts.js';
import { advanceMainAgent } from '../src/agents/advance.js';

const candidate = candidateSchema.parse({ identityKey: 'openalex:A1', name: 'Example', role: null, institution: 'University', country: 'AE', profileUrl: 'https://openalex.org/A1', authorIds: ['https://openalex.org/A1'], contacts: [{ kind: 'email', value: 'a@example.edu', source: 'https://example.edu/profile', observedAt: '2026-12-07T00:00:00.000Z' }], language: 'en', languageSource: 'https://example.edu/profile', identityUncertain: false, publications: [{ id: 'W1', title: 'Solar energy', year: 2025, url: 'https://openalex.org/W1', source: 'openalex' }], sources: [], missing: [] });
const analysis = { summary: 'Studies solar energy', publicationId: 'W1', service: 'editing', reason: 'Possible assistance', weakEvidence: false, identityMismatch: false, interestConfirmed: false as const };
const outreach = { recipient: 'a@example.edu', language: 'en' as const, channel: 'email' as const, subject: 'Solar energy', body: 'Publication: https://openalex.org/W1. May we help?', citedPublicationIds: ['W1'] };
function setup() {
  let draft: DraftRecord = { ...outreach, key: 'run-1', leadId: '1', version: 1, contentHash: 'hash-1', status: 'pending', approvedBy: null };
  const calls: string[] = [];
  const deps: MainAgentDeps = {
    checkpointer: new MemorySaver(), policy: { approved: true, countries: ['AE'], minimumScore: 3, services: [{ id: 'editing', description: 'Editing' }], signature: 'Macwill' },
    researcher: async () => { calls.push('research'); return candidate; },
    analyst: async () => { calls.push('analysis'); return { analysis, usage: { model: 'test', inputTokens: 10, outputTokens: 20 } }; },
    outreach: async () => { calls.push('outreach'); return { draft: outreach, usage: { model: 'test', inputTokens: 20, outputTokens: 30 } }; },
    crm: {
      saveProfile: async (input) => { calls.push('crm'); return { leadId: '1', eligible: input.qualification.canDraft, reason: null }; },
      saveDraft: async () => draft,
      getDraft: async () => draft,
      sendDraft: async () => { calls.push('send'); return { state: 'test_sent', messageId: '<local-1@example.test>' }; },
    },
  };
  return { deps, calls, approve: (patch: Partial<DraftRecord> = {}) => { draft = { ...draft, ...patch, status: 'approved', approvedBy: '9' }; } };
}
const config = { configurable: { thread_id: 'run-1' } };
const decision = { decision: 'approved', by: '9', version: 1, contentHash: 'hash-1' };

describe('Main Agent supervising four specialists', () => {
  it('prepares a follow-up from confirmed parent evidence and requires independent approval', async () => {
    const { deps, calls } = setup();
    const previous = { ...await deps.crm.getDraft('run-1'), key: 'intro', status: 'test_sent' as const };
    deps.crm.followupContext = async () => ({ draft: previous, evidence: candidate, analysis });
    let saved: unknown; const save = deps.crm.saveDraft;
    deps.crm.saveDraft = async (input) => { saved = input; return save(input); };
    let priorBody: string | undefined; const compose = deps.outreach;
    deps.outreach = async (c, a, p, prior) => { priorBody = prior?.body; return compose(c, a, p); };
    const result = await advanceMainAgent(buildMainAgent(deps), { eventId: 'run-1', seed: { leadId: '1', followup: { parentKey: 'intro', dueAt: '2027-01-01T09:00:00Z' } } });
    expect(result.status).toBe('awaiting_approval');
    expect(calls).toEqual(['outreach']);
    expect(priorBody).toBe(previous.body);
    expect(saved).toMatchObject({ purpose: 'followup', dueAt: '2027-01-01T09:00:00Z', leadId: '1' });
    expect(result.draft?.status).toBe('pending');
  });
  it('refuses follow-up preparation for an unconfirmed or different-lead parent', async () => {
    for (const patch of [{ status: 'unknown' as const }, { leadId: '99' }]) {
      const { deps, calls } = setup();
      const previous = { ...await deps.crm.getDraft('run-1'), status: 'test_sent' as const, ...patch };
      deps.crm.followupContext = async () => ({ draft: previous, evidence: candidate, analysis });
      const result = await advanceMainAgent(buildMainAgent(deps), { eventId: 'run-1', seed: { leadId: '1', followup: { parentKey: 'intro', dueAt: '2027-01-01T09:00:00Z' } } });
      expect(result.status).toBe('blocked'); expect(calls).toEqual([]);
    }
  });
  it('retries draft persistence without spending on outreach a second time', async () => {
    const { deps, calls } = setup();
    const save = deps.crm.saveDraft;
    let unavailable = true;
    deps.crm.saveDraft = async (input) => {
      if (unavailable) throw new Error('CRM unavailable');
      return save(input);
    };
    const agent = buildMainAgent(deps);
    await expect(agent.invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config)).rejects.toThrow('CRM unavailable');
    unavailable = false;
    const result = await agent.invoke(null, config);
    expect(result.status).toBe('awaiting_approval');
    expect(calls.filter((c) => c === 'outreach')).toHaveLength(1);
  });
  it('ignores duplicate starts and completed review deliveries without replaying specialists', async () => {
    const { deps, calls, approve } = setup();
    const agent = buildMainAgent(deps);
    const input = { eventId: 'run-1', seed: { authorId: 'A1' } };
    await advanceMainAgent(agent, input);
    await advanceMainAgent(agent, input);
    expect(calls).toEqual(['research', 'analysis', 'crm', 'outreach']);
    approve();
    const review = { decision: 'approved' as const, by: '9', version: 1, contentHash: 'hash-1' };
    const sent = await advanceMainAgent(agent, input, review);
    expect(sent.status).toBe('test_sent');
    await advanceMainAgent(agent, input, review);
    expect(calls).toEqual(['research', 'analysis', 'crm', 'outreach', 'send']);
  });
  it('continues a checkpointed transient failure without repeating completed research', async () => {
    const { deps, calls } = setup();
    const analyze = deps.analyst;
    let unavailable = true;
    deps.analyst = async (c, p) => { if (unavailable) throw new Error('Provider unavailable'); return analyze(c, p); };
    const input = { eventId: 'run-1', seed: { authorId: 'A1' } };
    await expect(advanceMainAgent(buildMainAgent(deps), input)).rejects.toThrow('Provider unavailable');
    unavailable = false;
    const result = await advanceMainAgent(buildMainAgent(deps), input);
    expect(result.status).toBe('awaiting_approval');
    expect(calls.filter((c) => c === 'research')).toHaveLength(1);
  });
  it('runs all specialists in order, persists the draft, and waits without sending', async () => {
    const { deps, calls } = setup();
    const result = await buildMainAgent(deps).invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    expect(calls).toEqual(['research', 'analysis', 'crm', 'outreach']);
    expect(result.status).toBe('awaiting_approval');
    expect(result.draft?.recipient).toBe('a@example.edu');
    expect(result.usage.reduce((n, u) => n + u.inputTokens + u.outputTokens, 0)).toBe(80);
  });
  it('resumes a fresh Main Agent without repeating research or AI calls', async () => {
    const { deps, calls, approve } = setup();
    await buildMainAgent(deps).invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    approve();
    const result = await buildMainAgent(deps).invoke(new Command({ resume: decision }), config);
    expect(result.status).toBe('test_sent');
    expect(calls).toEqual(['research', 'analysis', 'crm', 'outreach', 'send']);
  });
  it('refuses stale approval after a reviewer edits the content', async () => {
    const { deps, calls, approve } = setup();
    const agent = buildMainAgent(deps);
    await agent.invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    approve({ version: 2, contentHash: 'hash-2', body: 'Edited' });
    const result = await agent.invoke(new Command({ resume: decision }), config);
    expect(result.status).toBe('awaiting_approval');
    expect(calls).not.toContain('send');
  });
  it('never accepts a caller assertion of approval without the CRM decision', async () => {
    const { deps, calls } = setup();
    const agent = buildMainAgent(deps);
    await agent.invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    const result = await agent.invoke(new Command({ resume: decision }), config);
    expect(result.status).toBe('awaiting_approval');
    expect(calls).not.toContain('send');
  });
  it('returns a stale queued decision to review and accepts the newly approved version', async () => {
    const { deps, calls, approve } = setup();
    const input = { eventId: 'run-1', seed: { authorId: 'A1' } };
    await advanceMainAgent(buildMainAgent(deps), input);
    approve({ version: 2, contentHash: 'hash-2' });
    await advanceMainAgent(buildMainAgent(deps), input, { ...decision, decision: 'approved' });
    const resumed = await advanceMainAgent(buildMainAgent(deps), input, { ...decision, decision: 'approved', version: 2, contentHash: 'hash-2' });
    expect(resumed.status).toBe('test_sent');
    expect(calls).toEqual(['research', 'analysis', 'crm', 'outreach', 'send']);
  });
  it.each(['cancelled', 'pending'] as const)('checks CRM truth before closing a review for a cancellation: %s', async (status) => {
    const { deps, calls } = setup();
    const agent = buildMainAgent(deps);
    await agent.invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    const current = await deps.crm.getDraft('run-1');
    deps.crm.getDraft = async () => ({ ...current, status, approvedBy: null });
    const result = await agent.invoke(new Command({ resume: { decision: 'cancelled', by: null, version: 1, contentHash: 'hash-1' } }), config);
    expect(result.status).toBe(status === 'cancelled' ? 'blocked' : 'awaiting_approval');
    expect(calls).toEqual(['research', 'analysis', 'crm', 'outreach']);
  });
  it('requires a human identity for approval but not for a CRM contact cancellation', () => {
    expect(reviewDecisionSchema.safeParse({ ...decision, by: null }).success).toBe(false);
    expect(reviewDecisionSchema.safeParse({ ...decision, decision: 'cancelled', by: null }).success).toBe(true);
  });
  it('retains the approved send node across a timed gate without replaying specialists', async () => {
    const { deps, calls, approve } = setup();
    const input = { eventId: 'run-1', seed: { authorId: 'A1' } };
    await advanceMainAgent(buildMainAgent(deps), input); approve();
    const send = deps.crm.sendDraft;
    deps.crm.sendDraft = async () => ({ state: 'blocked', reason: 'quiet_hours', retryAt: '2027-01-01T09:00:00.000Z', messageId: null });
    await expect(advanceMainAgent(buildMainAgent(deps), input, { ...decision, decision: 'approved' }))
      .rejects.toMatchObject({ name: 'SendDeferred', reason: 'quiet_hours', retryAt: '2027-01-01T09:00:00.000Z' });
    deps.crm.sendDraft = send;
    const result = await advanceMainAgent(buildMainAgent(deps), input);
    expect(result.status).toBe('test_sent');
    expect(calls).toEqual(['research', 'analysis', 'crm', 'outreach', 'send']);
  });
  it('saves qualified prospects with missing contact details without drafting', async () => {
    const { deps, calls } = setup();
    deps.researcher = async () => ({ ...candidate, contacts: [] });
    const result = await buildMainAgent(deps).invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    expect(result.qualification?.qualified).toBe(true);
    expect(result.leadId).toBe('1');
    expect(result.status).toBe('needs_review');
    expect(calls).not.toContain('outreach');
  });
  it('recovers a confirmed send when the worker dies before checkpointing its result', async () => {
    const { deps, approve, calls } = setup();
    const agent = buildMainAgent(deps);
    await agent.invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    approve();
    const approved = await deps.crm.getDraft('run-1');
    deps.crm.sendDraft = async () => {
      calls.push('send');
      deps.crm.getDraft = async () => ({ ...approved, status: 'test_sent' });
      throw new Error('Worker died after acceptance');
    };
    await expect(agent.invoke(new Command({ resume: decision }), config)).rejects.toThrow('Worker died');
    const result = await buildMainAgent(deps).invoke(null, config);
    expect(result.status).toBe('test_sent');
    expect(calls.filter((c) => c === 'send')).toHaveLength(1);
  });
  it('keeps an unknown send outcome parked and never automatically resends', async () => {
    const { deps, approve } = setup();
    deps.crm.sendDraft = async () => ({ state: 'unknown', messageId: null });
    const agent = buildMainAgent(deps);
    await agent.invoke({ eventId: 'run-1', seed: { authorId: 'A1' } }, config);
    approve();
    const result = await agent.invoke(new Command({ resume: decision }), config);
    expect(result.status).toBe('delivery_unknown');
  });
});
