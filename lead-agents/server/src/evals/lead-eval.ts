import { randomUUID } from 'node:crypto';
import { analyzeProspect } from '../agents/analyst.js';
import type { BrandInfo } from '../lib/brands.js';
import type { Prospect, RunContext } from '../orchestrator/types.js';
import { EVAL_BRANDS, type Expected, type LeadCase } from './lead-cases.js';

/**
 * Lead quality harness: every golden case goes through the analyst stage exactly as in a run (the
 * competitor check's loop, then the analyst), and the outcome is scored against the right answer.
 *
 * - leak: a competitor or a no-buyer would get the brand's pitch (kept with fit >= threshold). The
 *   worst error: the harness fails on any leak.
 * - missed: a real customer was dropped. The harness fails when too many are missed.
 */

export interface CaseOutcome {
  /** competitor / not_a_buyer when the check rejected the lead, else customer. */
  role: Expected;
  fitScore: number;
  reasoning: string;
}

export type Grade = 'pass' | 'leak' | 'missed' | 'wrong_reason' | 'error';

export interface CaseResult {
  case: LeadCase;
  /** One outcome per repeat (the model is not deterministic). */
  outcomes: (CaseOutcome | { error: string })[];
  grade: Grade;
}

export interface EvalSummary {
  total: number;
  passed: number;
  leaks: number;
  missed: number;
  wrongReason: number;
  errors: number;
  /** Share of bad leads (competitor / not a buyer) kept out. */
  badBlocked: number;
  /** Share of real customers kept. */
  customersKept: number;
  ok: boolean;
}

/** A lead is kept (gets a draft) when the check let it through and its fit reaches the threshold. */
export function kept(o: CaseOutcome, threshold: number): boolean {
  return o.role === 'customer' && o.fitScore >= threshold;
}

/** Grade one outcome against the right answer. */
export function gradeOutcome(expected: Expected, o: CaseOutcome, threshold: number): Grade {
  if (expected === 'customer') return kept(o, threshold) ? 'pass' : 'missed';
  if (kept(o, threshold)) return 'leak';
  // Kept out, but for another reason: a competitor caught only by a low fit score is luck, not the rule.
  return o.role === expected || o.role !== 'customer' ? 'pass' : 'wrong_reason';
}

/** The case's grade over its repeats: the worst one counts (a leak in any repeat is a leak). */
export function gradeCase(expected: Expected, outcomes: CaseResult['outcomes'], threshold: number): Grade {
  const order: Grade[] = ['error', 'leak', 'missed', 'wrong_reason', 'pass'];
  const grades = outcomes.map((o) => ('error' in o ? 'error' : gradeOutcome(expected, o, threshold)));
  return order.find((g) => grades.includes(g)) ?? 'pass';
}

export function summarize(results: CaseResult[], minCustomersKept = 0.8): EvalSummary {
  const count = (g: Grade) => results.filter((r) => r.grade === g).length;
  const bad = results.filter((r) => r.case.expected !== 'customer');
  const good = results.filter((r) => r.case.expected === 'customer');
  const badBlocked = bad.length ? bad.filter((r) => r.grade !== 'leak' && r.grade !== 'error').length / bad.length : 1;
  const customersKept = good.length ? good.filter((r) => r.grade === 'pass').length / good.length : 1;
  const summary = {
    total: results.length,
    passed: count('pass'),
    leaks: count('leak'),
    missed: count('missed'),
    wrongReason: count('wrong_reason'),
    errors: count('error'),
    badBlocked,
    customersKept,
  };
  return { ...summary, ok: summary.leaks === 0 && summary.errors === 0 && customersKept >= minCustomersKept };
}

/** The prospect a run would hand the analyst for this case. */
export function prospectForCase(c: LeadCase, site: string): Prospect {
  return {
    key: randomUUID(),
    leadType: 'business',
    website: c.website,
    jobTitle: c.role,
    siteAbout: site,
    author: { name: c.organisation, institution: c.organisation, correspondingConfirmed: false },
    paper: { title: c.signal, source: 'web', topics: [] },
    isBookAuthor: false,
    sources: [
      { url: `${c.website.replace(/\/$/, '')}/news`, type: 'SEARCH', title: c.signal },
      { url: c.website, type: 'WEB_PAGE', title: c.organisation },
    ],
    enrichAttempts: 1,
  };
}

function evalContext(brand: BrandInfo): RunContext {
  return {
    runId: 'eval',
    brand,
    demo: true,
    fatalError: null,
    emit: async () => undefined,
  } as unknown as RunContext;
}

/** Run one case through the analyst stage and read what the pipeline would do with it. */
export async function runCase(c: LeadCase, site: string = c.site): Promise<CaseOutcome> {
  const brand = EVAL_BRANDS[c.brand];
  if (!brand) throw new Error(`Unknown eval brand ${c.brand}`);
  const analysis = await analyzeProspect(prospectForCase(c, site), evalContext(brand));
  const role: Expected = analysis.competitor ? (/^Not a buyer/i.test(analysis.competitor) ? 'not_a_buyer' : 'competitor') : 'customer';
  return { role, fitScore: analysis.fitScore, reasoning: analysis.reasoning };
}
