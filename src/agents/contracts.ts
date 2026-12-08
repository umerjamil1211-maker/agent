import { z } from 'zod';

const text = z.string().trim().min(1);
const webUrl = z.string().url().refine((value) => /^https:\/\//i.test(value), 'HTTPS source required');
export const candidateSchema = z.object({
  identityKey: text.max(190), name: text.max(250), role: text.nullable(), institution: text.nullable(),
  country: z.string().regex(/^[A-Z]{2}$/).nullable(), profileUrl: webUrl.nullable(),
  authorIds: z.array(webUrl).max(20),
  contacts: z.array(z.object({
    kind: z.enum(['email', 'phone']), value: text.max(250), source: webUrl, observedAt: z.string().datetime(),
  }).superRefine((contact, ctx) => {
    if (contact.kind === 'email' && !z.string().email().safeParse(contact.value).success) {
      ctx.addIssue({ code: 'custom', message: 'Invalid professional email' });
    }
  })).max(20),
  language: z.enum(['en', 'ar']).nullable(), languageSource: webUrl.nullable(), identityUncertain: z.boolean(),
  publications: z.array(z.object({
    id: text.max(250), title: text.max(2000), year: z.number().int().nullable(), url: webUrl,
    source: z.enum(['openalex', 'crossref', 'pubmed']),
  })).max(20),
  sources: z.array(z.object({ url: webUrl, provider: text.max(100), observedAt: z.string().datetime() })).max(50),
  missing: z.array(text.max(100)).max(20),
});
export type Candidate = z.infer<typeof candidateSchema>;

export const policySchema = z.object({
  approved: z.boolean(), countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1),
  minimumScore: z.number().int().min(1).max(4),
  services: z.array(z.object({ id: text.max(100), description: text.max(2000) })).min(1).max(20),
  signature: text.max(1000),
});
export type CompanyPolicy = z.infer<typeof policySchema>;

export const analysisSchema = z.object({
  summary: text.max(2000), publicationId: text.nullable(), service: text.nullable(), reason: text.max(2000),
  weakEvidence: z.boolean(), identityMismatch: z.boolean(), interestConfirmed: z.literal(false),
});
export type Analysis = z.infer<typeof analysisSchema>;
export interface Qualification {
  score: number; qualified: boolean; canDraft: boolean; reasons: string[];
}
export const outreachSchema = z.object({
  recipient: z.string().email(), channel: z.literal('email'), language: z.enum(['en', 'ar']),
  subject: text.max(250).refine((value) => !/[\r\n]/.test(value), 'Subject contains a newline'),
  body: text.max(10000), citedPublicationIds: z.array(text).min(1).max(5),
});
export type Outreach = z.infer<typeof outreachSchema>;
export const draftRecordSchema = outreachSchema.extend({
  key: text, leadId: text, version: z.number().int().positive(),
  status: z.enum(['pending', 'approved', 'rejected', 'sent', 'test_sent', 'unknown', 'cancelled']),
  approvedBy: text.nullable(), contentHash: text,
});
export type DraftRecord = z.infer<typeof draftRecordSchema>;

export const discoverySchema = z.object({
  requestId: z.string().regex(/^[\w-]{1,100}$/), discipline: text.max(200),
  countries: z.array(z.enum(['AE', 'SA', 'QA', 'KW', 'BH', 'OM', 'JO'])).min(1).max(7),
  limit: z.number().int().min(1).max(20).default(20),
});
export type DiscoveryRequest = z.infer<typeof discoverySchema>;
export const followupSchema = z.object({ parentKey: text.max(150), dueAt: z.string().datetime({ offset: true }) });
export interface ResearchSeed { authorId?: string; leadId?: string; name?: string; country?: string; followup?: z.infer<typeof followupSchema>; }
export interface Usage { inputTokens: number; outputTokens: number; model: string; }

export function validateAnalysis(value: unknown, candidate: Candidate, policy: CompanyPolicy): Analysis {
  const analysis = analysisSchema.parse(value);
  if (analysis.publicationId && !candidate.publications.some((p) => p.id === analysis.publicationId)) {
    throw new Error('Analyst cited a publication outside the supplied evidence');
  }
  if (analysis.service && !policy.services.some((s) => s.id === analysis.service)) {
    throw new Error('Analyst suggested an unapproved service');
  }
  if (!analysis.weakEvidence && !analysis.publicationId) throw new Error('Strong analysis requires a publication');
  return analysis;
}

/** Policy, identity, and contact eligibility remain deterministic, never AI permissions. */
export function qualifyCandidate(candidate: Candidate, analysis: Analysis, policy: CompanyPolicy): Qualification {
  const score = [candidate.authorIds.length > 0, Boolean(candidate.institution), candidate.publications.length > 0, Boolean(analysis.service)].filter(Boolean).length;
  const reasons: string[] = [];
  if (!policy.approved) reasons.push('company_policy_not_approved');
  if (!candidate.country || !policy.countries.includes(candidate.country)) reasons.push('outside_target_countries');
  if (candidate.identityUncertain || analysis.identityMismatch) reasons.push('identity_review_required');
  if (analysis.weakEvidence) reasons.push('weak_evidence');
  if (score < policy.minimumScore) reasons.push('below_score_threshold');
  const qualified = reasons.length === 0;
  if (!candidate.contacts.some((c) => c.kind === 'email')) reasons.push('professional_email_missing');
  if (!candidate.language || !candidate.languageSource) reasons.push('language_review_required');
  return { score, qualified, canDraft: reasons.length === 0, reasons };
}

export function validateOutreach(value: unknown, candidate: Candidate, analysis: Analysis): Outreach {
  const draft = outreachSchema.parse(value);
  if (!candidate.contacts.some((c) => c.kind === 'email' && c.value.toLowerCase() === draft.recipient.toLowerCase())) {
    throw new Error('Outreach recipient must match an evidenced professional contact');
  }
  if (draft.language !== candidate.language || !candidate.languageSource) throw new Error('Outreach language needs evidence or human review');
  if (!draft.citedPublicationIds.includes(analysis.publicationId ?? '') || draft.citedPublicationIds.some((id) => !candidate.publications.some((p) => p.id === id))) {
    throw new Error('Outreach citation must reference the analyzed publication');
  }
  return draft;
}
