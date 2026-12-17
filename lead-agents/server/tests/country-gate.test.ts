import { describe, expect, it } from 'vitest';
import { countryOfDomain, countryOfText, outsideAllowedCountries } from '../src/lib/country-gate.js';
import type { Prospect } from '../src/orchestrator/types.js';

const lead = (over: Partial<Prospect> = {}, country?: string): Prospect =>
  ({
    key: 'k',
    leadType: 'business',
    author: { name: 'Gulf Shield', institution: 'Gulf Shield', country, correspondingConfirmed: false },
    paper: { title: 't', source: 'web', topics: [] },
    isBookAuthor: false,
    sources: [],
    enrichAttempts: 1,
    ...over,
  }) as Prospect;

const phone = (value: string) => ({ value, raw: value, sourceUrl: 'u', sourceType: 'WEB_PAGE' as const, isGeneric: false });

describe('brand countries gate', () => {
  it('reads the country of a website domain, not generic ones', () => {
    expect(countryOfDomain('https://shop.co.uk/contact')).toBe('GB');
    expect(countryOfDomain('gulfshield.ae')).toBe('AE');
    expect(countryOfDomain('https://acme.com.pk')).toBe('PK');
    expect(countryOfDomain('https://acme.com')).toBeUndefined();
    expect(countryOfDomain('https://acme.io')).toBeUndefined();
  });

  it('reads the country of a location text', () => {
    expect(countryOfText('Greater London, England, United Kingdom')).toBe('GB');
    expect(countryOfText('Dubai, United Arab Emirates')).toBe('AE');
    expect(countryOfText('Lahore, Punjab')).toBe('PK');
    expect(countryOfText('Remote')).toBeUndefined();
  });

  it('keeps leads with any clue inside the brand countries, skips leads that are only elsewhere', () => {
    const only = ['AE', 'SA'];
    expect(outsideAllowedCountries(lead({}, 'AE'), only)).toBeUndefined();
    expect(outsideAllowedCountries(lead({}, 'PK'), only)).toBe('Pakistan (country)');
    expect(outsideAllowedCountries(lead({}, undefined), only)).toBeUndefined();
    // The searched country (AE) is outweighed by a UK site and phone.
    expect(outsideAllowedCountries(lead({ website: 'https://acme.co.uk', phone: phone('+442071234567') }, 'AE'), only)).toBe('United Kingdom (phone)');
    // A UAE phone keeps a lead with a UK site.
    expect(outsideAllowedCountries(lead({ website: 'https://acme.co.uk', phone: phone('+971501234567') }, 'AE'), only)).toBeUndefined();
    expect(outsideAllowedCountries(lead({ linkedin: { url: 'u', name: 'n', location: 'Karachi, Sindh, Pakistan', confidence: 'high', reasons: [], query: 'q' } }, 'AE'), only)).toBe(
      'Pakistan (LinkedIn location)',
    );
    // A post's own country counts as a real clue.
    expect(outsideAllowedCountries(lead({ post: { url: 'u', network: 'reddit' } }, 'IN'), only)).toBe('India (post)');
    expect(outsideAllowedCountries(lead({}, 'PK'), [])).toBeUndefined();
  });
});
