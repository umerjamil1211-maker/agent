import { promises as dns } from 'node:dns';
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { normalizeName, normalizeText, surnameOf } from './util.js';

/** Role / shared mailbox local parts. Matching means "not a personal address". */
const GENERIC_LOCAL_PARTS = [
  'info', 'admin', 'administrator', 'office', 'contact', 'contacts', 'enquiries', 'enquiry', 'inquiries', 'inquiry',
  'dept', 'department', 'secretary', 'secretariat', 'reception', 'hello', 'support', 'help', 'helpdesk', 'webmaster',
  'web', 'editor', 'editors', 'editorial', 'journal', 'press', 'media', 'news', 'hr', 'admissions', 'admission',
  'mail', 'team', 'general', 'research', 'library', 'registrar', 'dean', 'deanoffice', 'it', 'noreply', 'no-reply',
  'postmaster', 'sales', 'marketing', 'communications', 'comms', 'events', 'faculty', 'school', 'staff', 'students',
  'postgrad', 'pgr', 'undergrad', 'enquiries.science', 'office.dean',
];

const PERSONAL_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.co.in',
  'yahoo.co.uk', 'icloud.com', 'me.com', 'protonmail.com', 'proton.me', 'aol.com', 'gmx.com', 'gmx.de', 'mail.ru',
  'yandex.ru', 'yandex.com', '163.com', '126.com', 'qq.com', 'foxmail.com', 'sina.com', 'naver.com', 'daum.net',
  'rediffmail.com', 'zoho.com', 'web.de', 't-online.de', 'libero.it', 'orange.fr', 'free.fr', 'uol.com.br', 'bol.com.br',
]);

/** Academic domain shapes: .edu, .ac.xx, .edu.xx, university-style national domains. */
const ACADEMIC_DOMAIN = /(\.edu|\.ac\.[a-z]{2}|\.edu\.[a-z]{2}|\.uni-[a-z-]+\.[a-z]{2}|\.univ-[a-z-]+\.[a-z]{2}|(^|\.)(uni|univ|university)[a-z-]*\.[a-z.]{2,})$/;

export function isGenericEmail(email: string): boolean {
  const local = (email.split('@')[0] ?? '').toLowerCase();
  if (GENERIC_LOCAL_PARTS.includes(local)) return true;
  // "info.chem", "office-biology", "admin2"
  return GENERIC_LOCAL_PARTS.some((g) => g.length >= 4 && new RegExp(`^${g.replace('.', '\\.')}([._-]|\\d|$)`).test(local));
}

/** Department switchboards, reception desks and main lines are not personal numbers. */
export function isGenericPhoneContext(context: string): boolean {
  return /(switchboard|reception|main (office|line|number)|general enquir|department office|dept\.? office|front desk|faculty office|school office|admissions|helpdesk)/i.test(
    context,
  );
}

export type EmailDomainKind = 'institution' | 'academic' | 'personal' | 'other';

function sameOrSubdomain(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** Registrable-ish base: "mail.med.harvard.edu" -> "harvard.edu", "cs.ox.ac.uk" -> "ox.ac.uk". */
export function baseDomain(domain: string): string {
  const parts = domain.toLowerCase().replace(/^www\./, '').split('.');
  const secondLevel = /^(ac|edu|co|com|gov|org|net|res|sch)$/;
  if (parts.length >= 3 && secondLevel.test(parts[parts.length - 2] ?? '') && (parts[parts.length - 1] ?? '').length === 2) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

export function classifyEmailDomain(email: string, institutionDomain?: string | null): { kind: EmailDomainKind; mismatch: boolean } {
  const domain = (email.split('@')[1] ?? '').toLowerCase();
  if (institutionDomain) {
    const inst = institutionDomain.toLowerCase().replace(/^www\./, '');
    if (sameOrSubdomain(domain, inst) || baseDomain(domain) === baseDomain(inst)) return { kind: 'institution', mismatch: false };
  }
  if (PERSONAL_MAIL_DOMAINS.has(domain)) return { kind: 'personal', mismatch: false };
  if (ACADEMIC_DOMAIN.test(domain)) return { kind: 'academic', mismatch: false };
  return { kind: 'other', mismatch: true };
}

const mxCache = new Map<string, Promise<boolean>>();

/** True when the email's domain publishes at least one MX record. */
export function verifyMx(email: string, timeoutMs = 6000): Promise<boolean> {
  const domain = (email.split('@')[1] ?? '').toLowerCase();
  if (!domain) return Promise.resolve(false);
  const cached = mxCache.get(domain);
  if (cached) return cached;
  const lookup = Promise.race([
    dns
      .resolveMx(domain)
      .then((records) => records.some((r) => r.exchange && r.exchange !== '.'))
      .catch(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
  mxCache.set(domain, lookup);
  return lookup;
}

export interface NormalizedPhone {
  e164: string;
  valid: boolean;
  country?: string;
}

export function normalizePhone(raw: string, country?: string | null): NormalizedPhone | null {
  const cleaned = raw.replace(/^00/, '+').replace(/\(0\)/g, '').trim();
  const parsed = parsePhoneNumberFromString(cleaned, (country?.toUpperCase() as CountryCode | undefined) ?? undefined);
  if (!parsed) return null;
  return { e164: parsed.number, valid: parsed.isValid(), country: parsed.country };
}

/**
 * Does this address plausibly belong to the author? Uses the local part (surname, initials)
 * and the text printed next to the address. Prevents recording a co-author's or a
 * colleague's address that happens to be on the same page.
 */
export function emailMatchesAuthor(email: string, authorName: string, context: string): boolean {
  const local = normalizeText((email.split('@')[0] ?? '').replace(/[._-]+/g, ' ')).replace(/\s+/g, '');
  const parts = normalizeName(authorName).split(' ').filter(Boolean);
  const surname = surnameOf(authorName);
  const given = parts[0] ?? '';
  if (surname.length >= 3 && local.includes(surname)) return true;
  if (given.length >= 3 && local.includes(given)) return true;
  if (given && surname && local === `${given[0]}${surname}`.slice(0, local.length) && local.length >= 3) return true;
  if (given && surname && (local.startsWith(`${given[0]}${surname[0]}`) || local === `${surname}${given[0]}`) && local.length <= 4) {
    return true;
  }
  return surname.length >= 3 && normalizeText(context).includes(surname);
}

export function textMentionsAuthor(text: string, authorName: string): boolean {
  const surname = surnameOf(authorName);
  return surname.length >= 2 && normalizeText(text).includes(surname);
}
