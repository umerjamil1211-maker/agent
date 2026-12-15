import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({ prisma: {} }));

import { agentStates, updateAgent } from '../src/events/agents.js';
import { bus, type StreamMessage } from '../src/events/bus.js';
import { withBrand } from '../src/lib/brand-context.js';
import { parseServices, serviceKey, slugify, type BrandInfo } from '../src/lib/brands.js';
import { cleanPlan, cleanQueries } from '../src/agents/strategist.js';
import { cleanCandidates, decodeEntities, inboxRank, localizedQueries, looksLikeOwnSite, nameTokens, readableResult, type WebPage } from '../src/agents/web-hunter.js';
import { checkBrandDraft, outreachPrompt } from '../src/agents/outreach.js';
import { draftFooter } from '../src/agents/draft-rules.js';
import { normalizeCountryCodes } from '../src/lib/regions.js';

const brand: BrandInfo = {
  id: 'brand_it',
  name: 'Pixel Forge',
  websiteUrl: 'https://pixelforge.ae',
  categoryId: 'cat_it',
  categoryName: 'IT & web development',
  engine: 'web',
  services: [
    { key: 'web_design', name: 'Web design' },
    { key: 'mobile_apps', name: 'Mobile apps' },
  ],
  senderName: 'The Pixel Forge team',
  address: 'Office 12, Dubai Internet City, Dubai',
  summary: 'A Dubai web agency building websites and apps for restaurants and retailers.',
  idealCustomers: ['restaurants opening new branches'],
  buyingSignals: ['opening a new branch'],
};

describe('brands', () => {
  it('turns names into slugs and service keys', () => {
    expect(slugify('MacWill Publishers!')).toBe('macwill-publishers');
    expect(serviceKey('Web design & SEO')).toBe('web_design_seo');
    expect(parseServices(['Web design', { key: 'apps', name: 'Mobile apps' }, 'Web design', ''])).toEqual([
      { key: 'web_design', name: 'Web design' },
      { key: 'apps', name: 'Mobile apps' },
    ]);
  });

  it('keeps every brand’s agent team apart', () => {
    withBrand('brand_a', () => updateAgent('scout', { status: 'running', currentTask: 'A searching' }));
    withBrand('brand_b', () => updateAgent('scout', { status: 'error', currentTask: 'B failed' }));
    expect(agentStates('brand_a').find((a) => a.key === 'scout')).toMatchObject({ status: 'running', currentTask: 'A searching' });
    expect(agentStates('brand_b').find((a) => a.key === 'scout')).toMatchObject({ status: 'error', currentTask: 'B failed' });
    expect(agentStates('brand_c').find((a) => a.key === 'scout')?.status).toBe('idle');
  });

  it('tags stream messages with the brand of the work running now', () => {
    const seen: StreamMessage[] = [];
    const listener = (m: StreamMessage) => seen.push(m);
    bus.on('message', listener);
    withBrand('brand_x', () => bus.publish({ kind: 'token', payload: { draftId: 'd', leadId: 'l', token: 'hi' } }));
    bus.publish({ kind: 'brands', payload: {}, brandId: null });
    bus.off('message', listener);
    expect(seen.map((m) => m.brandId)).toEqual(['brand_x', null]);
  });

  it('accepts any real market country for a web brand', () => {
    expect(normalizeCountryCodes(['pk', 'GB', 'XX', 'gb', 'AE'])).toEqual(['PK', 'GB', 'AE']);
  });
});

describe('web plan', () => {
  it('drops social-network, duplicate and own-site searches', () => {
    const clean = cleanQueries(
      [
        { query: 'new restaurant opening Dubai 2026', why: 'openings' },
        { query: 'New restaurant opening Dubai 2026', why: 'dupe' },
        { query: 'site:linkedin.com restaurant owner Dubai', why: 'social' },
        { query: 'pixelforge.ae reviews', why: 'own' },
        { query: '"site:yellowpages.ae" cafes Abu Dhabi', why: 'directory' },
      ],
      'pixelforge.ae',
    );
    expect(clean.map((q) => q.query)).toEqual(['new restaurant opening Dubai 2026', 'site:yellowpages.ae" cafes Abu Dhabi']);
  });

  it('keeps any market for a web plan, Gulf only for papers', () => {
    const base = {
      businessName: 'x',
      summary: 's',
      offerings: ['Web design', 'Web design', 'Mobile apps'],
      idealCustomers: [],
      buyingSignals: [],
      countries: ['pk', 'AE', 'ZZ'],
      engineReason: '',
      topics: [],
      sources: [],
      ideas: [],
      queries: [{ query: 'cafe opening Karachi', why: '' }],
    };
    const web = cleanPlan({ ...base, engine: 'web' });
    expect(web.countries).toEqual(['PK', 'AE']);
    expect(web.offerings).toEqual(['Web design', 'Mobile apps']);
    expect(web.queries).toEqual([{ query: 'cafe opening Karachi', why: '', results: null, sample: [] }]);
    expect(cleanPlan({ ...base, engine: 'papers' }).countries).toEqual(['AE']);
  });

  it('adds the market country only when the search names no place', () => {
    expect(localizedQueries('restaurant opening Dubai', ['AE', 'SA'])).toEqual([{ query: 'restaurant opening Dubai', base: 'restaurant opening Dubai' }]);
    expect(localizedQueries('new clinic opening', ['AE', 'SA'])).toEqual([
      { query: 'new clinic opening United Arab Emirates', country: 'AE', base: 'new clinic opening' },
      { query: 'new clinic opening Saudi Arabia', country: 'SA', base: 'new clinic opening' },
    ]);
    expect(localizedQueries('new clinic opening', [])).toEqual([{ query: 'new clinic opening', base: 'new clinic opening' }]);
  });
});

describe('web lead hunter', () => {
  it('reads result pages that are not social networks or the brand’s own site', () => {
    expect(readableResult({ title: 'x', url: 'https://www.facebook.com/x', snippet: '' }, 'pixelforge.ae')).toBe(false);
    expect(readableResult({ title: 'x', url: 'https://pixelforge.ae/blog', snippet: '' }, 'pixelforge.ae')).toBe(false);
    expect(readableResult({ title: 'x', url: 'https://gulfnews.com/business/new-cafes', snippet: '' }, 'pixelforge.ae')).toBe(true);
  });

  it('recognises a company’s own website among search results', () => {
    expect(nameTokens('Al Noor Trading LLC')).toEqual(['noor']);
    expect(looksLikeOwnSite('Al Noor Trading LLC', { title: 'Al Noor Trading | Home', url: 'https://alnoortrading.com/', snippet: '' })).toBe(true);
    expect(looksLikeOwnSite('Al Noor Trading LLC', { title: 'Al Noor Trading - Yellow Pages', url: 'https://www.yellowpages.ae/x', snippet: '' })).toBe(false);
    expect(looksLikeOwnSite('Saffron Kitchen', { title: 'Best restaurants in Dubai', url: 'https://timeoutdubai.com/x', snippet: '' })).toBe(false);
  });

  it('keeps only websites and contacts the page really prints', () => {
    const page: WebPage = {
      url: 'https://gulfnews.com/business/new-cafes',
      title: 'Five new cafes open in Dubai',
      text: 'Saffron Kitchen opens its second branch in JLT. Call 04 123 4567. Bean There Cafe launches in Marina, email hello@beanthere.ae',
      emails: [{ value: 'hello@beanthere.ae', raw: 'hello@beanthere.ae', method: 'text', context: '' }],
      phones: [{ raw: '04 123 4567', method: 'text', context: '', isFax: false }],
      outbound: [{ text: 'Saffron Kitchen', href: 'https://saffronkitchen.ae/' }],
    };
    const leads = cleanCandidates(
      [
        { company: 'Saffron Kitchen', person: '', role: '', website: 'saffronkitchen.ae', country: 'AE', signal: 'Second branch in JLT', email: 'owner@saffron.ae', phone: '04 123 4567', date: '' },
        { company: 'Bean There Cafe', person: 'Sara Ali', role: 'Founder', website: 'https://made-up-site.com', country: 'xx', signal: 'Launch in Marina', email: 'hello@beanthere.ae', phone: '', date: '' },
        { company: 'Pixel Forge', person: '', role: '', website: '', country: '', signal: '', email: '', phone: '', date: '' },
        { company: 'Old News &amp; Co', person: '', role: '', website: '', country: '', signal: 'Opened in 2017', email: '', phone: '', date: '2017-11' },
      ],
      page,
      brand,
    );
    expect(leads).toHaveLength(2);
    expect(leads[0]).toMatchObject({ company: 'Saffron Kitchen', website: 'https://saffronkitchen.ae', email: undefined, phone: '04 123 4567', country: 'AE' });
    expect(leads[1]).toMatchObject({ company: 'Bean There Cafe', person: 'Sara Ali', website: undefined, email: 'hello@beanthere.ae', country: undefined });
  });
});

describe('web contacts', () => {
  it('puts people before sales before general inboxes, and decodes names', () => {
    expect(['info@x.ae', 'sara.ali@x.ae', 'sales@x.ae'].sort((a, b) => inboxRank(a) - inboxRank(b))).toEqual(['sara.ali@x.ae', 'sales@x.ae', 'info@x.ae']);
    expect(decodeEntities('Pedersen &amp; Partners')).toBe('Pedersen & Partners');
  });
});

describe('brand outreach', () => {
  const footer = draftFooter(brand.address!, brand);

  it('signs and footers emails with the brand, and checks business leads without a paper title', () => {
    expect(footer).toContain('Pixel Forge · https://pixelforge.ae');
    const body = `Dear Saffron Kitchen team,\n\nCongratulations on the new JLT branch. We build fast restaurant websites with online ordering.\n\nWould a short call help?\n\nThe Pixel Forge team\n\n${footer}`;
    expect(checkBrandDraft(brand, { leadType: 'business', paperTitle: 'Second branch in JLT' }, { subject: 'Your new branch', body })).toEqual([]);
    expect(checkBrandDraft(brand, { leadType: 'business', paperTitle: 'x' }, { subject: 'Hi', body: body.replace('fast', 'guaranteed') })).toEqual(['Promises an outcome (“guaranteed”)']);
  });

  it('writes for the brand, not for MacWill', () => {
    const prompt = outreachPrompt(brand, 'business');
    expect(prompt).toContain('Outreach agent at Pixel Forge');
    expect(prompt).toContain('"The Pixel Forge team"');
    expect(prompt).not.toMatch(/MacWill|paper/i);
  });
});

describe('freshYears', () => {
  it('moves a past year in a search to this year and keeps the rest', async () => {
    const { freshYears } = await import('../src/agents/strategist.js');
    const now = new Date('2026-12-14');
    expect(freshYears('FinTech startup seeking funding Dubai 2024', now)).toBe('FinTech startup seeking funding Dubai 2026');
    expect(freshYears('hotel opening 2027', now)).toBe('hotel opening 2027');
    expect(freshYears('ISO 9001-2015 firms', now)).toBe('ISO 9001-2015 firms');
  });
});

describe('agent instructions', () => {
  it('cleans stored instructions and merges an edit', async () => {
    const { mergeInstructions, parseInstructions } = await import('../src/lib/instructions.js');
    expect(parseInstructions({ all: '  Be brief.  ', writer: '', bogus: 'x', analyst: 5 })).toEqual({ all: 'Be brief.' });
    expect(mergeInstructions({ all: 'A', writer: 'W' }, { writer: '', analyst: 'N' })).toEqual({ all: 'A', analyst: 'N' });
  });

  it('puts category then brand instructions for one agent into its prompt, and nothing when none', async () => {
    const { instructionsBlock } = await import('../src/lib/instructions.js');
    const brand = {
      name: 'Digital Gravity',
      categoryName: 'IT',
      instructions: { category: { all: 'Write in British English.', analyst: 'Score agencies low.' }, brand: { writer: 'Mention the free audit.' } },
    };
    const writer = instructionsBlock(brand, 'writer');
    expect(writer).toContain('For every IT brand:\nWrite in British English.');
    expect(writer).toContain('For Digital Gravity:\nMention the free audit.');
    expect(writer).not.toContain('Score agencies low.');
    expect(writer.indexOf('British English')).toBeLessThan(writer.indexOf('free audit'));
    expect(instructionsBlock({ ...brand, instructions: { category: {}, brand: {} } }, 'finder')).toBe('');
  });

  it('reaches the analyst and email writer prompts', async () => {
    const { analystPrompt } = await import('../src/agents/analyst.js');
    const { outreachPrompt } = await import('../src/agents/outreach.js');
    const brand = {
      id: 'b1', name: 'Acme', websiteUrl: 'https://acme.com', categoryId: 'c', categoryName: 'IT', engine: 'web' as const,
      services: [{ key: 'web', name: 'Websites' }], senderName: 'The Acme team', address: null, logoUrl: null, summary: null,
      idealCustomers: [], buyingSignals: [],
      instructions: { category: {}, brand: { analyst: 'Hotels score higher.', writer: 'Keep it under 80 words.' } },
    };
    expect(analystPrompt(brand, 'business')).toContain('Hotels score higher.');
    expect(analystPrompt(brand, 'business')).not.toContain('under 80 words');
    expect(outreachPrompt(brand, 'business')).toContain('Keep it under 80 words.');
  });
});
