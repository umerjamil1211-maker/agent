import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { createAiSpecialists } from '../src/agents/ai-specialists.js';
import { candidateSchema } from '../src/agents/contracts.js';

const profile = candidateSchema.parse({ identityKey: 'openalex:A1', name: 'Example', role: null, institution: 'University', country: 'AE', profileUrl: 'https://openalex.org/A1', authorIds: ['https://openalex.org/A1'], contacts: [{ kind: 'email', value: 'a@example.edu', source: 'https://example.edu/profile', observedAt: '2026-12-07T00:00:00.000Z' }], language: 'en', languageSource: 'https://example.edu/profile', identityUncertain: false, publications: [{ id: 'W1', title: 'Solar energy', year: 2025, url: 'https://openalex.org/W1', source: 'openalex' }], sources: [], missing: [] });
const policy = { approved: true, countries: ['AE'], minimumScore: 3, signature: 'Macwill', services: [{ id: 'editing', description: 'Editing assistance.' }] };
const analysis = { summary: 'Studies solar energy', publicationId: 'W1', service: 'editing', reason: 'Possible editorial assistance', weakEvidence: false, identityMismatch: false, interestConfirmed: false as const };
function client(output: unknown, inspect?: (input: Record<string, unknown>) => void) {
  return new Anthropic({ apiKey: 'test-only', maxRetries: 0, fetch: async (_url, init) => {
    inspect?.(JSON.parse(String(init?.body)));
    return Response.json({ id: 'msg_test', type: 'message', role: 'assistant', model: 'test', content: [{ type: 'tool_use', id: 'tool_test', name: 'submit_result', input: output }], stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }); } });
}

describe('Claude specialist output contracts', () => {
  it('returns grounded analysis and measured token usage', async () => {
    const agents = createAiSpecialists({ client: client(analysis), model: 'test' });
    const result = await agents.analyze(profile, policy);
    expect(result.analysis.publicationId).toBe('W1');
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 50, model: 'test' });
  });
  it('rejects fabricated publication evidence returned by the model', async () => {
    const agents = createAiSpecialists({ client: client({ ...analysis, publicationId: 'FAKE' }), model: 'test' });
    await expect(agents.analyze(profile, policy)).rejects.toThrow(/publication/);
  });
  it('prevents the model from changing the recipient', async () => {
    const agents = createAiSpecialists({ client: client({ recipient: 'other@example.edu', language: 'en', channel: 'email', subject: 'Hello', body: 'Hello', citedPublicationIds: ['W1'] }), model: 'test' });
    await expect(agents.compose(profile, analysis, policy)).rejects.toThrow(/recipient/);
  });
  it('provides the confirmed prior message when composing a follow-up', async () => {
    const previous = { recipient: 'a@example.edu', language: 'en' as const, channel: 'email' as const, subject: 'Solar research', body: 'Prior approved message', citedPublicationIds: ['W1'] };
    let sent: Record<string, unknown> | undefined;
    const agents = createAiSpecialists({ client: client(previous, (input) => { sent = input; }), model: 'test' });
    await agents.compose(profile, analysis, policy, previous);
    const messages = sent!.messages as Array<{ content: string }>;
    expect(JSON.parse(messages[0]!.content)).toMatchObject({ purpose: 'followup', previous: { body: 'Prior approved message' } });
  });
  it('settles the reservation against measured usage instead of the estimate', async () => {
    const settled: Array<[number, number]> = [];
    const agents = createAiSpecialists({ client: client(analysis), model: 'test', reserve: async () => {},
      settle: async (reserved, used) => { settled.push([reserved, used]); } });
    await agents.analyze(profile, policy);
    expect(settled).toEqual([[expect.any(Number), 150]]);
    expect(settled[0]![0]).toBeGreaterThan(150);
  });
  it('returns the whole reservation when the call fails, so retries cannot drain the budget', async () => {
    const failing = new Anthropic({ apiKey: 'test-only', maxRetries: 0, fetch: async () => Response.json({ type: 'error', error: { type: 'api_error', message: 'upstream unavailable' } }, { status: 500 }) });
    const settled: Array<[number, number]> = [];
    const agents = createAiSpecialists({ client: failing, model: 'test', reserve: async () => {},
      settle: async (reserved, used) => { settled.push([reserved, used]); } });
    await expect(agents.analyze(profile, policy)).rejects.toThrow();
    expect(settled).toHaveLength(1);
    expect(settled[0]![1]).toBe(0);
  });
  it('blocks AI calls until company policy is approved', async () => {
    const agents = createAiSpecialists({ client: client(analysis), model: 'test' });
    await expect(agents.analyze(profile, { ...policy, approved: false })).rejects.toThrow(/policy/);
  });
});
