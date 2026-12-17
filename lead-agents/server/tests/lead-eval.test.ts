import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Expected } from '../src/evals/lead-cases.js';

/** A fake model: the competitor checker answers `answer(case site)`, the analyst gives fit 80. */
let answer: (site: string) => Expected = () => 'customer';
vi.mock('../src/lib/llm.js', () => ({
  parseStructured: vi.fn(async (_schema: unknown, name: string, messages: { role: string; content: string }[]) => {
    const lead = messages[1]!.content;
    if (name === 'competitor_check') return { theySell: 'x', role: answer(lead), confidence: 95, quote: '', reason: 'fake' };
    const sources = (JSON.parse(lead) as { allowedSources: { url: string }[] }).allowedSources;
    return { leadSells: 'x', relevantServices: [], evidence: [{ claim: 'c', sourceUrl: sources[0]!.url }], fitScore: 80, reasoning: 'fake' };
  }),
}));

const { LEAD_CASES } = await import('../src/evals/lead-cases.js');
const { gradeCase, gradeOutcome, runCase, summarize } = await import('../src/evals/lead-eval.js');

async function runAll() {
  const results = [];
  for (const c of LEAD_CASES) {
    const outcomes = [await runCase(c)];
    results.push({ case: c, outcomes, grade: gradeCase(c.expected, outcomes, 60) });
  }
  return summarize(results);
}

beforeEach(() => {
  answer = () => 'customer';
});

describe('lead quality harness: grading', () => {
  it('a competitor that would get the pitch is a leak; a dropped customer is missed', () => {
    expect(gradeOutcome('competitor', { role: 'customer', fitScore: 75, reasoning: '' }, 60)).toBe('leak');
    expect(gradeOutcome('competitor', { role: 'competitor', fitScore: 0, reasoning: '' }, 60)).toBe('pass');
    expect(gradeOutcome('competitor', { role: 'customer', fitScore: 40, reasoning: '' }, 60)).toBe('wrong_reason');
    expect(gradeOutcome('customer', { role: 'competitor', fitScore: 0, reasoning: '' }, 60)).toBe('missed');
    expect(gradeOutcome('customer', { role: 'customer', fitScore: 50, reasoning: '' }, 60)).toBe('missed');
  });

  it('the worst repeat counts', () => {
    const ok = { role: 'competitor' as const, fitScore: 0, reasoning: '' };
    const bad = { role: 'customer' as const, fitScore: 80, reasoning: '' };
    expect(gradeCase('competitor', [ok, bad, ok], 60)).toBe('leak');
    expect(gradeCase('competitor', [ok, { error: 'x' }], 60)).toBe('error');
  });

  it('has cases of every kind for each brand', () => {
    for (const brand of ['processiq', 'webstudio']) {
      const kinds = new Set(LEAD_CASES.filter((c) => c.brand === brand).map((c) => c.expected));
      expect([...kinds].sort()).toEqual(['competitor', 'customer', 'not_a_buyer']);
    }
    expect(new Set(LEAD_CASES.map((c) => c.id)).size).toBe(LEAD_CASES.length);
  });
});

describe('lead quality harness: end to end through the analyst stage', () => {
  it('fails a model that calls every lead a customer', async () => {
    const s = await runAll();
    expect(s.ok).toBe(false);
    expect(s.leaks).toBe(LEAD_CASES.filter((c) => c.expected !== 'customer').length);
  });

  it('passes a model that tells sellers from buyers', async () => {
    const byOrg = new Map(LEAD_CASES.map((c) => [c.organisation, c.expected]));
    answer = (lead) => byOrg.get((JSON.parse(lead) as { organisation: string }).organisation) ?? 'customer';
    const s = await runAll();
    expect(s).toMatchObject({ ok: true, leaks: 0, missed: 0, errors: 0, badBlocked: 1, customersKept: 1 });
  });
});
