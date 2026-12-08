import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { candidateSchema, draftRecordSchema, analysisSchema } from '../agents/contracts.js';
import { reviewDecisionSchema, type WorkflowCrm } from '../agents/main.js';
import { CrmError } from './client.js';

const sendResult = z.object({ state: z.enum(['sent', 'test_sent', 'unknown', 'blocked']), messageId: z.string().nullable(), reason: z.string().optional(), retryAt: z.string().datetime({ offset: true }).optional() });
export function createWorkflowClient(options: { fetchImpl?: typeof fetch; baseUrl?: string } = {}) {
  const base = (options.baseUrl ?? env.CRM_BASE_URL ?? '').replace(/\/$/, '');
  if (!base) throw new Error('CRM_BASE_URL is required');
  async function request(path: string, data?: unknown): Promise<unknown> {
    const body = data === undefined ? '' : JSON.stringify(data);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await (options.fetchImpl ?? fetch)(`${base}/api/agent/workflow/${path}`, {
      method: data === undefined ? 'GET' : 'POST', body: data === undefined ? undefined : body,
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-macwill-timestamp': timestamp,
        'x-macwill-signature': createHmac('sha256', env.CRM_EVENT_SECRET).update(`${timestamp}.${body}`).digest('hex') },
      signal: AbortSignal.timeout(20000), redirect: 'error',
    });
    if (!response.ok) throw new CrmError(`Workflow CRM ${path.split('/')[0]} failed`, response.status, null);
    return response.json();
  }
  const crm: WorkflowCrm = {
    async saveProfile(input) {
      return z.object({ leadId: z.string().nullable(), eligible: z.boolean(), reason: z.string().nullable() }).parse(await request('profiles', input));
    },
    async saveDraft(input) { return draftRecordSchema.parse(await request('drafts', input)); },
    async getDraft(key) { return draftRecordSchema.parse(await request(`drafts/${encodeURIComponent(key)}`)); },
    async followupContext(key) {
      return z.object({ draft: draftRecordSchema, evidence: candidateSchema, analysis: analysisSchema }).parse(await request(`drafts/${encodeURIComponent(key)}/context`));
    },
    async sendDraft(input) {
      try { return sendResult.parse(await request('send', input)); }
      catch (error) {
        if (error instanceof CrmError && error.status < 500) return { state: 'blocked', messageId: null, reason: `crm_${error.status}` };
        // Even a 500 can occur after acceptance. Read-only reconciliation, never resend.
        try { return sendResult.parse(await request('lookup', { key: input.key })); }
        catch { return { state: 'unknown', messageId: null }; }
      }
    },
  };
  return {
    ...crm,
    async profile(leadId: string) {
      return z.object({ candidate: candidateSchema.nullable() }).parse(await request(`profiles/${encodeURIComponent(leadId)}`));
    },
    async pendingDecisions(keys: string[]) {
      return z.object({ decisions: z.array(reviewDecisionSchema.and(z.object({ key: z.string() }))) }).parse(await request('decisions', { keys }));
    },
    async lookup(key: string) { return sendResult.parse(await request('lookup', { key })); },
    async recordReply(input: unknown) { return request('replies', input); },
  };
}
