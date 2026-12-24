import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({ prisma: {} }));

const { isoCountry, normalizeCountryCodes } = await import('../src/lib/regions.js');
const { outsideCountries } = await import('../src/orchestrator/web.js');
const { countryOfText } = await import('../src/lib/country-gate.js');

describe('UK is GB', () => {
  it('reads UK as GB everywhere a country is checked', () => {
    expect(isoCountry('uk')).toBe('GB');
    expect(isoCountry('GB')).toBe('GB');
    expect(isoCountry('xx')).toBeUndefined();
    expect(normalizeCountryCodes(['UK', 'gb', 'US'])).toEqual(['GB', 'US']);
    // A UK author on a GB brand is inside its countries, never skipped.
    expect(outsideCountries('UK', ['GB'])).toBeUndefined();
    expect(outsideCountries('US', ['GB'])).toBe('United States');
    // Something that is not a country is never a reason to skip.
    expect(outsideCountries('Europe', ['GB'])).toBeUndefined();
    expect(countryOfText('London, United Kingdom')).toBe('GB');
  });
});
