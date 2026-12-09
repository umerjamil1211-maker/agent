import { describe, expect, it } from 'vitest';
import {
  baseDomain,
  classifyEmailDomain,
  emailMatchesAuthor,
  isGenericEmail,
  isGenericPhoneContext,
  normalizePhone,
} from '../src/lib/contact.js';

describe('generic contacts', () => {
  it('flags role mailboxes', () => {
    for (const email of ['info@uni.edu', 'admin@uni.edu', 'office@uni.edu', 'info.chem@uni.edu', 'office-biology@uni.edu']) {
      expect(isGenericEmail(email)).toBe(true);
    }
    expect(isGenericEmail('jane.doe@uni.edu')).toBe(false);
    expect(isGenericEmail('informatics.lee@uni.edu')).toBe(false);
  });

  it('flags switchboards', () => {
    expect(isGenericPhoneContext('University switchboard: +44 20 7946 0000')).toBe(true);
    expect(isGenericPhoneContext('Dr Jane Doe, Tel: +44 20 7946 0958')).toBe(false);
  });
});

describe('email domain checks', () => {
  it('matches the institution domain and its subdomains', () => {
    expect(classifyEmailDomain('a@med.harvard.edu', 'harvard.edu')).toEqual({ kind: 'institution', mismatch: false });
    expect(classifyEmailDomain('a@cs.ox.ac.uk', 'www.ox.ac.uk')).toEqual({ kind: 'institution', mismatch: false });
  });

  it('accepts academic and personal domains, flags others', () => {
    expect(classifyEmailDomain('a@uct.ac.za', 'harvard.edu').mismatch).toBe(false);
    expect(classifyEmailDomain('a@gmail.com', 'harvard.edu')).toEqual({ kind: 'personal', mismatch: false });
    expect(classifyEmailDomain('a@randomcorp.com', 'harvard.edu')).toEqual({ kind: 'other', mismatch: true });
  });

  it('computes base domains with second-level academic suffixes', () => {
    expect(baseDomain('mail.med.harvard.edu')).toBe('harvard.edu');
    expect(baseDomain('cs.ox.ac.uk')).toBe('ox.ac.uk');
    expect(baseDomain('www.usp.br')).toBe('usp.br');
  });
});

describe('phone normalization', () => {
  it('normalizes to E.164 using the institution country', () => {
    expect(normalizePhone('042 3560 8000', 'PK')).toMatchObject({ e164: '+924235608000', valid: true });
    expect(normalizePhone('+44 20 7946 0958', 'US')?.e164).toBe('+442079460958');
    expect(normalizePhone('0044 (0)20 7946 0958', 'GB')?.e164).toBe('+442079460958');
  });

  it('reports invalid numbers', () => {
    expect(normalizePhone('12345', 'US')?.valid ?? false).toBe(false);
  });
});

describe('author ownership', () => {
  it('accepts addresses with the surname or given name', () => {
    expect(emailMatchesAuthor('jdoe@uni.edu', 'Jane Doe', '')).toBe(true);
    expect(emailMatchesAuthor('jane.d@uni.edu', 'Jane Doe', '')).toBe(true);
    expect(emailMatchesAuthor('jd@uni.edu', 'Jane Doe', '')).toBe(true);
  });

  it('accepts an address printed next to the author name', () => {
    expect(emailMatchesAuthor('xyz123@uni.edu', 'Jane Doe', 'Correspondence: Jane Doe, xyz123@uni.edu')).toBe(true);
  });

  it('rejects a co-author address', () => {
    expect(emailMatchesAuthor('p.ramos@uni.edu', 'Jane Doe', 'Correspondence: Pedro Ramos, p.ramos@uni.edu')).toBe(false);
  });
});
