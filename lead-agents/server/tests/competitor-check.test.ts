import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrandInfo } from '../src/lib/brands.js';

const replies: unknown[] = [];
const calls: unknown[][] = [];
vi.mock('../src/lib/llm.js', () => ({
  parseStructured: vi.fn(async (_schema: unknown, _name: string, messages: unknown[]) => {
    calls.push([...messages]);
    return replies.shift();
  }),
}));

const { checkCompetitor, competitorReason, needsAnotherRound, sellerHints, serviceTerms, settleVerdict } = await import('../src/agents/competitor-check.js');

const brand = {
  name: 'PROCESS IQ TECH',
  websiteUrl: 'https://www.processiqtech.com',
  services: [
    { key: 'custom_erp_systems', name: 'Custom ERP Systems' },
    { key: 'crm_solutions', name: 'CRM Solutions' },
    { key: 'fleet_tracking', name: 'Fleet Tracking' },
    { key: 'patient_management', name: 'Patient Management' },
  ],
  summary: 'Builds custom ERP, CRM and fleet tracking software.',
  idealCustomers: ['builders', 'hospitals'],
  buyingSignals: [],
  instructions: { category: {}, brand: {} },
} as unknown as BrandInfo;

const verdict = (role: 'customer' | 'competitor' | 'not_a_buyer', confidence = 90) => ({ theySell: 'x', role, confidence, quote: '', reason: 'r' });

beforeEach(() => {
  replies.length = 0;
  calls.length = 0;
});

describe('competitor check: code hints', () => {
  it('reads the telling words of the brand services', () => {
    const terms = serviceTerms(brand);
    expect(terms).toContain('erp');
    expect(terms).toContain('crm');
    expect(terms).toContain('fleet tracking');
    expect(terms).not.toContain('systems');
    expect(terms).not.toContain('solutions');
  });

  it('flags a software house that sells the same services', () => {
    const hints = sellerHints({ organisation: 'Carbonteq', signal: 'Specializes in end-to-end software development', siteAbout: 'Carbonteq | Software house. We build custom ERP and CRM platforms for enterprises.' }, brand);
    expect(hints[0]).toMatch(/names the client's services \(.*erp.*\) and describes them as a seller/i);
  });

  it('flags hiring for the work the brand does, and pages that only write about the field', () => {
    expect(sellerHints({ organisation: 'Bit & Bytes', signal: 'Hiring a Senior Full-Stack Python Engineer' }, brand).join(' ')).toMatch(/hire people who do/);
    expect(sellerHints({ organisation: 'PakTechJobs', signal: 'Publishes public salary tables by role' }, brand).join(' ')).toMatch(/publish about the field/);
  });

  it('finds nothing on a real buyer', () => {
    expect(sellerHints({ organisation: 'Bahria Town', signal: 'Develops large residential communities', siteAbout: 'Bahria Town. Luxury homes, apartments and commercial plots in Karachi and Lahore.' }, brand)).toEqual([]);
  });
});

describe('competitor check: the loop', () => {
  it('stops after one round when the judge is sure and code found nothing', () => {
    expect(needsAnotherRound([verdict('customer', 90)], [])).toBe(false);
    expect(needsAnotherRound([verdict('competitor', 90)], ['hint'])).toBe(false);
  });

  it('asks the critic when the judge says customer against code hints, or is unsure', () => {
    expect(needsAnotherRound([verdict('customer', 90)], ['hint'])).toBe(true);
    expect(needsAnotherRound([verdict('customer', 60)], [])).toBe(true);
  });

  it('stops when two rounds agree, runs a third when they disagree, never more than three', () => {
    expect(needsAnotherRound([verdict('customer'), verdict('customer')], ['hint'])).toBe(false);
    expect(needsAnotherRound([verdict('customer'), verdict('competitor')], ['hint'])).toBe(true);
    expect(needsAnotherRound([verdict('customer'), verdict('competitor'), verdict('customer')], ['hint'])).toBe(false);
  });

  it('settles by majority, a tie goes to competitor', () => {
    expect(settleVerdict([verdict('customer'), verdict('competitor'), verdict('customer')]).role).toBe('customer');
    expect(settleVerdict([verdict('customer'), verdict('competitor')]).role).toBe('competitor');
    expect(settleVerdict([verdict('competitor'), verdict('customer'), verdict('competitor')]).role).toBe('competitor');
    expect(settleVerdict([verdict('customer'), verdict('not_a_buyer')]).role).toBe('not_a_buyer');
  });

  it('the critic overturns a wrong "customer" for a software house', async () => {
    replies.push(
      { theySell: 'software development', role: 'customer', confidence: 80, quote: '', reason: 'hiring, may need ERP' },
      { theySell: 'custom software and ERP for enterprises', role: 'competitor', confidence: 95, quote: 'We build custom ERP and CRM platforms', reason: 'sells ERP' },
      { theySell: 'custom software and ERP for enterprises', role: 'competitor', confidence: 95, quote: 'We build custom ERP and CRM platforms', reason: 'sells ERP' },
    );
    const check = await checkCompetitor({ organisation: 'Carbonteq', signal: 'Hiring engineers', siteAbout: 'Software house. We build custom ERP and CRM platforms.' }, brand);
    expect(check.reject).toBe(true);
    expect(check.verdict.role).toBe('competitor');
    expect(check.rounds).toHaveLength(3);
    // The critic was shown the code's hints.
    const critic = JSON.stringify(calls[1]);
    expect(critic).toMatch(/Argue against your previous answer/);
    expect(critic).toMatch(/names the client's services/);
    expect(competitorReason(check, brand.name)).toBe('Competitor of PROCESS IQ TECH: custom software and ERP for enterprises');
  });

  it('keeps a real customer after one sure round', async () => {
    replies.push({ theySell: 'housing communities', role: 'customer', confidence: 92, quote: 'Luxury homes', reason: 'builder' });
    const check = await checkCompetitor({ organisation: 'Bahria Town', signal: 'New phase launched', siteAbout: 'Bahria Town. Luxury homes and plots.' }, brand);
    expect(check.reject).toBe(false);
    expect(check.rounds).toHaveLength(1);
  });
});
