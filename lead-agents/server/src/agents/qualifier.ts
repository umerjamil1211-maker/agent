import type { Lead, Prisma } from '@prisma/client';
import { config } from '../config.js';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { currentBrandId } from '../lib/brand-context.js';
import { serializeLead } from '../lib/serialize.js';
import { daysAgo, normalizeDoi, normalizeName, surnameOf } from '../lib/util.js';
import type { Prospect, RunContext } from '../orchestrator/types.js';
import { decideQualification, FUZZY_DUPLICATE_THRESHOLD, nameInstitutionSimilarity, type QualificationResult } from './qualification-rules.js';

export interface DuplicateMatch {
  lead: Pick<Lead, 'id' | 'name' | 'institution' | 'status'>;
  reason: string;
}

/**
 * Dedupe on: lowercase email, normalized phone, ORCID, OpenAlex author ID, DOI + author,
 * and fuzzy name + institution (Levenshtein similarity >= 0.92).
 */
export async function findDuplicate(p: Prospect, excludeId?: string, brandId: string | null = currentBrandId()): Promise<DuplicateMatch | null> {
  // A person can be a lead of several brands (a researcher may also need a website): dedupe within the brand.
  const notSelf: Prisma.LeadWhereInput = { ...(excludeId ? { id: { not: excludeId } } : {}), ...(brandId ? { brandId } : {}) };
  const select = { id: true, name: true, institution: true, status: true } as const;
  const checks: { where: Prisma.LeadWhereInput; reason: string }[] = [];
  if (p.email) checks.push({ where: { email: p.email.value.toLowerCase() }, reason: `same email ${p.email.value}` });
  if (p.phone) checks.push({ where: { phone: p.phone.value }, reason: `same phone ${p.phone.value}` });
  if (p.linkedin?.url) checks.push({ where: { linkedinUrl: p.linkedin.url }, reason: 'same LinkedIn profile' });
  if (p.post?.url) checks.push({ where: { sources: { array_contains: [{ url: p.post.url }] } }, reason: 'same post' });
  if (p.author.orcid) checks.push({ where: { orcid: p.author.orcid }, reason: `same ORCID ${p.author.orcid}` });
  if (p.author.openalexId) checks.push({ where: { openalexId: p.author.openalexId }, reason: `same OpenAlex author ${p.author.openalexId}` });
  const doi = normalizeDoi(p.paper.doi);
  if (doi) checks.push({ where: { doi, nameNormalized: normalizeName(p.author.name) }, reason: `same DOI + author (${doi})` });
  if (p.leadType === 'business' && p.author.institutionDomain) {
    checks.push({ where: { institutionDomain: p.author.institutionDomain, leadType: 'business' }, reason: `same company website ${p.author.institutionDomain}` });
  }

  for (const check of checks) {
    const lead = await prisma.lead.findFirst({ where: { ...check.where, ...notSelf }, select });
    if (lead) return { lead, reason: check.reason };
  }

  const surname = surnameOf(p.author.name);
  if (surname.length >= 2) {
    const candidates = await prisma.lead.findMany({ where: { nameNormalized: { contains: surname }, ...notSelf }, select, take: 300 });
    for (const lead of candidates) {
      const similarity = nameInstitutionSimilarity({ name: p.author.name, institution: p.author.institution }, lead);
      if (similarity >= FUZZY_DUPLICATE_THRESHOLD) {
        return { lead, reason: `same name + institution (similarity ${similarity.toFixed(2)})` };
      }
    }
  }
  return null;
}

/** Every key this author is known by: ORCID, OpenAlex ID, and name + institution. */
function authorKeys(p: Prospect): string[] {
  const keys = [`name:${normalizeName(p.author.name)}|${(p.author.institution ?? '').toLowerCase().trim()}`];
  if (p.author.orcid) keys.push(`orcid:${p.author.orcid}`);
  if (p.author.openalexId) keys.push(`openalex:${p.author.openalexId}`);
  return keys;
}

/** Was this author already enriched without finding any contact, recently enough to skip? */
export async function recentlyNoContact(p: Prospect): Promise<boolean> {
  if (config.NO_CONTACT_RETRY_DAYS <= 0) return false;
  return (await prisma.noContactAuthor.count({ where: { key: { in: authorKeys(p) }, checkedAt: { gte: daysAgo(config.NO_CONTACT_RETRY_DAYS) } } })) > 0;
}

/** Remember an author with no published contact, so later runs skip them. Never fails the run. */
export async function rememberNoContact(p: Prospect): Promise<void> {
  try {
    for (const key of authorKeys(p)) {
      await prisma.noContactAuthor.upsert({ where: { key }, create: { key, name: p.author.name }, update: { checkedAt: new Date() } });
    }
  } catch {
    // The skip list is an optimisation: a database hiccup here must not stop the run.
  }
}

async function isSuppressed(p: Prospect): Promise<boolean> {
  const or: Prisma.SuppressionWhereInput[] = [];
  if (p.email) {
    or.push({ email: p.email.value.toLowerCase() });
    const domain = p.email.value.split('@')[1];
    if (domain) or.push({ domain });
  }
  if (!or.length) return false;
  return (await prisma.suppression.count({ where: { OR: or } })) > 0;
}

async function contactedRecently(p: Prospect, brandId: string): Promise<boolean> {
  const or: Prisma.LeadWhereInput[] = [];
  if (p.existingLeadId) or.push({ id: p.existingLeadId });
  if (p.email) or.push({ email: p.email.value.toLowerCase() });
  if (p.author.orcid) or.push({ orcid: p.author.orcid });
  if (!or.length) return false;
  return (await prisma.lead.count({ where: { OR: or, brandId, contactedAt: { gte: daysAgo(config.RECONTACT_DAYS) } } })) > 0;
}

function leadData(p: Prospect, decision: QualificationResult, ctx: RunContext): Prisma.LeadUncheckedCreateInput {
  const analysis = p.analysis;
  return {
    brandId: ctx.brand.id,
    leadType: p.leadType ?? 'author',
    website: p.website ?? null,
    jobTitle: p.jobTitle ?? null,
    ...(p.sourceQuery ? { sourceQuery: p.sourceQuery.slice(0, 200) } : {}),
    runId: ctx.runId,
    isDemo: ctx.demo,
    name: p.author.name,
    nameNormalized: normalizeName(p.author.name),
    institution: p.author.institution ?? null,
    institutionDomain: p.author.institutionDomain ?? null,
    country: p.author.country ?? null,
    orcid: p.author.orcid ?? null,
    openalexId: p.author.openalexId ?? null,
    paperTitle: p.paper.title,
    doi: normalizeDoi(p.paper.doi) ?? null,
    journal: p.paper.journal ?? null,
    publishedAt: p.paper.publishedAt ? new Date(p.paper.publishedAt) : null,
    pmid: p.paper.pmid ?? null,
    discoverySource: p.discoveredVia ?? p.paper.source,
    isBookAuthor: p.isBookAuthor,
    email: p.email?.value.toLowerCase() ?? null,
    emailSourceUrl: p.email?.sourceUrl ?? null,
    emailSourceType: p.email?.sourceType ?? null,
    emailVerified: p.email?.verified ?? false,
    emailObfuscated: p.email ? ['obfuscated', 'reversed', 'script'].includes(p.email.method) : false,
    phone: p.phone?.value ?? null,
    phoneRaw: p.phone?.raw ?? null,
    phoneSourceUrl: p.phone?.sourceUrl ?? null,
    phoneSourceType: p.phone?.sourceType ?? null,
    phones: (p.phones ?? (p.phone ? [p.phone] : [])).map(({ value, raw, sourceUrl, sourceType, isGeneric }) => ({ value, raw, sourceUrl, sourceType, isGeneric })),
    emails: (p.emails ?? (p.email ? [p.email] : [])).map(({ value, raw, sourceUrl, sourceType, isGeneric, verified }) => ({ value, raw, sourceUrl, sourceType, isGeneric, verified })),
    isGeneric: Boolean(p.email?.isGeneric || p.phone?.isGeneric),
    domainMismatch: p.email?.domainMismatch ?? false,
    missingFields: decision.missingFields,
    relevantServices: analysis?.relevantServices ?? [],
    fitScore: analysis?.fitScore ?? null,
    reasoning: analysis?.reasoning ?? null,
    evidence: (analysis?.evidence ?? []) as unknown as Prisma.InputJsonValue,
    sources: p.sources as unknown as Prisma.InputJsonValue,
    status: decision.status,
    statusReason: decision.reason,
    enrichAttempts: p.enrichAttempts,
    ...linkedinData(p),
  };
}

/** A lookup that found nothing only stamps the check time: it never erases a profile found earlier. */
function linkedinData(p: Prospect): Partial<Prisma.LeadUncheckedCreateInput> {
  if (!p.linkedinChecked) return {};
  if (!p.linkedin) return { linkedinCheckedAt: new Date() };
  return {
    linkedinUrl: p.linkedin.url,
    linkedinHeadline: p.linkedin.headline ?? null,
    linkedinLocation: p.linkedin.location ?? null,
    linkedinConfidence: p.linkedin.confidence,
    linkedinReasons: p.linkedin.reasons,
    linkedinCheckedAt: new Date(),
  };
}

/**
 * Agent 3. Returns the stored lead, or null when the prospect was a duplicate
 * (duplicates are logged and never inserted).
 */
export async function qualifyProspect(p: Prospect, ctx: RunContext): Promise<Lead | null> {
  const duplicate = await findDuplicate(p, p.existingLeadId, ctx.brand.id);
  if (duplicate) {
    ctx.stats.duplicates += 1;
    await ctx.emit('qualifier', 'duplicate_skipped', `Duplicate skipped: ${p.author.name} matches existing lead ${duplicate.lead.name} (${duplicate.reason})`, {
      level: 'warn',
      leadId: duplicate.lead.id,
      data: { author: p.author.name, matchedLeadId: duplicate.lead.id, reason: duplicate.reason },
    });
    return null;
  }

  const decision = decideQualification({
    email: p.email,
    phone: p.phone,
    fitScore: p.analysis?.fitScore ?? 0,
    competitor: p.analysis?.competitor ?? p.analysis?.instructionBreak,
    suppressed: await isSuppressed(p),
    contactedRecently: await contactedRecently(p, ctx.brand.id),
    // A lead from the team's own list ("only on this link"): the team chose it, so no fit score drops it.
    fitThreshold: fromTeamList(p, ctx) ? 0 : config.FIT_THRESHOLD,
    recontactDays: config.RECONTACT_DAYS,
  });

  if (decision.status === 'NEEDS_CONTACT' && p.post) {
    decision.reason = `Asked in a public ${postNetworkLabel(p.post.network)} post that prints no email or phone: reply on the post`;
  }
  const data = leadData(p, decision, ctx);
  const lead = p.existingLeadId
    ? await prisma.lead.update({ where: { id: p.existingLeadId }, data: { ...data, enrichAttempts: { increment: 1 } } })
    : await prisma.lead.create({ data });

  bus.publish({ kind: 'lead', payload: serializeLead(lead) });

  if (decision.status === 'QUALIFIED') ctx.stats.qualified += 1;
  else if (decision.status === 'NEEDS_CONTACT') ctx.stats.needsContact += 1;
  else ctx.stats.rejected += 1;

  const verb = { QUALIFIED: 'Lead qualified', NEEDS_CONTACT: 'Needs contact', REJECTED: 'Lead rejected' }[decision.status];
  await ctx.emit('qualifier', `lead_${decision.status.toLowerCase()}`, `${verb}: ${lead.name} — ${decision.reason}`, {
    level: decision.status === 'QUALIFIED' ? 'success' : decision.status === 'NEEDS_CONTACT' ? 'warn' : 'info',
    leadId: lead.id,
    data: { status: decision.status, missingFields: decision.missingFields, fitScore: lead.fitScore, reason: decision.reason },
  });
  return lead;
}

function postNetworkLabel(network: string): string {
  return ({ instagram: 'Instagram', facebook: 'Facebook', x: 'X', tiktok: 'TikTok', linkedin: 'LinkedIn', reddit: 'Reddit' } as Record<string, string>)[network] ?? network;
}

/** A lead found on the brand's own links in a links-only run: the team picked that list as its market. */
export function fromTeamList(p: Pick<Prospect, 'sourceQuery'>, ctx: { brand: { linksOnly?: boolean } }): boolean {
  return Boolean(ctx.brand.linksOnly && p.sourceQuery?.startsWith('Your link'));
}
