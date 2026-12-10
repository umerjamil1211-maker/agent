import { describe, expect, it } from 'vitest';
import { institutionKeywords, locationFromSnippet, normalizeProfileUrl, parseProfileTitle, pickProfile, scoreCandidate } from '../src/lib/linkedin.js';

const author = { name: 'Elsayed Abdelkreem', institution: 'Mansoura University', country: 'EG' };

describe('normalizeProfileUrl', () => {
  it('keeps personal profiles only, in canonical form', () => {
    expect(normalizeProfileUrl('https://eg.linkedin.com/in/elsayed-abdelkreem-12345?trk=x')).toBe('https://www.linkedin.com/in/elsayed-abdelkreem-12345');
    expect(normalizeProfileUrl('https://www.linkedin.com/in/jane-doe/')).toBe('https://www.linkedin.com/in/jane-doe');
    expect(normalizeProfileUrl('https://www.linkedin.com/company/mansoura-university')).toBeNull();
    expect(normalizeProfileUrl('https://www.linkedin.com/pub/dir/Jane/Doe')).toBeNull();
    expect(normalizeProfileUrl('https://example.com/in/jane')).toBeNull();
  });
});

describe('parseProfileTitle', () => {
  it('splits name and headline', () => {
    expect(parseProfileTitle('Elsayed Abdelkreem - Professor of Pediatrics - Mansoura University | LinkedIn')).toEqual({
      name: 'Elsayed Abdelkreem',
      headline: 'Professor of Pediatrics · Mansoura University',
    });
    expect(parseProfileTitle('Jane Doe, PhD – Research Scientist – LinkedIn').name).toBe('Jane Doe');
  });
});

describe('locationFromSnippet', () => {
  it('reads labelled and inline locations', () => {
    expect(locationFromSnippet('Professor at Mansoura University · Location: Mansoura, Egypt · 500+ connections')).toBe('Mansoura, Egypt');
    expect(locationFromSnippet('Mansoura, Egypt · 500+ connections on LinkedIn')).toBe('Mansoura, Egypt');
  });
});

describe('institutionKeywords', () => {
  it('drops generic words', () => {
    expect(institutionKeywords('King Abdulaziz University')).toEqual(['king', 'abdulaziz']);
  });
});

describe('scoreCandidate', () => {
  it('accepts name + institution with high score', () => {
    const s = scoreCandidate(author, {
      title: 'Elsayed Abdelkreem - Professor of Pediatrics - Mansoura University | LinkedIn',
      url: 'https://eg.linkedin.com/in/elsayed-abdelkreem',
      snippet: 'Mansoura, Egypt · Professor at Mansoura University',
    }, 'Egypt');
    expect(s.accepted).toBe(true);
    expect(s.score).toBeGreaterThanOrEqual(80);
  });
  it('rejects a different person with the same surname', () => {
    const s = scoreCandidate(author, { title: 'Ahmed Abdelkreem - Accountant | LinkedIn', url: 'https://www.linkedin.com/in/ahmed', snippet: 'Cairo, Egypt' }, 'Egypt');
    expect(s.accepted).toBe(false);
  });
  it('rejects a name-only match with nothing else tying it to the author', () => {
    const s = scoreCandidate(author, { title: 'Elsayed Abdelkreem | LinkedIn', url: 'https://www.linkedin.com/in/x', snippet: 'Sales at Some Company' });
    expect(s.accepted).toBe(false);
  });
});

describe('pickProfile', () => {
  it('refuses to guess between equally good profiles', () => {
    const results = [
      { title: 'Elsayed Abdelkreem - Researcher | LinkedIn', url: 'https://www.linkedin.com/in/a', snippet: 'Egypt' },
      { title: 'Elsayed Abdelkreem - Researcher | LinkedIn', url: 'https://www.linkedin.com/in/b', snippet: 'Egypt' },
    ];
    expect(pickProfile({ ...author, institution: null }, results, 'q')).toBeNull();
  });
  it('picks the profile that names the institution', () => {
    const results = [
      { title: 'Elsayed Abdelkreem - Researcher | LinkedIn', url: 'https://www.linkedin.com/in/a', snippet: 'Egypt' },
      { title: 'Elsayed Abdelkreem - Professor - Mansoura University | LinkedIn', url: 'https://www.linkedin.com/in/b', snippet: 'Mansoura, Egypt · 500+ connections' },
    ];
    const m = pickProfile(author, results, 'q');
    expect(m?.url).toBe('https://www.linkedin.com/in/b');
    expect(m?.confidence).toBe('high');
    expect(m?.location).toBe('Mansoura, Egypt');
  });
});
