import { describe, expect, it } from 'vitest';
import { candidateSchema, qualifyCandidate, validateAnalysis, validateOutreach } from '../src/agents/contracts.js';

export const candidate = {
  identityKey: 'openalex:A1', name: 'Aisha Example', role: 'Researcher', institution: 'Example University', country: 'AE',
  profileUrl: 'https://openalex.org/A1', authorIds: ['https://openalex.org/A1'],
  contacts: [{ kind: 'email', value: 'aisha@example.edu', source: 'https://example.edu/faculty/aisha', observedAt: '2026-12-07T00:00:00.000Z' }],
  language: 'en', languageSource: 'https://example.edu/faculty/aisha', identityUncertain: false,
  publications: [{ id: 'https://doi.org/10.1234/abc', title: 'A study of solar energy', year: 2025, url: 'https://doi.org/10.1234/abc', source: 'crossref' }],
  sources: [{ url: 'https://openalex.org/A1', provider: 'openalex', observedAt: '2026-12-07T00:00:00.000Z' }],
  missing: [],
};
export const analysis = { summary: 'Studies solar energy.', publicationId: 'https://doi.org/10.1234/abc', service: 'editing', reason: 'Editorial assistance may be relevant.', weakEvidence: false, identityMismatch: false, interestConfirmed: false as const };
export const policy = { approved: true, countries: ['AE', 'SA'], minimumScore: 3, services: [{ id: 'editing', description: 'English and Arabic editing and proofreading.' }], signature: 'Macwill Research Support' };

describe('specialist boundaries', () => {
  it('requires provenance on every professional contact', () => {
    expect(candidateSchema.safeParse({ ...candidate, contacts: [{ kind: 'email', value: 'aisha@example.edu' }] }).success).toBe(false);
  });
  it('rejects an analyst citation not in the candidate evidence', () => {
    expect(() => validateAnalysis({ ...analysis, publicationId: 'invented' }, candidateSchema.parse(candidate), policy)).toThrow(/publication/i);
  });
  it('does not turn a suggested service into confirmed interest', () => {
    expect(() => validateAnalysis({ ...analysis, interestConfirmed: true }, candidateSchema.parse(candidate), policy)).toThrow();
  });
  it('qualifies evidence separately from channel reachability', () => {
    const result = qualifyCandidate(candidateSchema.parse({ ...candidate, contacts: [] }), analysis, policy);
    expect(result.qualified).toBe(true);
    expect(result.canDraft).toBe(false);
    expect(result.reasons).toContain('professional_email_missing');
  });
  it('requires review when language is unknown instead of inferring it from country', () => {
    const result = qualifyCandidate(candidateSchema.parse({ ...candidate, language: null, languageSource: null }), analysis, policy);
    expect(result.canDraft).toBe(false);
    expect(result.reasons).toContain('language_review_required');
  });
  it('blocks identity mismatch even with complete contacts', () => {
    const result = qualifyCandidate(candidateSchema.parse(candidate), { ...analysis, identityMismatch: true }, policy);
    expect(result.qualified).toBe(false);
    expect(result.canDraft).toBe(false);
  });
  it('does not use unapproved company policy', () => {
    expect(qualifyCandidate(candidateSchema.parse(candidate), analysis, { ...policy, approved: false }).canDraft).toBe(false);
  });
  it('binds outreach to the evidenced recipient, language, and citation', () => {
    const c = candidateSchema.parse(candidate);
    const draft = { recipient: 'other@example.edu', language: 'en', channel: 'email', subject: 'Research support', body: 'Hello', citedPublicationIds: [analysis.publicationId] };
    expect(() => validateOutreach(draft, c, analysis)).toThrow(/recipient/i);
    expect(() => validateOutreach({ ...draft, recipient: 'aisha@example.edu', language: 'ar' }, c, analysis)).toThrow(/language/i);
    expect(() => validateOutreach({ ...draft, recipient: 'aisha@example.edu', citedPublicationIds: [] }, c, analysis)).toThrow();
  });
});
