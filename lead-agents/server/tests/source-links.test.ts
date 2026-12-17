import { describe, expect, it } from 'vitest';
import { cleanLinkSearches } from '../src/agents/link-scout.js';
import { leadCountry } from '../src/lib/country-gate.js';
import { classifySourceLink, MAX_SOURCE_LINKS, normalizeSourceLinks } from '../src/lib/source-links.js';

describe('normalizeSourceLinks', () => {
  it('keeps valid links once, adds https and drops junk', () => {
    expect(normalizeSourceLinks(['yellowpages.ae/category/restaurants', 'https://yellowpages.ae/category/restaurants/', 'not a link', '', 'ftp://x.com', 42])).toEqual([
      'https://yellowpages.ae/category/restaurants',
    ]);
  });

  it('keeps at most the limit', () => {
    const many = Array.from({ length: 15 }, (_, i) => `site${i}.com`);
    expect(normalizeSourceLinks(many)).toHaveLength(MAX_SOURCE_LINKS);
  });
});

describe('classifySourceLink', () => {
  it('searches a website inside its listing path', () => {
    expect(classifySourceLink('https://www.yellowpages.ae/category/restaurants')).toMatchObject({ kind: 'web', host: 'yellowpages.ae', site: 'yellowpages.ae/category/restaurants' });
    expect(classifySourceLink('https://dubaichamber.com/members.php?page=2')).toMatchObject({ kind: 'web', site: 'dubaichamber.com' });
  });

  it('searches a Facebook group or a subreddit through its path', () => {
    expect(classifySourceLink('https://www.facebook.com/groups/dubaismallbusiness/')).toMatchObject({ kind: 'social', network: 'facebook', site: 'facebook.com/groups/dubaismallbusiness' });
    expect(classifySourceLink('https://reddit.com/r/smallbusiness')).toMatchObject({ kind: 'social', network: 'reddit', site: 'reddit.com/r/smallbusiness' });
  });

  it('searches Instagram tags and accounts as words, LinkedIn through its posts', () => {
    expect(classifySourceLink('https://www.instagram.com/explore/tags/dubaibusiness/')).toMatchObject({ network: 'instagram', site: 'instagram.com', term: '"#dubaibusiness"' });
    expect(classifySourceLink('https://www.linkedin.com/company/acme-gulf/')).toMatchObject({ network: 'linkedin', site: 'linkedin.com/posts/acme-gulf' });
  });

  it('refuses what is not a link', () => {
    expect(classifySourceLink('hello world')).toBeNull();
  });
});

describe('cleanLinkSearches', () => {
  it('drops operators, quotes, repeats and long phrases', () => {
    expect(cleanLinkSearches(['"need a website" site:facebook.com', 'Need a website', '#restaurants', 'a b c d e f g h', 'x'])).toEqual(['need a website', 'restaurants']);
  });
});

describe('leadCountry', () => {
  it('reads the phone before the search country', () => {
    expect(leadCountry({ phones: ['+971501234567'], country: 'SA' })).toBe('AE');
  });

  it('prefers a clue inside the brand countries', () => {
    expect(leadCountry({ phones: ['+442071234567'], website: 'https://shop.ae', country: 'SA' }, ['AE'])).toBe('AE');
  });

  it('reads the LinkedIn location and gives nothing when nothing tells', () => {
    expect(leadCountry({ linkedinLocation: 'Lahore, Punjab, Pakistan' })).toBe('PK');
    expect(leadCountry({ website: 'https://acme.io' })).toBeUndefined();
  });
});
