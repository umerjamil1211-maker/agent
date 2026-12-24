import { describe, expect, it } from 'vitest';
import { SectionYield, sectionOf, summarizeSections } from '../src/agents/site-mapper.js';
import { looksScriptBuilt } from '../src/agents/web-hunter.js';

describe('sectionOf', () => {
  it('groups pages by their section, without ids or the page slug', () => {
    expect(sectionOf('https://a.com/')).toBe('/');
    expect(sectionOf('https://a.com/authors/1189/andrea-pinnington')).toBe('/authors/*');
    expect(sectionOf('https://a.com/writers/matt-blake')).toBe('/writers/*');
    expect(sectionOf('https://a.com/about/company-articles/reducing-plastic')).toBe('/about/company-articles/*');
    expect(sectionOf('https://a.com/directory/restaurants/dubai/joes-diner')).toBe('/directory/restaurants/*');
    expect(sectionOf('https://a.com/contact')).toBe('/contact');
  });

  it('summarizes the sections biggest first with samples', () => {
    const s = summarizeSections(['https://a.com/authors/1/x', 'https://a.com/authors/2/y', 'https://a.com/about/us']);
    expect(s[0]).toMatchObject({ section: '/authors/*', pages: 2 });
    expect(s[0]!.samples).toHaveLength(2);
  });
});

describe('SectionYield', () => {
  it('sinks a section that gave nothing and raises one that gives customers', () => {
    const y = new SectionYield();
    for (let i = 0; i < 5; i++) y.record(`https://a.com/news/${i}-x`, 0);
    y.record('https://a.com/authors/1/a', 1);
    y.record('https://a.com/authors/2/b', 2);
    expect(y.adjust('https://a.com/news/9-y')).toBeLessThan(-10);
    expect(y.adjust('https://a.com/authors/3/c')).toBeGreaterThan(0);
    expect(y.adjust('https://a.com/events/x')).toBe(0);
    expect(y.rows()[0]).toMatchObject({ section: '/authors/*', leads: 3 });
  });
});

describe('looksScriptBuilt', () => {
  it('flags pages that came back nearly empty or without their own links', () => {
    expect(looksScriptBuilt(null)).toBe(true);
    const page = { url: 'https://a.com', title: 't', text: 'x'.repeat(5000), emails: [], phones: [], outbound: [], internal: [] };
    expect(looksScriptBuilt(page)).toBe(true);
    expect(looksScriptBuilt({ ...page, internal: Array.from({ length: 20 }, (_, i) => ({ text: '', href: `https://a.com/${i}` })) })).toBe(false);
  });
});
