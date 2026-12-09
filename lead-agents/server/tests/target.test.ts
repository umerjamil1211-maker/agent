import { describe, expect, it } from 'vitest';
import { RunControl } from '../src/orchestrator/control.js';
import { LeadTarget } from '../src/orchestrator/target.js';

describe('LeadTarget', () => {
  it('counts only qualified leads and reports when the goal is reached', async () => {
    const reached: number[] = [];
    const target = new LeadTarget(2, (n) => reached.push(n));
    const control = new RunControl();
    expect(await target.waitForRoom(control)).toBe(true);
    target.start('a');
    target.start('b');
    target.settle('a', false); // rejected or no usable contact: does not count
    expect(target.accepted).toBe(0);
    target.settle('b', true);
    target.start('c');
    target.settle('c', true);
    expect(target.reached).toBe(true);
    expect(reached).toEqual([1, 2]);
    expect(await target.waitForRoom(control)).toBe(false);
  });

  it('waits while enough authors are in flight, then continues if one fails', async () => {
    const target = new LeadTarget(1);
    const control = new RunControl();
    target.start('a');
    const waiting = target.waitForRoom(control);
    setTimeout(() => target.settle('a', false), 50);
    expect(await waiting).toBe(true);
  });

  it('ignores settling an author twice', () => {
    const target = new LeadTarget(3);
    target.start('a');
    target.settle('a', true);
    target.settle('a', true);
    expect(target.accepted).toBe(1);
  });
});

import { isFatalError } from '../src/orchestrator/types.js';

describe('isFatalError', () => {
  it('stops on a bad key or an empty account, not on a plain rate limit', () => {
    expect(isFatalError({ status: 401, message: 'Incorrect API key' })).toBe(true);
    expect(isFatalError({ status: 429, code: 'insufficient_quota', message: 'quota' })).toBe(true);
    expect(isFatalError({ status: 429, message: '429 You have no credits remaining. Add credits to continue' })).toBe(true);
    expect(isFatalError({ status: 429, code: 'rate_limit_exceeded', message: 'Rate limit reached for requests' })).toBe(false);
    expect(isFatalError(new Error('fetch failed'))).toBe(false);
  });
});
