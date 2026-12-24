import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({ prisma: {} }));
const { isTransientError, noAddressIssue, checkBrandDraft } = await import('../src/agents/outreach.js');

describe('outreach agent', () => {
  it('treats a dropped connection as worth another try, and a bad request or key as not', () => {
    expect(isTransientError(new Error('terminated'))).toBe(true);
    expect(isTransientError(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } }))).toBe(true);
    expect(isTransientError({ status: 503, message: 'overloaded' })).toBe(true);
    expect(isTransientError({ status: 400, message: 'bad request' })).toBe(false);
    expect(isTransientError(new Error('Unexpected token in JSON'))).toBe(false);
  });

  it('flags a brand with no postal address with the one message the writer leaves for the team', () => {
    const brand = { id: 'b1', name: 'Acme', address: null, engine: 'web' } as never;
    const issues = checkBrandDraft(brand, { paperTitle: '', leadType: 'business' } as never, { subject: 'Hi', body: 'Hello there' });
    expect(issues[0]).toBe(noAddressIssue(brand));
  });
});
