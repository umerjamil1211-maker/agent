import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createWorkflowClient } from '../src/crm/workflow.js';
import { env } from '../src/config/env.js';

describe('signed workflow client', () => {
  it('performs read-only lookup after a lost send response, never a second send', async () => {
    const requests: string[] = [];
    const client = createWorkflowClient({ baseUrl: 'http://crm.test', fetchImpl: async (url, init) => {
      requests.push(String(url).split('/').pop()!);
      const headers = init!.headers as Record<string, string>;
      expect(headers['x-macwill-signature']).toBe(createHmac('sha256', env.CRM_EVENT_SECRET).update(`${headers['x-macwill-timestamp']}.${init!.body}`).digest('hex'));
      if (String(url).endsWith('/send')) throw new Error('Response lost');
      return Response.json({ state: 'test_sent', messageId: '<test@local.invalid>' });
    } });
    expect((await client.sendDraft({ key: 'test', version: 2, contentHash: 'exact' })).state).toBe('test_sent');
    expect(requests).toEqual(['send', 'lookup']);
  });
  it('preserves the CRM retry deadline for an unclaimed time-gated send', async () => {
    const client = createWorkflowClient({ baseUrl: 'http://crm.test', fetchImpl: async () => Response.json({ state: 'blocked', messageId: null, reason: 'not_due', retryAt: '2027-01-01T09:00:00+00:00' }) });
    expect(await client.sendDraft({ key: 'test', version: 1, contentHash: 'hash' }))
      .toEqual({ state: 'blocked', messageId: null, reason: 'not_due', retryAt: '2027-01-01T09:00:00+00:00' });
  });
  it('stays unknown when both send and lookup responses are unavailable', async () => {
    const client = createWorkflowClient({ baseUrl: 'http://crm.test', fetchImpl: async () => { throw new Error('Unavailable'); } });
    expect((await client.sendDraft({ key: 'test', version: 1, contentHash: 'hash' })).state).toBe('unknown');
  });
  it('polls only requested workflow keys so old rejections cannot starve new decisions', async () => {
    let received: unknown;
    const client = createWorkflowClient({ baseUrl: 'http://crm.test', fetchImpl: async (_url, init) => {
      received = JSON.parse(String(init?.body));
      return Response.json({ decisions: [] });
    } });
    await client.pendingDecisions(['run-1', 'run-2']);
    expect(received).toEqual({ keys: ['run-1', 'run-2'] });
  });
});
