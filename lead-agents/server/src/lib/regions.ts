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

const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });

/** Codes people (and the model) write that are not the ISO2 code: UK is GB, EL is GR. */
const COUNTRY_ALIASES: Record<string, string> = { UK: 'GB', EL: 'GR' };

/** The ISO2 code of a country code as written ("uk" -> "GB"), or undefined when it is not a country. */
export function isoCountry(code: string | null | undefined): string | undefined {
  const upper = (code ?? '').trim().toUpperCase();
  const iso = COUNTRY_ALIASES[upper] ?? upper;
  return anyCountryName(iso) ? iso : undefined;
}

/** English name of any ISO2 country code, or undefined when it is not a country. */
export function anyCountryName(code: string): string | undefined {
  const upper = code.trim().toUpperCase();
  // Two letters, and not a user-assigned / grouping code (AA, QM-QZ, XA-XZ, ZZ, EU, UN, EZ).
  if (!/^[A-Z]{2}$/.test(upper) || /^(AA|Q[M-Z]|X[A-Z]|ZZ|EU|UN|EZ)$/.test(upper)) return undefined;
  try {
    const name = displayNames.of(upper);
    return name && name !== upper ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Countries of a web brand's market: any real ISO2 code (a visa or IT business may sell anywhere).
 * Unlike the paper search, an empty list stays empty: the searches then run without a country.
 */
export function normalizeCountryCodes(input: readonly string[] | null | undefined): string[] {
  return [...new Set((input ?? []).map((c) => isoCountry(c)).filter((c): c is string => Boolean(c)))].slice(0, 12);
}

/**
 * The countries a web or LinkedIn run searches. When the team limited the brand to some countries,
 * a run may pick fewer of them but never others; otherwise the run's pick, else the AI's markets.
 */
export function runCountries(picked: readonly string[] | undefined, brandCountries: readonly string[], markets: readonly string[] | undefined): string[] {
  const allowed = normalizeCountryCodes(brandCountries);
  const chosen = normalizeCountryCodes(picked);
  if (allowed.length) {
    const inside = chosen.filter((c) => allowed.includes(c));
    return inside.length ? inside : allowed;
  }
  return chosen.length ? chosen : normalizeCountryCodes(markets);
}
