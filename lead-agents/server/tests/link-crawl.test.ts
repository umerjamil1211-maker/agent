import { describe, expect, it } from 'vitest';
import { parseSitemap, rankInternalLinks } from '../src/orchestrator/source-links.js';

describe('parseSitemap', () => {
  it('reads the pages of a sitemap and the sub-sitemaps of an index', () => {
    expect(parseSitemap('<urlset><url><loc>https://a.com/authors/jane-doe</loc></url><url><loc><![CDATA[https://a.com/b?x=1&amp;y=2]]></loc></url></urlset>')).toEqual({
      sitemaps: [],
      pages: ['https://a.com/authors/jane-doe', 'https://a.com/b?x=1&y=2'],
    });
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://a.com/authors-1.xml</loc></sitemap></sitemapindex>')).toEqual({
      sitemaps: ['https://a.com/authors-1.xml'],
      pages: [],
    });
  });
});

describe('rankInternalLinks', () => {
  it('puts author and member pages first and drops logins, carts, legal pages and files', () => {
    const ranked = rankInternalLinks([
      { text: 'Sign in', href: 'https://a.com/login' },
      { text: 'Basket', href: 'https://a.com/basket' },
      { text: 'Privacy', href: 'https://a.com/privacy-policy' },
      { text: '', href: 'https://a.com/cover.jpg' },
      { text: 'Our sustainability', href: 'https://a.com/about/company-articles/reducing-plastic' },
      { text: 'Jane Doe', href: 'https://a.com/authors/123/jane-doe' },
    ]).map((r) => r.href);
    expect(ranked[0]).toBe('https://a.com/authors/123/jane-doe');
    expect(ranked).toHaveLength(2);
    expect(ranked).not.toContain('https://a.com/login');
  });
});
