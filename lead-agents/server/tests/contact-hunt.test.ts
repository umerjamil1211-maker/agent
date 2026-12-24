import { beforeEach, describe, expect, it, vi } from 'vitest';

const searchWeb = vi.fn();
const page = vi.fn();
vi.mock('../src/lib/db.js', () => ({ prisma: {} }));
vi.mock('../src/lib/search.js', () => ({ searchWeb: (...a: unknown[]) => searchWeb(...a), searchConfigured: () => true }));
vi.mock('../src/lib/fetcher.js', () => ({ fetcher: { page: (...a: unknown[]) => page(...a) }, isBlockedHost: () => false }));
vi.mock('../src/lib/contact.js', async (orig) => ({ ...(await orig<typeof import('../src/lib/contact.js')>()), verifyMx: async () => true }));

const { contactQueries, huntBusinessContact } = await import('../src/orchestrator/contact-hunt.js');
const { RunControl } = await import('../src/orchestrator/control.js');
const { emptyStats } = await import('../src/orchestrator/types.js');

function prospect(over: Record<string, unknown> = {}) {
  return {
    key: 'k1',
    leadType: 'business' as const,
    author: { name: 'Falcon Bakery', institution: 'Falcon Bakery', institutionDomain: 'falconbakery.ae', country: 'AE', correspondingConfirmed: false },
    paper: { title: 'x', source: 'web' as const, topics: [] },
    isBookAuthor: false,
    sources: [],
    enrichAttempts: 0,
    huntContact: true,
    ...over,
  };
}

function ctx() {
  const events: { type: string; message: string }[] = [];
  return {
    events,
    ctx: {
      runId: 'r',
      brand: { id: 'b', name: 'B', countries: [] },
      demo: false,
      control: new RunControl(),
      stats: emptyStats(5),
      fatalError: null,
      emit: async (_a: string, type: string, message: string) => {
        events.push({ type, message });
      },
    } as never,
  };
}

describe('contact hunt', () => {
  beforeEach(() => {
    searchWeb.mockReset();
    page.mockReset();
  });

  it('plans phone and email searches from different angles', () => {
    const q = contactQueries('Falcon Bakery', 'AE', 'falconbakery.ae', { phone: true, email: true });
    expect(q).toHaveLength(4);
    expect(q.some((x) => x.includes('"@falconbakery.ae"'))).toBe(true);
    // No domain of its own (or a store's, like amazon.com): its official site is searched instead.
    expect(contactQueries('Falcon Bakery', 'AE', undefined, { phone: false, email: true })).toEqual(['"Falcon Bakery" email United Arab Emirates', '"Falcon Bakery" official website contact']);
    expect(contactQueries('Ruth Ware', 'US', 'amazon.com', { phone: false, email: true }).some((x) => x.includes('@amazon'))).toBe(false);
  });

  it('runs the searches at once and takes the phone and email printed next to the name', async () => {
    searchWeb.mockResolvedValue([
      { title: 'Falcon Bakery - Dubai', url: 'https://directory.ae/falcon', snippet: 'Falcon Bakery, Al Barsha. Call +971 4 123 4567 or hello@falconbakery.ae' },
    ]);
    const p = prospect();
    const { ctx: c } = ctx();
    const found = await huntBusinessContact(p as never, c, 'phone-1');
    expect(searchWeb).toHaveBeenCalledTimes(4);
    expect(found.phones[0]?.value).toBe('+97141234567');
    expect(p.phone).toBeTruthy();
    expect((p as { email?: { value: string } }).email?.value).toBe('hello@falconbakery.ae');
    expect(page).not.toHaveBeenCalled();
  });

  it('opens a listing page that names the business when snippets show no contact', async () => {
    searchWeb.mockResolvedValue([{ title: 'Falcon Bakery | Listing', url: 'https://listings.ae/falcon-bakery', snippet: 'Falcon Bakery bakes bread in Dubai.' }]);
    page.mockResolvedValue({ ok: true, finalUrl: 'https://listings.ae/falcon-bakery', body: '<html><title>Falcon Bakery</title><body>Phone: +971 4 765 4321</body></html>' });
    const p = prospect();
    const { ctx: c } = ctx();
    const found = await huntBusinessContact(p as never, c, 'phone-1');
    expect(page).toHaveBeenCalledTimes(1);
    expect(found.phones[0]?.value).toBe('+97147654321');
  });

  it('ignores an email of another company found next to the name', async () => {
    searchWeb.mockResolvedValue([{ title: 'Falcon Bakery', url: 'https://news.ae/a', snippet: 'Falcon Bakery opened. Press: editor@news.ae' }]);
    page.mockResolvedValue({ ok: false });
    const p = prospect({ phone: { value: '+97141111111', raw: '', sourceUrl: '', sourceType: 'WEB_PAGE', isGeneric: false } });
    const { ctx: c, events } = ctx();
    const found = await huntBusinessContact(p as never, c, 'phone-1');
    expect(found.emails).toHaveLength(0);
    expect(events.some((e) => e.type === 'contact_not_found')).toBe(true);
  });
});
