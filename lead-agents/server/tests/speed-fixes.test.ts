import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.mock('undici', () => ({ fetch: (...args: unknown[]) => fetchMock(...args) }));
vi.mock('../src/lib/db.js', () => ({
  prisma: { pageCache: { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => undefined) } },
}));

const { fetcher, QuotaExceededError } = await import('../src/lib/fetcher.js');
const { pickWork } = await import('../src/agents/linkedin/scout.js');
const { RunControl, StopSignal } = await import('../src/orchestrator/control.js');
const { LeadTarget } = await import('../src/orchestrator/target.js');

function response(status: number, headers: Record<string, string> = {}, body = '{}') {
  return new Response(body, { status, headers: { 'content-type': 'application/json', ...headers } });
}

describe('API quota circuit breaker', () => {
  beforeEach(() => fetchMock.mockReset());

  it('stops calling a host whose daily quota is used up, instead of failing every author', async () => {
    fetchMock.mockResolvedValue(response(429, { 'retry-after': '3600' }));
    await expect(fetcher.json('https://quota-test.example.org/a')).rejects.toBeInstanceOf(QuotaExceededError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Later calls fail at once, with no request sent.
    await expect(fetcher.json('https://quota-test.example.org/b')).rejects.toThrow(/rate limit reached: requests resume in about 60 min/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetcher.quotaBlockedUntil('quota-test.example.org')).toBeInstanceOf(Date);
  });

  it('treats X-RateLimit-Remaining: 0 as a used-up quota', async () => {
    fetchMock.mockResolvedValue(response(429, { 'x-ratelimit-remaining': '0' }));
    await expect(fetcher.json('https://quota-test-2.example.org/a')).rejects.toBeInstanceOf(QuotaExceededError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits out a short burst limit and retries', async () => {
    fetchMock.mockResolvedValueOnce(response(429, { 'retry-after': '0' })).mockResolvedValueOnce(response(200, {}, '{"ok":true}'));
    await expect(fetcher.json('https://burst-test.example.org/a')).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetcher.quotaBlockedUntil('burst-test.example.org')).toBeUndefined();
  }, 10_000);
});

describe('pickWork', () => {
  const work = (id: string, title: string, date: string) => ({ id, display_name: title, publication_date: date });
  const recent = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);

  it('prefers a recent paper in the niche, then any paper in the niche, then the latest', () => {
    const works = [work('1', 'Concrete curing', recent), work('2', 'Pharmacology of statins', '2019-01-01'), work('3', 'Pharmacology review', recent)];
    expect(pickWork(works, 'pharmacology', 60)?.id).toBe('3');
    expect(pickWork(works.slice(0, 2), 'pharmacology', 60)?.id).toBe('2');
    expect(pickWork(works.slice(0, 1), 'pharmacology', 60)?.id).toBe('1');
    expect(pickWork([], 'pharmacology', 60)).toBeNull();
  });
});

describe('Stop during discovery', () => {
  it('waitForRoom stops the loop even when there is room for more authors', async () => {
    const control = new RunControl();
    const target = new LeadTarget(20);
    control.stop();
    await expect(target.waitForRoom(control)).rejects.toBeInstanceOf(StopSignal);
  });
});
