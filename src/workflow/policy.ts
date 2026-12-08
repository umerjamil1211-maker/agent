import { env } from '../config/env.js';
import { policySchema, type CompanyPolicy } from '../agents/contracts.js';
import { WorkflowBlocked } from './store.js';

/**
 * The single authority for the outreach policy. Configuration that is absent,
 * unreadable or unapproved blocks work instead of letting agents guess at it.
 */
export function loadCompanyPolicy(raw: string | undefined): CompanyPolicy {
  if (!raw) throw new WorkflowBlocked('company_policy_missing');
  let policy: CompanyPolicy;
  try { policy = policySchema.parse(JSON.parse(raw)); }
  catch { throw new WorkflowBlocked('company_policy_invalid'); }
  if (!policy.approved) throw new WorkflowBlocked('company_policy_not_approved');
  return policy;
}

/** Reporting variant: monitoring must show why work is blocked without failing the request. */
export function companyPolicyStatus(raw: string | undefined = env.COMPANY_POLICY_JSON): { policy: CompanyPolicy | null; reason: string | null } {
  try { return { policy: loadCompanyPolicy(raw), reason: null }; }
  catch (error) { return { policy: null, reason: error instanceof WorkflowBlocked ? error.code : 'company_policy_invalid' }; }
}
