import { describe, expect, it } from 'vitest';
import { checkDraft, countWords, draftFooter, parseDraftOutput } from '../src/agents/draft-rules.js';
import { decideQualification, FUZZY_DUPLICATE_THRESHOLD, nameInstitutionSimilarity } from '../src/agents/qualification-rules.js';

const base = {
  email: { value: 'jane.doe@uni.edu', sourceUrl: 'https://uni.edu/people/jane', verified: true, isGeneric: false },
  phone: { value: '+442079460958', sourceUrl: 'https://uni.edu/people/jane', isGeneric: false },
  fitScore: 75,
  suppressed: false,
  contactedRecently: false,
  fitThreshold: 60,
  recontactDays: 180,
};

describe('decideQualification', () => {
  it('qualifies with both contacts', () => {
    expect(decideQualification(base)).toMatchObject({ status: 'QUALIFIED', missingFields: [] });
  });

  it('qualifies with only one usable contact, still listing the gap', () => {
    expect(decideQualification({ ...base, phone: undefined })).toMatchObject({ status: 'QUALIFIED', missingFields: ['phone'] });
    expect(decideQualification({ ...base, email: undefined })).toMatchObject({ status: 'QUALIFIED', missingFields: ['email'] });
  });

  it('needs contact when neither email nor phone is usable', () => {
    const both = decideQualification({ ...base, email: undefined, phone: undefined });
    expect(both).toMatchObject({ status: 'NEEDS_CONTACT', missingFields: ['email', 'phone'] });
    const genericOnly = decideQualification({ ...base, email: { ...base.email, isGeneric: true }, phone: { ...base.phone, isGeneric: true } });
    expect(genericOnly.status).toBe('NEEDS_CONTACT');
    expect(genericOnly.missingFields).toEqual(['personal_email', 'personal_phone']);
    const unverified = decideQualification({ ...base, email: { ...base.email, verified: false }, phone: undefined });
    expect(unverified).toMatchObject({ status: 'NEEDS_CONTACT', missingFields: ['verified_email', 'phone'] });
  });

  it('rejects low fit, suppressed and recently contacted leads', () => {
    expect(decideQualification({ ...base, fitScore: 59 }).status).toBe('REJECTED');
    expect(decideQualification({ ...base, suppressed: true }).status).toBe('REJECTED');
    expect(decideQualification({ ...base, contactedRecently: true }).status).toBe('REJECTED');
  });
});

describe('fuzzy duplicates', () => {
  it('matches the same person written slightly differently', () => {
    const s = nameInstitutionSimilarity({ name: 'Dr. José Martínez', institution: 'Universidad de Chile' }, { name: 'Jose Martinez', institution: 'Universidad de Chile' });
    expect(s).toBeGreaterThanOrEqual(FUZZY_DUPLICATE_THRESHOLD);
  });

  it('keeps different people apart', () => {
    const s = nameInstitutionSimilarity({ name: 'Jose Martinez', institution: 'Universidad de Chile' }, { name: 'Josefa Marin', institution: 'Universidad de Chile' });
    expect(s).toBeLessThan(FUZZY_DUPLICATE_THRESHOLD);
  });
});

describe('draft rules', () => {
  const address = '1150 NW 72nd Ave Tower 1 Ste 455 #18787, Miami, FL 33126';
  const paperTitle = 'Heat stress tolerance markers in tropical rice cultivars';
  const good = `Dear Dr Pratama,\n\nCongratulations on “Heat stress tolerance markers in tropical rice cultivars”. Our scientific editors can help with your next manuscript.\n\nThe MacWill Publishers team\n\n${draftFooter(address)}`;

  it('accepts a compliant draft', () => {
    expect(checkDraft({ subject: 'Your recent paper', body: good, paperTitle, address, bannedNames: [] })).toEqual([]);
  });

  it('flags publisher names, acceptance promises and banned names', () => {
    const body = good.replace('Our scientific editors', 'As a Wiley partner we guarantee acceptance and Dr Example Person');
    const issues = checkDraft({ subject: 'Hi', body, paperTitle, address, bannedNames: ['Example Person'] });
    expect(issues.some((i) => i.includes('Wiley'))).toBe(true);
    expect(issues.some((i) => i.includes('Promises'))).toBe(true);
    expect(issues.some((i) => i.includes('Example Person'))).toBe(true);
  });

  it('enforces the word limit, title, address and unsubscribe line', () => {
    const long = `Dear Dr X,\n\n${'word '.repeat(130)}`;
    const issues = checkDraft({ subject: 'Hi', body: long, paperTitle, address, bannedNames: [] });
    expect(issues.some((i) => i.includes('words'))).toBe(true);
    expect(issues.some((i) => i.includes('paper title'))).toBe(true);
    expect(issues.some((i) => i.includes('address'))).toBe(true);
    expect(issues.some((i) => i.includes('unsubscribe'))).toBe(true);
  });

  it('parses subject and body from model output', () => {
    expect(parseDraftOutput('Subject: Hello there\n\nDear Dr X,\nBody')).toEqual({ subject: 'Hello there', body: 'Dear Dr X,\nBody' });
    expect(countWords('one two — three')).toBe(3);
  });
});
