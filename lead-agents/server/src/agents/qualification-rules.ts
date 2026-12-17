import { distance } from 'fastest-levenshtein';
import { normalizeName, normalizeText } from '../lib/util.js';

/** Pure qualification logic (no I/O) so it can be tested in isolation. */

export interface QualificationInput {
  email?: { value: string; sourceUrl: string; verified: boolean; isGeneric: boolean };
  phone?: { value: string; sourceUrl: string; isGeneric: boolean };
  fitScore: number;
  /** Set when the competitor check or the team-instruction check rejected the lead: the reason. */
  competitor?: string;
  suppressed: boolean;
  contactedRecently: boolean;
  fitThreshold: number;
  recontactDays: number;
}

export type QualificationStatus = 'QUALIFIED' | 'NEEDS_CONTACT' | 'REJECTED';

export interface QualificationResult {
  status: QualificationStatus;
  missingFields: string[];
  reason: string;
}

export function decideQualification(input: QualificationInput): QualificationResult {
  if (input.competitor) return { status: 'REJECTED', missingFields: [], reason: input.competitor };
  if (input.suppressed) return { status: 'REJECTED', missingFields: [], reason: 'On the suppression list (unsubscribed or do-not-contact)' };
  if (input.contactedRecently) {
    return { status: 'REJECTED', missingFields: [], reason: `Already contacted in the last ${input.recontactDays} days` };
  }
  if (input.fitScore < input.fitThreshold) {
    return { status: 'REJECTED', missingFields: [], reason: `Fit score ${input.fitScore} is below ${input.fitThreshold}` };
  }

  const missing: string[] = [];
  const email = input.email;
  const phone = input.phone;
  if (!email?.value || !email.sourceUrl) missing.push('email');
  else {
    if (email.isGeneric) missing.push('personal_email');
    if (!email.verified) missing.push('verified_email');
  }
  if (!phone?.value || !phone.sourceUrl) missing.push('phone');
  else if (phone.isGeneric) missing.push('personal_phone');

  const labels: Record<string, string> = {
    email: 'no published email',
    personal_email: 'only a generic email',
    verified_email: 'email domain has no MX record',
    phone: 'no published phone',
    personal_phone: 'only a switchboard / generic phone',
  };
  // One usable contact is enough: a personal, MX-valid email OR a personal phone, each with its source.
  const usableEmail = Boolean(email?.value && email.sourceUrl && !email.isGeneric && email.verified);
  const usablePhone = Boolean(phone?.value && phone.sourceUrl && !phone.isGeneric);
  if (!usableEmail && !usablePhone) {
    return { status: 'NEEDS_CONTACT', missingFields: missing, reason: missing.map((m) => labels[m]).join(', ') };
  }

  const have = [usableEmail && 'personal email (MX valid)', usablePhone && 'personal phone'].filter(Boolean).join(' and ');
  const gaps = missing.length ? `; ${missing.map((m) => labels[m]).join(', ')}` : '';
  return { status: 'QUALIFIED', missingFields: missing, reason: `Fit ${input.fitScore}, ${have} with source${gaps}` };
}

/** Similarity in [0,1] on normalized "name|institution". */
export function nameInstitutionSimilarity(a: { name: string; institution?: string | null }, b: { name: string; institution?: string | null }): number {
  const left = `${normalizeName(a.name)}|${normalizeText(a.institution ?? '')}`;
  const right = `${normalizeName(b.name)}|${normalizeText(b.institution ?? '')}`;
  const longest = Math.max(left.length, right.length);
  if (!longest) return 0;
  return 1 - distance(left, right) / longest;
}

export const FUZZY_DUPLICATE_THRESHOLD = 0.92;
