import type { ContactSourceType } from '@prisma/client';
import type { AgentKey, EventLevel } from '../events/bus.js';
import type { EmailMethod } from '../lib/extract.js';
import type { BrandInfo } from '../lib/brands.js';
import type { LinkedInMatch } from '../lib/linkedin.js';
import type { RunControl } from './control.js';
import type { LeadTarget } from './target.js';

/** Every public database the Lead scout can search. */
export type SourceKey = 'openalex' | 'crossref' | 'pubmed' | 'europepmc' | 'clinicaltrials';

export interface ContactFinding {
  value: string; // email (lowercase) or phone in E.164
  raw: string; // exact string on the page
  sourceUrl: string;
  sourceType: ContactSourceType;
  isGeneric: boolean;
}

export interface EmailFinding extends ContactFinding {
  method: EmailMethod;
  verified: boolean; // MX present
  domainMismatch: boolean;
}

export type PhoneFinding = ContactFinding;

export interface SourceRecord {
  url: string;
  type: string; // ARTICLE | PUBMED | ORCID | FACULTY_PAGE | DEPT_DIRECTORY | LAB_PAGE | OPENALEX | CROSSREF | ROR | SEARCH
  title?: string;
}

export interface Analysis {
  relevantServices: string[];
  evidence: { claim: string; sourceUrl: string }[];
  fitScore: number;
  reasoning: string;
  /** Set when the competitor check rejected the lead: why (it sells the brand's kind of service, or is no buyer). */
  competitor?: string;
  /** Set when the lead breaks one of the team's instructions about which leads to take: why. */
  instructionBreak?: string;
}

/**
 * One lead moving through the pipeline: an academic author (papers engine) or a business / person
 * found on the web (web engine; `author` is then the person or company, `paper.title` the signal
 * that surfaced them). Nothing is written to `leads` until stage 3.
 */
export interface Prospect {
  key: string;
  existingLeadId?: string;
  /** author (default) | business */
  leadType?: 'author' | 'business';
  /** The business's own website (web leads). */
  website?: string;
  /** Web leads: the title and start of the business's own home page, so agents see what it sells. */
  siteAbout?: string;
  /** The person's role, when the page names one (web leads). */
  jobTitle?: string;
  /** Web leads: the planned search that found them, so each search can be scored. */
  sourceQuery?: string;
  /** A public post where this person asked for the brand's service (social buyer posts). */
  post?: { url: string; network: string; poster?: string; business?: string };
  author: {
    name: string;
    orcid?: string;
    openalexId?: string;
    institution?: string;
    institutionDomain?: string;
    country?: string;
    correspondingConfirmed: boolean;
  };
  paper: {
    title: string;
    doi?: string;
    journal?: string;
    publishedAt?: string; // YYYY-MM-DD
    pmid?: string;
    source: SourceKey | 'web';
    topics: string[];
    type?: string;
  };
  isBookAuthor: boolean;
  /**
   * Contacts printed for this author in the record itself (PubMed / Europe PMC affiliation, a
   * ClinicalTrials.gov contact), before verification. `sourceType` defaults to PUBMED.
   */
  harvested?: { email?: string; phone?: string; raw: string; sourceUrl: string; sourceType?: ContactSourceType };
  /**
   * Business lead whose own site printed no email or phone: the Phone & email hunter searches the web
   * for them, and the lead is dropped only if it still has neither.
   */
  huntContact?: boolean;
  /** Set when the Lead scout verified a harvested email: the researcher's email search is skipped. */
  fastLane?: boolean;
  /** Primary contacts: the best (personal first) of the lists below. */
  email?: EmailFinding;
  phone?: PhoneFinding;
  /** Every distinct contact of this author found during enrichment (up to MAX_CONTACTS_PER_KIND), primary first. */
  emails?: EmailFinding[];
  phones?: PhoneFinding[];
  sources: SourceRecord[];
  analysis?: Analysis;
  enrichAttempts: number;
  /** Public LinkedIn profile from the search index; `linkedinChecked` is set once a lookup ran. */
  linkedin?: LinkedInMatch;
  linkedinChecked?: boolean;
  /** Set when the LinkedIn agent found this author (the paper still comes from OpenAlex). */
  discoveredVia?: 'linkedin' | 'instagram' | 'facebook' | 'x' | 'tiktok' | 'reddit';
}

export interface RunStats {
  discovered: number;
  duplicates: number;
  enriched: number;
  withEmail: number;
  withPhone: number;
  qualified: number;
  needsContact: number;
  rejected: number;
  drafts: number;
  errors: number;
  /** Lead target for discovery runs (qualified leads with an email or phone); 0 when there is none. */
  target: number;
  /** Authors enriched but skipped because no email or phone was published anywhere. */
  noContact: number;
  /** Authors whose email was printed in the paper record: no researcher search was needed. */
  fastLane: number;
}

export function emptyStats(target = 0): RunStats {
  return {
    discovered: 0,
    duplicates: 0,
    enriched: 0,
    withEmail: 0,
    withPhone: 0,
    fastLane: 0,
    qualified: 0,
    needsContact: 0,
    rejected: 0,
    drafts: 0,
    errors: 0,
    target,
    noContact: 0,
  };
}

export interface EmitOptions {
  level?: EventLevel;
  leadId?: string | null;
  data?: Record<string, unknown>;
}

export interface RunContext {
  runId: string;
  /** The brand this run finds leads for: its services, sender and engine. */
  brand: BrandInfo;
  /** Demo runs store their leads with isDemo=true; their drafts are never really sent. */
  demo: boolean;
  control: RunControl;
  stats: RunStats;
  emit(agent: AgentKey | 'system', type: string, message: string, options?: EmitOptions): Promise<void>;
  /** Set when the whole run must end, e.g. the OpenAI key was rejected. */
  fatalError: string | null;
  /** Live discovery runs: stop once this many qualified leads exist. */
  target?: LeadTarget;
}

/** Errors no retry or next author can fix: a rejected API key or missing permission. */
export function isFatalError(error: unknown): boolean {
  const e = error as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (e?.status === 401 || e?.status === 403) return true;
  // Search account out of credits (or its key refused): no further search can work.
  if ((error as { name?: unknown } | null)?.name === 'SearchCreditsError') return true;
  // 429 is usually a rate limit (retryable), but "insufficient_quota" / no credits will not fix itself.
  return isQuotaError(error);
}

/** The OpenAI account is out of credits: every further call fails the same way. */
export function isQuotaError(error: unknown): boolean {
  const e = error as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (e?.status !== 429) return false;
  return e.code === 'insufficient_quota' || /no credits|insufficient[_ ]quota|exceeded your current quota|billing/i.test(String(e.message ?? ''));
}

/** How many phones / emails are kept per author. */
export const MAX_CONTACTS_PER_KIND = 3;

export function prospectLabel(p: Prospect): string {
  return p.author.institution ? `${p.author.name} · ${p.author.institution}` : p.author.name;
}
