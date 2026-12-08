import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';
import { createOpenAiSpecialists } from '../src/agents/openai-specialists.js';
import { candidateSchema } from '../src/agents/contracts.js';

const profile = candidateSchema.parse({ identityKey: 'openalex:A1', name: 'Example', role: null, institution: 'University', country: 'AE', profileUrl: 'https://openalex.org/A1', authorIds: ['https://openalex.org/A1'], contacts: [{ kind: 'email', value: 'a@example.edu', source: 'https://example.edu/profile', observedAt: '2026-12-07T00:00:00.000Z' }], language: 'en', languageSource: 'https://example.edu/profile', identityUncertain: false, publications: [{ id: 'W1', title: 'Solar energy', year: 2025, url: 'https://openalex.org/W1', source: 'openalex' }], sources: [], missing: [] });
const policy = { approved: true, countries: ['AE'], minimumScore: 3, signature: 'Macwill', services: [{ id: 'editing', description: 'Editing assistance.' }] };
const analysis = { summary: 'Studies solar energy', publicationId: 'W1', service: 'editing', reason: 'Possible editorial assistance', weakEvidence: false, identityMismatch: false, interestConfirmed: false as const };
function client(output: unknown, inspect?: (input: Record<string, unknown>) => void) {
  return new OpenAI({ apiKey: 'test-only', maxRetries: 0, fetch: async (_url, init) => {
    inspect?.(JSON.parse(String(init?.body)));
    return Response.json({ id: 'resp_test', object: 'response', model: 'test', status: 'completed', incomplete_details: null,
      output: [{ type: 'function_call', id: 'fc_test', call_id: 'call_test', name: 'submit_result', arguments: JSON.stringify(output), status: 'completed' }],
      usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } }); } });
}

describe('OpenAI specialist output contracts', () => {
  it('returns grounded analysis and measured token usage', async () => {
    const agents = createOpenAiSpecialists({ client: client(analysis), model: 'test' });
    const result = await agents.analyze(profile, policy);
    expect(result.analysis.publicationId).toBe('W1');
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 50, model: 'test' });
  });
  it('rejects fabricated publication evidence returned by the model', async () => {
    const agents = createOpenAiSpecialists({ client: client({ ...analysis, publicationId: 'FAKE' }), model: 'test' });
    await expect(agents.analyze(profile, policy)).rejects.toThrow(/publication/);
  });
  it('prevents the model from changing the recipient', async () => {
    const agents = createOpenAiSpecialists({ client: client({ recipient: 'other@example.edu', language: 'en', channel: 'email', subject: 'Hello', body: 'Hello', citedPublicationIds: ['W1'] }), model: 'test' });
    await expect(agents.compose(profile, analysis, policy)).rejects.toThrow(/recipient/);
  });
  it('provides the confirmed prior message when composing a follow-up', async () => {
    const previous = { recipient: 'a@example.edu', language: 'en' as const, channel: 'email' as const, subject: 'Solar research', body: 'Prior approved message', citedPublicationIds: ['W1'] };
    let sent: Record<string, unknown> | undefined;
    const agents = createOpenAiSpecialists({ client: client(previous, (input) => { sent = input; }), model: 'test' });
    await agents.compose(profile, analysis, policy, previous);
    expect(JSON.parse(String(sent!.input))).toMatchObject({ purpose: 'followup', previous: { body: 'Prior approved message' } });
  });
  it('blocks AI calls until company policy is approved', async () => {
    const agents = createOpenAiSpecialists({ client: client(analysis), model: 'test' });
    await expect(agents.analyze(profile, { ...policy, approved: false })).rejects.toThrow(/policy/);
  });
  it('refuses a response the model truncated at the output limit', async () => {
    const truncated = new OpenAI({ apiKey: 'test-only', maxRetries: 0, fetch: async () => Response.json({ id: 'resp_test', object: 'response', model: 'test', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [], usage: { input_tokens: 100, output_tokens: 1500, total_tokens: 1600 } }) });
    const agents = createOpenAiSpecialists({ client: truncated, model: 'test' });
    await expect(agents.analyze(profile, policy)).rejects.toThrow(/truncated/);
  });
  it('refuses a response that carries no structured tool result', async () => {
    const empty = new OpenAI({ apiKey: 'test-only', maxRetries: 0, fetch: async () => Response.json({ id: 'resp_test', object: 'response', model: 'test', status: 'completed', incomplete_details: null, output: [{ type: 'message', id: 'msg_test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'I cannot do that.', annotations: [] }] }], usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 } }) });
    const agents = createOpenAiSpecialists({ client: empty, model: 'test' });
    await expect(agents.analyze(profile, policy)).rejects.toThrow(/structured result/);
  });
  it('reserves tokens before the call and records measured usage after it', async () => {
    const reserved: number[] = [];
    const recorded: Array<{ inputTokens: number; outputTokens: number; model: string }> = [];
    const agents = createOpenAiSpecialists({ client: client(analysis), model: 'test', reserve: async (tokens) => { reserved.push(tokens); }, recordUsage: async (usage) => { recorded.push(usage); } });
    await agents.analyze(profile, policy);
    expect(reserved).toHaveLength(1);
    expect(reserved[0]).toBeGreaterThan(6000);
    expect(recorded).toEqual([{ inputTokens: 100, outputTokens: 50, model: 'test' }]);
  });
  it('settles the reservation against measured usage instead of the estimate', async () => {
    const settled: Array<[number, number]> = [];
    const agents = createOpenAiSpecialists({ client: client(analysis), model: 'test', reserve: async () => {},
      settle: async (reserved, used) => { settled.push([reserved, used]); } });
    await agents.analyze(profile, policy);
    expect(settled).toEqual([[expect.any(Number), 150]]);
    expect(settled[0]![0]).toBeGreaterThan(150);
  });
  it('returns the whole reservation when the call fails, so retries cannot drain the budget', async () => {
    const failing = new OpenAI({ apiKey: 'test-only', maxRetries: 0, fetch: async () => Response.json({ error: { message: 'upstream unavailable', type: 'server_error' } }, { status: 500 }) });
    const settled: Array<[number, number]> = [];
    const agents = createOpenAiSpecialists({ client: failing, model: 'test', reserve: async () => {},
      settle: async (reserved, used) => { settled.push([reserved, used]); } });
    await expect(agents.analyze(profile, policy)).rejects.toThrow();
    expect(settled).toHaveLength(1);
    expect(settled[0]![1]).toBe(0);
  });
  it('forces the submit_result tool and refuses an oversized evidence payload', async () => {
    let sent: Record<string, unknown> | undefined;
    const agents = createOpenAiSpecialists({ client: client(analysis, (input) => { sent = input; }), model: 'test' });
    await agents.analyze(profile, policy);
    expect(sent!.tool_choice).toEqual({ type: 'function', name: 'submit_result' });
    expect((sent!.tools as Array<{ name: string }>)[0]!.name).toBe('submit_result');
    const huge = { ...profile, name: 'x'.repeat(70000) };
    await expect(agents.analyze(huge, policy)).rejects.toThrow(/budget/);
  });
});
