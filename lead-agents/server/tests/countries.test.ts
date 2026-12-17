import { describe, expect, it } from 'vitest';
import { countriesNamed, localizedQueries } from '../src/agents/web-hunter.js';
import { onlyCountriesNote } from '../src/agents/strategist.js';
import { outsideCountries, phonesOutside } from '../src/orchestrator/web.js';
import type { Prospect } from '../src/orchestrator/types.js';
import { runCountries } from '../src/lib/regions.js';

const prospect = (phones: string[], country?: string) =>
  ({
    author: { name: 'Acme', country },
    phones: phones.map((value) => ({ value, raw: value, sourceUrl: '', sourceType: 'WEB_PAGE', isGeneric: false })),
  }) as unknown as Prospect;

describe('brand countries', () => {
  it('a run stays inside the countries the team chose', () => {
    expect(runCountries(['AE', 'GB'], ['AE', 'SA'], ['US'])).toEqual(['AE']);
    expect(runCountries(['GB'], ['AE', 'SA'], ['US'])).toEqual(['AE', 'SA']);
    expect(runCountries([], ['ae'], ['US'])).toEqual(['AE']);
    // No list from the team: the run's pick, else the AI's markets.
    expect(runCountries(['GB'], [], ['US'])).toEqual(['GB']);
    expect(runCountries(undefined, [], ['US'])).toEqual(['US']);
  });

  it('knows which countries a search names', () => {
    expect(countriesNamed('restaurants opening in Dubai')).toEqual(['AE']);
    expect(countriesNamed('new clinics Saudi Arabia')).toEqual(['SA']);
    expect(countriesNamed('startups in London')).toEqual(['GB']);
    expect(countriesNamed('new clinic opening')).toEqual([]);
  });

  it('strict: drops searches for other places, keeps and tags ones for allowed places', () => {
    expect(localizedQueries('startups hiring in London', ['AE'], true)).toEqual([]);
    expect(localizedQueries('restaurant opening Dubai', ['AE', 'SA'], true)).toEqual([{ query: 'restaurant opening Dubai', country: 'AE', base: 'restaurant opening Dubai' }]);
    expect(localizedQueries('new clinic opening', ['AE'], true)).toEqual([{ query: 'new clinic opening United Arab Emirates', country: 'AE', base: 'new clinic opening' }]);
    // A region we cannot place gets each allowed country added.
    expect(localizedQueries('agencies in europe', ['DE'], true)).toEqual([{ query: 'agencies in europe Germany', country: 'DE', base: 'agencies in europe' }]);
    // Not strict: as before.
    expect(localizedQueries('startups hiring in London', ['AE'])).toEqual([{ query: 'startups hiring in London', base: 'startups hiring in London' }]);
  });

  it('skips a lead known to be elsewhere, keeps one with no known country', () => {
    expect(outsideCountries('GB', ['AE'])).toBe('United Kingdom');
    expect(outsideCountries('ae', ['AE'])).toBeUndefined();
    expect(outsideCountries(undefined, ['AE'])).toBeUndefined();
    expect(outsideCountries('GB', [])).toBeUndefined();
  });

  it('reads the country from the phone numbers', () => {
    expect(phonesOutside(prospect(['+442071234567']), ['AE'])).toBe('United Kingdom');
    expect(phonesOutside(prospect(['+442071234567', '+97142345678']), ['AE'])).toBeUndefined();
    expect(phonesOutside(prospect([]), ['AE'])).toBeUndefined();
    const p = prospect(['+97142345678']);
    expect(phonesOutside(p, [])).toBeUndefined();
    expect(p.author.country).toBe('AE');
  });

  it('tells the planner the countries', () => {
    expect(onlyCountriesNote([])).toBe('');
    expect(onlyCountriesNote(['AE', 'SA'])).toContain('ONLY in these countries: United Arab Emirates, Saudi Arabia');
  });
});
