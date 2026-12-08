import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { approvalRoutes } from '../src/api/routes/approvals.js';
import { env } from '../src/config/env.js';

const original = env.APPROVAL_API_TOKEN;
afterEach(() => { env.APPROVAL_API_TOKEN = original; });
describe('CRM-owned review authority', () => {
  it('rejects old direct approval commands even from an authenticated automation operator', async () => {
    env.APPROVAL_API_TOKEN = 'local-test-token-with-sufficient-length';
    const app = Fastify();
    await app.register(approvalRoutes);
    const response = await app.inject({ method: 'POST', url: '/approvals/nonexistent', headers: { authorization: `Bearer ${env.APPROVAL_API_TOKEN}` }, payload: {} });
    expect(response.statusCode).toBe(410);
    expect(response.json().error).toBe('crm_review_required');
    await app.close();
  });
  it('never opens operator routes when the bearer token is unset', async () => {
    env.APPROVAL_API_TOKEN = undefined;
    const app = Fastify();
    await app.register(approvalRoutes);
    expect((await app.inject({ url: '/approvals' })).statusCode).toBe(401);
    await app.close();
  });
});
