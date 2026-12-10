import { describe, expect, it } from 'vitest';
import { scoreAuthor } from '../src/agents/linkedin/scout.js';
import { institutionFromHeadline, namesMatch, nicheQuery, profilesFromResults } from '../src/lib/linkedin.js';

describe('namesMatch', () => {
  it('matches initials and middle names, not other first names', () => {
    expect(namesMatch('Jane A. Doe', 'Jane Doe')).toBe(true);
    expect(namesMatch('J. Doe', 'Jane Doe')).toBe(true);
    expect(namesMatch('Dr. Jane Doe', 'Jane Doe, PhD')).toBe(true);
    expect(namesMatch('John Doe', 'Jane Doe')).toBe(false);
  });
});

describe('institutionFromHeadline', () => {
  it('reads "at <institution>" and separated parts', () => {
    expect(institutionFromHeadline('Associate Professor at King Saud University')).toBe('King Saud University');
    expect(institutionFromHeadline('Professor of Nursing · Qatar University')).toBe('Qatar University');
    expect(institutionFromHeadline('Sales Manager at Acme')).toBeUndefined();
  });
});

describe('nicheQuery', () => {
  it('rotates role words per page', () => {
    expect(nicheQuery('nursing education', 'Qatar', 1)).toBe('"nursing education" (professor) Qatar');
    expect(nicheQuery('nursing education', undefined, 2)).toBe('"nursing education" (researcher OR scientist)');
  });
});

describe('profilesFromResults', () => {
  it('keeps academic personal profiles only', () => {
    const profiles = profilesFromResults(
      [
        { title: 'Sara Al-Mansouri - Assistant Professor - Qatar University | LinkedIn', url: 'https://qa.linkedin.com/in/sara-am', snippet: 'Doha, Qatar · 500+ connections' },
        { title: 'Acme Corp | LinkedIn', url: 'https://www.linkedin.com/company/acme', snippet: '' },
        { title: 'Omar Khan - Sales Executive | LinkedIn', url: 'https://www.linkedin.com/in/omar', snippet: 'Dubai' },
        { title: 'Sara Al-Mansouri - Assistant Professor | LinkedIn', url: 'https://www.linkedin.com/in/sara-am/', snippet: '' },
      ],
      'q',
    );
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({ url: 'https://www.linkedin.com/in/sara-am', name: 'Sara Al-Mansouri', institution: 'Qatar University', location: 'Doha, Qatar' });
  });
});

describe('scoreAuthor', () => {
  const profile = {
    url: 'https://www.linkedin.com/in/sara-am',
    name: 'Sara Al-Mansouri',
    headline: 'Assistant Professor · Qatar University',
    institution: 'Qatar University',
    snippet: 'Doha, Qatar',
    query: 'q',
  };
  const author = {
    id: 'https://openalex.org/A1',
    display_name: 'Sara Al-Mansouri',
    works_count: 12,
    last_known_institutions: [{ display_name: 'Qatar University', country_code: 'QA' }],
    topics: [{ display_name: 'Nursing Education and Simulation' }],
  };
  it('accepts the same person at the same institution', () => {
    const m = scoreAuthor(profile, author, 'nursing education', 'QA');
    expect(m?.reasons).toContain('same institution (Qatar University)');
  });
  it('rejects a namesake elsewhere with no other signal', () => {
    expect(scoreAuthor(profile, { ...author, last_known_institutions: [{ display_name: 'University of Toronto', country_code: 'CA' }], topics: [] }, 'nursing education', 'QA')).toBeNull();
  });
  it('rejects a different name', () => {
    expect(scoreAuthor(profile, { ...author, display_name: 'Ahmed Al-Mansouri' }, 'nursing education', 'QA')).toBeNull();
  });
});

describe('cleanPersonName', () => {
  it('strips hidden direction marks, honorifics and credentials', async () => {
    const { cleanPersonName, parseProfileTitle } = await import('../src/lib/linkedin.js');
    expect(cleanPersonName('‏Dr. Abdullah Aleidan‏')).toBe('Abdullah Aleidan');
    expect(cleanPersonName('Prof. Eng. Sara Ali, PhD')).toBe('Sara Ali');
    expect(parseProfileTitle('‏Mohammad Al-Wabel‏ - Professor - King Saud University | LinkedIn').name).toBe('Mohammad Al-Wabel');
  });
});

describe('pickAuthor', () => {
  const m = (id: string, score: number, inst: string, works: number) => ({ author: { id, display_name: 'A B', works_count: works }, score, reasons: [], institution: { display_name: inst } });
  it('merges records OpenAlex split at one institution', async () => {
    const { pickAuthor } = await import('../src/agents/linkedin/scout.js');
    expect(pickAuthor([m('1', 90, 'King Saud University', 2), m('2', 90, 'King Saud University', 6)])?.author.id).toBe('2');
  });
  it('skips two equal people at different places', async () => {
    const { pickAuthor } = await import('../src/agents/linkedin/scout.js');
    expect(pickAuthor([m('1', 60, 'Qassim University', 3), m('2', 60, 'King Saud University', 9)])).toBeNull();
  });
});
