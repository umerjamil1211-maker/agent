import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({ prisma: {} }));

const { instructionsSayLinksOnly, invalidSourceLinks, wantsLinksOnly } = await import('../src/lib/source-links.js');
const { guessNextPage, linkProblem } = await import('../src/orchestrator/source-links.js');
const { nextLink, textParts } = await import('../src/agents/web-hunter.js');

describe('links only', () => {
  it('reads "only on this link" in the instructions', () => {
    expect(instructionsSayLinksOnly('go on recent published books. Find their author name.\nonly on this link\n"https://www.amazon.com/s?k=kindle"')).toBe(true);
    expect(instructionsSayLinksOnly('Search only these sites for leads')).toBe(true);
    expect(instructionsSayLinksOnly('Use the links only')).toBe(true);
    expect(instructionsSayLinksOnly("Don't search anywhere else")).toBe(true);
    expect(instructionsSayLinksOnly('Find only schools in Lahore')).toBe(false);
    expect(instructionsSayLinksOnly('Search authors and professors who publish often')).toBe(false);
  });

  it('is on with a link and the switch or the instructions, never without a link', () => {
    expect(wantsLinksOnly(['https://a.com'], true, [])).toBe(true);
    expect(wantsLinksOnly(['https://a.com'], false, [{ all: 'only on this link' }])).toBe(true);
    expect(wantsLinksOnly(['https://a.com'], false, [{ writer: 'only on this link' }])).toBe(false);
    expect(wantsLinksOnly([], true, [{ all: 'only on this link' }])).toBe(false);
    expect(wantsLinksOnly(['https://a.com'], false, [{ all: 'find schools' }])).toBe(false);
  });

  it('reports links that are not web addresses', () => {
    expect(invalidSourceLinks(['https://amazon.com/s?k=x', 'amazon kindle', '', 'yellowpages.ae'])).toEqual(['amazon kindle']);
  });
});

describe('link pages', () => {
  it('guesses the next page of a search address', () => {
    expect(guessNextPage('https://www.amazon.com/s?k=kindle+ebooks', 2)).toBe('https://www.amazon.com/s?k=kindle+ebooks&page=2');
    expect(guessNextPage('https://site.com/list?page=2&q=a', 3)).toBe('https://site.com/list?page=3&q=a');
    expect(guessNextPage('https://site.com/members', 2)).toBeUndefined();
  });

  it('finds the "Next" link of a listing on the same site', () => {
    const links = [
      { text: 'Previous', href: 'https://shop.com/s?k=a&page=1' },
      { text: 'Next', href: 'https://shop.com/s?k=a&page=2' },
      { text: 'Next', href: 'https://other.com/x' },
    ];
    expect(nextLink(links, 'https://shop.com/s?k=a')).toBe('https://shop.com/s?k=a&page=2');
    expect(nextLink([{ text: 'Next', href: 'https://other.com/2' }], 'https://shop.com/s')).toBeUndefined();
  });

  it('says why a link cannot be used', () => {
    expect(linkProblem({ ok: false, status: 404, body: '' }, 0)).toMatch(/does not exist.*wrong/);
    expect(linkProblem({ ok: false, status: 403, body: '' }, 0)).toMatch(/login or blocks robots/);
    expect(linkProblem({ ok: false, status: 0, reason: 'site unreachable', body: '' }, 0)).toMatch(/site unreachable: the link is wrong or the site is down/);
    expect(linkProblem({ ok: true, status: 200, body: '<html></html>' }, 20)).toMatch(/almost empty/);
    expect(linkProblem({ ok: true, status: 200, body: 'x' }, 5000)).toBeNull();
  });

  it('cuts a long page into parts so names past the menus are read', () => {
    const text = `${'Menu item\n'.repeat(700)}Book by Freida McFadden\n${'x'.repeat(5000)}`;
    const parts = textParts(text, 6000, 4);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.some((p) => p.includes('Freida McFadden'))).toBe(true);
    expect(textParts('short page', 6000, 4)).toEqual(['short page']);
  });
});

describe('more from the same link', async () => {
  const { listingVariants, hasListing } = await import('../src/orchestrator/source-links.js');
  const { plainQuery } = await import('../src/lib/search.js');
  const { fromTeamList } = await import('../src/agents/qualifier.js');
  const { competitorPrompt } = await import('../src/agents/competitor-check.js');

  it('reads a store search in its other orders, newest first', () => {
    const v = listingVariants('https://www.amazon.com/s?k=kindle+ebooks&page=3');
    expect(v[0]).toEqual({ url: 'https://www.amazon.com/s?k=kindle+ebooks&s=date-desc-rank', label: 'newest first' });
    expect(v.length).toBeGreaterThan(2);
    expect(listingVariants('https://yellowpages.ae/category/restaurants')).toEqual([]);
  });

  it('stops at a listing page with only menus left', () => {
    expect(hasListing({ text: 'x'.repeat(2700) })).toBe(false);
    expect(hasListing({ text: 'x'.repeat(14000) })).toBe(true);
  });

  it('turns a refused query pattern into plain words', () => {
    expect(plainQuery('"@jodipicoult.com"')).toBe('jodipicoult.com');
    expect(plainQuery('"Ruth Ware" email United States')).toBe('Ruth Ware email United States');
  });

  it('keeps every lead of the team list past the fit score, only in a links-only run', () => {
    expect(fromTeamList({ sourceQuery: 'Your link: amazon.com/s · page 2' }, { brand: { linksOnly: true } })).toBe(true);
    expect(fromTeamList({ sourceQuery: 'Your link: amazon.com/s' }, { brand: { linksOnly: false } })).toBe(false);
    expect(fromTeamList({ sourceQuery: 'authors 2026 USA' }, { brand: { linksOnly: true } })).toBe(false);
  });

  it('tells the competitor check that authors are customers of a publishing service', () => {
    const prompt = competitorPrompt({ name: 'neon', websiteUrl: 'https://x.com', services: [{ name: 'Book Cover Design' }], idealCustomers: [], buyingSignals: [], summary: null, instructions: { category: {}, brand: {} } } as never);
    expect(prompt).toMatch(/authors, novelists, writers.*are CUSTOMERS/s);
  });
});
