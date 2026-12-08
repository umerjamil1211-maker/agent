import { describe, expect, it } from 'vitest';
import { loadCompanyPolicy } from '../src/workflow/dependencies.js';

describe('production workflow configuration', () => {
  it('fails closed until real business policy is supplied and approved', () => {
    expect(() => loadCompanyPolicy(undefined)).toThrow('company_policy_missing');
    expect(() => loadCompanyPolicy('{}')).toThrow('company_policy_invalid');
    expect(() => loadCompanyPolicy(JSON.stringify({ approved: false, countries: ['AE'], minimumScore: 3, services: [{ id: 'editing', description: 'Editing' }], signature: 'Example' }))).toThrow('company_policy_not_approved');
  });
  it('uses explicit services and country policy without inventing configuration', () => {
    const policy = { approved: true, countries: ['AE', 'SA'], minimumScore: 4, services: [{ id: 'editing', description: 'Authorized service' }], signature: 'Approved signature' };
    expect(loadCompanyPolicy(JSON.stringify(policy))).toEqual(policy);
  });
});
