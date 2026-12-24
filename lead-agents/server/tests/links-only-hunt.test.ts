import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({ prisma: {} }));
vi.mock('../src/events/agents.js', () => ({ updateAgent: vi.fn(), configureWorkers: vi.fn(), workerStart: vi.fn(), workerEnd: vi.fn() }));

const pages = new Map<string, { ok: boolean; status: number; reason?: string; text: string; title: string; next?: string }>();
vi.mock('../src/lib/fetcher.js', () => ({
  fetcher: {
    page: vi.fn(async (url: string) => {
      const p = pages.get(url);
      return p ? { ok: p.ok, status: p.status, reason: p.reason, body: p.text, url, finalUrl: url } : { ok: false, status: 0, reason: 'site unreachable from this server', body: '', url, finalUrl: url };
    }),
  },
}));
const searchWeb = vi.fn(async () => []);
vi.mock('../src/lib/search.js', () => ({ searchWeb }));
vi.mock('../src/agents/link-scout.js', () => ({ planLinkSearches: vi.fn(async () => ['new releases']) }));
vi.mock('../src/agents/site-mapper.js', async (importOriginal) => ({ ...(await importOriginal<object>()), planSite: vi.fn(async () => ({ priority: new Map(), summary: '' })) }));
const spotCandidates = vi.fn(async (page: { url: string }) => [{ company: `Author of ${page.url}`, signal: 'New book', sourceUrl: page.url, sourceTitle: 't' }]);
vi.mock('../src/agents/web-hunter.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/agents/web-hunter.js')>();
  return {
    ...real,
    spotCandidates,
    readSitePage: vi.fn(async (url: string) => {
      const p = pages.get(url);
      return p?.ok ? { url, title: p.title, text: p.text, emails: [], phones: [], outbound: [], next: p.next } : null;
    }),
  };
});

const { huntSourceLinks } = await import('../src/orchestrator/source-links.js');
const { LeadTarget } = await import('../src/orchestrator/target.js');
const { WorkerPool } = await import('../src/orchestrator/workers.js');

function context(links: string[]) {
  const events: { type: string; message: string; level?: string }[] = [];
  return {
    events,
    ctx: {
      brand: { name: 'neon', websiteUrl: 'https://neon.com', sourceLinks: links, services: [{ name: 'Book Cover Design' }], linksOnly: true },
      stats: { errors: 0 },
      control: { stopped: false, checkpoint: async () => undefined },
      emit: async (_agent: string, type: string, message: string, opts: { level?: string } = {}) => {
        events.push({ type, message, level: opts.level });
      },
    } as never,
  };
}

const listing = (n: number) => `Kindle ebooks page ${n}\n${'A novel by Some Author. '.repeat(200)} ${n}`;

describe('huntSourceLinks, links only', () => {
  beforeEach(() => {
    pages.clear();
    searchWeb.mockClear();
    spotCandidates.mockClear();
  });

  it('reports a broken link as an error and searches nothing', async () => {
    const { ctx, events } = context(['https://broken.example.com/list']);
    pages.set('https://broken.example.com/list', { ok: false, status: 404, text: '', title: '' });
    const pursue = vi.fn(async () => undefined);
    const result = await huntSourceLinks(ctx, { scouts: new WorkerPool('scout', 2), target: new LeadTarget(10), pursue, posts: new Map(), only: true });
    expect(result.usable).toBe(0);
    expect(result.broken[0]).toMatch(/does not exist/);
    expect(events.find((e) => e.type === 'link_broken')?.level).toBe('error');
    expect(searchWeb).not.toHaveBeenCalled();
    expect(pursue).not.toHaveBeenCalled();
  });

  it('reads the link page after page until a page repeats', async () => {
    const base = 'https://www.amazon.com/s?k=kindle+ebooks';
    const { ctx, events } = context([base]);
    pages.set(base, { ok: true, status: 200, text: listing(1), title: 'Amazon.com : kindle ebooks' });
    pages.set(`${base}&page=2`, { ok: true, status: 200, text: listing(2), title: 'p2', next: `${base}&page=3` });
    pages.set(`${base}&page=3`, { ok: true, status: 200, text: listing(2), title: 'p3 (same as p2)' });
    const pursue = vi.fn(async () => undefined);
    const result = await huntSourceLinks(ctx, { scouts: new WorkerPool('scout', 2), target: new LeadTarget(50), pursue, posts: new Map(), only: true });
    expect(result.usable).toBe(1);
    expect(result.broken).toEqual([]);
    expect(events.some((e) => e.type === 'link_ok')).toBe(true);
    // Page 1 and page 2 read; page 3 repeats page 2 and stops the listing.
    expect(spotCandidates).toHaveBeenCalledTimes(2);
    expect(spotCandidates.mock.calls[0]![2]).toEqual({ parts: 4, teamList: true });
    expect(pursue).toHaveBeenCalledTimes(2);
    expect(result.spotted).toBe(2);
  });
});
