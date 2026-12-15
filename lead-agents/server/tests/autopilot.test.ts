import { describe, expect, it } from 'vitest';
import { autopilotDue, nextAutoRun } from '../src/orchestrator/autopilot.js';
import { scoreSearches } from '../src/routes/sources.js';

// Tuesday 15 December 2026, local time.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const weekdays = { autoRun: true, autoRunDays: [1, 2, 3, 4, 5], autoRunHour: 9, lastAutoRunAt: null as Date | null };

describe('autopilot schedule', () => {
  it('is due on a chosen day once its hour has come, and only once that day', () => {
    expect(autopilotDue(weekdays, at(15, 8, 59))).toBe(false);
    expect(autopilotDue(weekdays, at(15, 9, 0))).toBe(true);
    // A server that was off at 9 catches up later the same day.
    expect(autopilotDue(weekdays, at(15, 14))).toBe(true);
    expect(autopilotDue({ ...weekdays, lastAutoRunAt: at(15, 9, 1) }, at(15, 14))).toBe(false);
    expect(autopilotDue({ ...weekdays, lastAutoRunAt: at(14, 9, 1) }, at(15, 9, 5))).toBe(true);
  });

  it('is never due when off, or on a day not chosen', () => {
    expect(autopilotDue({ ...weekdays, autoRun: false }, at(15, 10))).toBe(false);
    expect(autopilotDue(weekdays, at(19, 10))).toBe(false); // Saturday
  });

  it('names the next start', () => {
    expect(nextAutoRun(weekdays, at(15, 7))).toEqual(at(15, 9));
    expect(nextAutoRun({ ...weekdays, lastAutoRunAt: at(15, 9) }, at(15, 12))).toEqual(at(16, 9));
    expect(nextAutoRun({ ...weekdays, lastAutoRunAt: at(18, 9) }, at(18, 12))).toEqual(at(21, 9)); // Friday -> Monday
    expect(nextAutoRun({ ...weekdays, autoRun: false }, at(15, 7))).toBeNull();
    expect(nextAutoRun({ ...weekdays, autoRunDays: [] }, at(15, 7))).toBeNull();
  });
});

describe('search scores', () => {
  it('counts leads, qualified and emailed per search, matching the search case-insensitively', () => {
    const scores = scoreSearches([
      { sourceQuery: 'Hotel opening Dubai', status: 'QUALIFIED', _count: { _all: 3 } },
      { sourceQuery: 'hotel opening dubai', status: 'CONTACTED', _count: { _all: 2 } },
      { sourceQuery: 'Hotel opening Dubai', status: 'REJECTED', _count: { _all: 4 } },
      { sourceQuery: null, status: 'QUALIFIED', _count: { _all: 9 } },
    ]);
    expect(scores).toEqual({ 'hotel opening dubai': { leads: 9, qualified: 5, contacted: 2 } });
  });
});

describe('known errors', () => {
  it('says the model is offline instead of printing ngrok’s page', async () => {
    const { errorMessage } = await import('../src/lib/util.js');
    const raw = new Error('404 The endpoint slicer-degraded-kindle.ngrok-free.dev is offline.\r\n\r\nERR_NGROK_3200\r\n');
    expect(errorMessage(raw)).toBe(
      'The AI model is offline: its ngrok tunnel (slicer-degraded-kindle.ngrok-free.dev) is not running. Start the model server and ngrok on the model computer, then try again.',
    );
    expect(errorMessage(new Error('Could not read x'))).toBe('Could not read x');
  });
});
