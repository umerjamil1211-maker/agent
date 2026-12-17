import { describe, expect, it } from 'vitest';
import { applyGuard } from '../src/agents/search-guard.js';

const plan = ['hospital chain Pakistan digital transformation 2026', 'private school Lahore new campus 2026', 'construction company Karachi tender'];

describe('applyGuard', () => {
  it('drops searches that break the instructions and adds the replacements', () => {
    const result = applyGuard(
      plan,
      [
        { index: 1, follows: false },
        { index: 2, follows: true },
        { index: 3, follows: false },
      ],
      [
        { query: 'school admissions open Karachi 2026', why: '' },
        { query: 'private school Lahore new campus 2026', why: 'repeat' },
        { query: 'school ERP software company Pakistan site:linkedin.com', why: '' },
      ],
    );
    expect(result.dropped).toEqual([plan[0], plan[2]]);
    expect(result.queries).toEqual(['private school Lahore new campus 2026', 'school admissions open Karachi 2026']);
    expect(result.added).toEqual(['school admissions open Karachi 2026']);
  });

  it('keeps the plan when the model leaves nothing to search', () => {
    const result = applyGuard(plan, plan.map((_, i) => ({ index: i + 1, follows: false })), []);
    expect(result).toEqual({ queries: plan, dropped: [], added: [] });
  });
});
