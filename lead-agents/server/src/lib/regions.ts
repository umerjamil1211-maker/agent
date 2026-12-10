/**
 * Countries the lead search is limited to: the six Gulf (GCC) states.
 * A run may pick any subset; anything outside this list is dropped, and an empty pick means all six.
 */
export const TARGET_COUNTRIES = [
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'QA', name: 'Qatar' },
  { code: 'BH', name: 'Bahrain' },
  { code: 'OM', name: 'Oman' },
  { code: 'KW', name: 'Kuwait' },
] as const;

export const TARGET_COUNTRY_CODES: string[] = TARGET_COUNTRIES.map((c) => c.code);

/** Keeps only target countries (ISO2, upper case); falls back to all of them when none remain. */
export function normalizeTargetCountries(input: string[] | undefined): string[] {
  const picked = (input ?? [])
    .map((c) => c.trim().toUpperCase())
    .filter((c, i, all) => TARGET_COUNTRY_CODES.includes(c) && all.indexOf(c) === i);
  return picked.length ? picked : [...TARGET_COUNTRY_CODES];
}

/** English country name for an ISO2 code, for affiliation searches. */
export function countryName(code: string): string {
  return TARGET_COUNTRIES.find((c) => c.code === code)?.name ?? code;
}
