export type AgentKey = 'linkedin' | 'scout' | 'researcher' | 'phone' | 'analyst' | 'qualifier' | 'outreach';
export type EventAgent = AgentKey | 'system';
export type AgentStatus = 'idle' | 'running' | 'waiting' | 'error';
export type LeadStatus = 'NEW' | 'NEEDS_CONTACT' | 'QUALIFIED' | 'REJECTED' | 'CONTACTED';
export type SourceType = 'ARTICLE' | 'PUBMED' | 'ORCID' | 'FACULTY_PAGE' | 'DEPT_DIRECTORY' | 'LAB_PAGE' | 'CLINICAL_TRIAL' | 'WEB_PAGE';
export type DraftStatus = 'GENERATING' | 'PENDING_REVIEW' | 'SENT' | 'REJECTED' | 'FAILED';

export interface Assignment {
  id: string;
  label: string;
}

/** One action of a sub-agent. */
export interface WorkerStep {
  at: string;
  kind: string;
  text: string;
  level: 'info' | 'success' | 'warn' | 'error';
}

/** A sub-agent: one of several parallel workers of an agent. */
export interface WorkerState {
  id: string;
  name: string;
  status: 'idle' | 'working';
  label: string | null;
  task: string | null;
  startedAt: string | null;
  steps: WorkerStep[];
  found: { emails: number; phones: number };
  done: number;
}

export interface AgentState {
  brandId?: string | null;
  key: AgentKey;
  name: string;
  role: string;
  status: AgentStatus;
  currentTask: string | null;
  active: Assignment | null;
  queued: Assignment[];
  processed: number;
  errors: number;
  lastError: string | null;
  workers?: WorkerState[];
  updatedAt: string;
}

export interface AgentEvent {
  id: string;
  brandId?: string | null;
  runId: string | null;
  agent: EventAgent;
  type: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  leadId: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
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
  target?: number;
  noContact?: number;
  fastLane?: number;
}

export interface RunInfo {
  id: string;
  brandId?: string | null;
  brandName?: string;
  mode: 'LIVE' | 'DEMO';
  status: 'RUNNING' | 'PAUSED' | 'STOPPED' | 'COMPLETED' | 'FAILED';
  params: Record<string, unknown>;
  stats: RunStats;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  paused?: boolean;
  stopping?: boolean;
  active?: boolean;
}

export interface Evidence {
  claim: string;
  sourceUrl: string;
}

export interface SourceRecord {
  url: string;
  type: string;
  title?: string;
}

export interface ContactEntry {
  value: string;
  raw?: string;
  sourceUrl: string | null;
  sourceType: SourceType | null;
  isGeneric: boolean;
}

export interface Lead {
  id: string;
  brandId: string | null;
  /** author = academic author found through a paper; business = company / person found on the web */
  leadType: 'author' | 'business';
  website: string | null;
  jobTitle: string | null;
  runId: string | null;
  isDemo: boolean;
  name: string;
  institution: string | null;
  institutionDomain: string | null;
  country: string | null;
  orcid: string | null;
  openalexId: string | null;
  paperTitle: string;
  doi: string | null;
  journal: string | null;
  publishedAt: string | null;
  pmid: string | null;
  discoverySource: string;
  isBookAuthor: boolean;
  email: string | null;
  emailSourceUrl: string | null;
  emailSourceType: SourceType | null;
  emailVerified: boolean;
  emailObfuscated: boolean;
  phone: string | null;
  phoneRaw: string | null;
  phoneSourceUrl: string | null;
  phoneSourceType: SourceType | null;
  /** Every phone / email found for the author (up to 3 each), primary first. */
  phones: ContactEntry[];
  emails: (ContactEntry & { verified?: boolean })[];
  isGeneric: boolean;
  domainMismatch: boolean;
  missingFields: string[];
  linkedinUrl: string | null;
  linkedinHeadline: string | null;
  linkedinLocation: string | null;
  linkedinConfidence: 'high' | 'medium' | null;
  linkedinReasons: string[];
  linkedinCheckedAt: string | null;
  phoneOptIn: boolean;
  repliedAt: string | null;
  whatsappSentAt: string | null;
  /** Whether this lead may get a WhatsApp message, computed by the API. */
  whatsapp: WhatsAppEligibility;
  relevantServices: string[];
  fitScore: number | null;
  reasoning: string | null;
  evidence: Evidence[];
  sources: SourceRecord[];
  status: LeadStatus;
  statusReason: string | null;
  enrichAttempts: number;
  contactedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Draft {
  id: string;
  brandId?: string | null;
  leadId: string;
  subject: string;
  body: string;
  services: string[];
  flags: string[];
  status: DraftStatus;
  reviewNote: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  lead?: {
    id: string;
    leadType?: 'author' | 'business';
    name: string;
    institution: string | null;
    email: string | null;
    paperTitle: string;
    isDemo: boolean;
    phone?: string | null;
    whatsappSentAt?: string | null;
    whatsapp?: WhatsAppEligibility;
  } | null;
}

export interface Stats {
  total: number;
  byStatus: Partial<Record<LeadStatus, number>>;
  drafts: Partial<Record<DraftStatus, number>>;
  enrichment: { withEmail: number; withPhone: number; withBoth: number; verified: number; pctEmail: number; pctPhone: number; pctBoth: number };
  linkedin?: { withProfile: number; checked: number; pct: number };
}

export interface LinkedInJob {
  running: boolean;
  total: number;
  done: number;
  found: number;
  failed: number;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
}

export type BrandEngine = 'papers' | 'web';

export interface ServerState {
  brand: { id: string; name: string; websiteUrl: string; engine: BrandEngine; categoryId: string; categoryName: string; socials?: SocialNetwork[]; webSearch?: boolean; sourceLinks?: string[]; linksOnly?: boolean; instructions?: string };
  agents: AgentState[];
  run: RunInfo | null;
  activeRuns?: RunInfo[];
  lastRun: RunInfo | null;
  live: { ready: boolean; missing: string[]; warnings: string[] };
  mailer: boolean;
  whatsapp?: { enabled: boolean; ready: boolean };
  linkedin?: { enabled: boolean; job: LinkedInJob; /** Web search for LinkedIn profiles is set up (service brands use it for decision makers). */ search?: boolean };
  llm?: LlmLoad;
  defaultMode: 'live' | 'demo';
  defaults: { topics: string[]; queries?: string[]; selectedCountries?: string[]; sources?: string[]; strategyApplied?: boolean; countries?: { code: string; name: string }[]; countriesLocked?: boolean; maxLeads: number; sinceDays: number; fitThreshold: number; team?: { scouts?: number; researchers: number; phoneHunters: number; analysts: number; writers: number } };
  services: Record<string, string>;
  sourceCatalog?: SourceCatalogEntry[];
}

export interface LeadDetail extends Lead {
  drafts: Draft[];
  events: AgentEvent[];
  whatsappMessages?: { id: string; to: string; status: 'SENT' | 'FAILED'; error: string | null; createdAt: string }[];
}

export interface WhatsAppEligibility {
  ok: boolean;
  reason: string | null;
  /** Digits with country code, as WhatsApp gets it. */
  to: string | null;
}

export type WhatsAppOutcome = { status: 'sent'; to: string; waMessageId: string } | { status: 'skipped'; reason: string } | { status: 'failed'; reason: string };

export interface WhatsAppSettingsInfo {
  brand: { id: string; name: string };
  enabled: boolean;
  configured: boolean;
  ready: boolean;
  phoneNumberId: string | null;
  businessAccountId: string | null;
  hasToken: boolean;
  apiVersion: string;
  templateName: string | null;
  templateLanguage: string;
  bodyParams: string[];
  dailyLimit: number;
  displayPhone: string | null;
  verifiedName: string | null;
  lastTestedAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  sentLast24h: number;
  paramSources: { key: string; label: string }[];
  recent: { id: string; to: string; status: 'SENT' | 'FAILED'; error: string | null; template: string; createdAt: string; lead: { id: string; name: string } | null }[];
}

export interface SmtpAccount {
  id: string;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  username: string | null;
  hasPassword: boolean;
  fromEmail: string;
  fromName: string | null;
  dailyLimit: number;
  enabled: boolean;
  position: number;
  pausedUntil: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastUsedAt: string | null;
  sentLast24h: number;
  remaining: number;
  state: 'ready' | 'limit' | 'paused' | 'disabled';
  /** Its inbox is read over IMAP: new emails get a reply draft in Marketing → Inbox. */
  readInbox: boolean;
  imapHost: string | null;
  /** The IMAP server actually used (the one set, or the SMTP host with smtp. → imap.). */
  imapHostUsed: string;
  imapPort: number;
  imapCheckedAt: string | null;
  imapError: string | null;
}

export interface SmtpList {
  brand?: { id: string; name: string };
  max: number;
  accounts: SmtpAccount[];
  totals: { accounts: number; ready: number; sentLast24h: number; capacity: number; remaining: number };
}

export interface SourceCatalogEntry {
  key: string;
  label: string;
  description: string;
  bestFor: string;
  contacts: string;
}

export interface SourceVerdict {
  key: string;
  use: boolean;
  priority: number;
  reason: string;
}

export interface SourceIdea {
  name: string;
  url: string;
  why: string;
  leads: string;
}

export interface PlannedQuery {
  query: string;
  why: string;
  results: number | null;
  sample: { title: string; url: string }[];
}

export interface SourceStrategyInfo {
  websiteUrl: string;
  status: 'idle' | 'running' | 'ready' | 'failed';
  engine: BrandEngine;
  profile: { businessName: string; summary: string; offerings: string[]; idealCustomers: string[]; buyingSignals: string[]; engineReason?: string } | null;
  topics: string[];
  countries: { code: string; name: string }[];
  queries: PlannedQuery[] | null;
  appliedQueries: string[];
  sources: SourceVerdict[] | null;
  ideas: SourceIdea[] | null;
  pagesRead: { url: string; title: string }[] | null;
  applied: boolean;
  appliedSources: string[];
  appliedTopics: string[];
  error: string | null;
  startedAt: string | null;
  analyzedAt: string | null;
}

export interface SourcesResponse {
  catalog: SourceCatalogEntry[];
  busy: boolean;
  brand: { id: string; name: string; websiteUrl: string; engine: BrandEngine; services: { key: string; name: string }[] };
  strategy: SourceStrategyInfo;
  /** What each web search has brought in, keyed by the search in lower case. */
  searchScores?: Record<string, { leads: number; qualified: number; contacted: number }>;
}

export interface BrandSummary {
  id: string;
  categoryId: string;
  name: string;
  slug: string;
  websiteUrl: string;
  description: string | null;
  color: string;
  engine: BrandEngine;
  services: { key: string; name: string }[];
  senderName: string | null;
  address: string | null;
  logoUrl: string | null;
  /** The only countries its agents take leads from; empty = no limit. */
  countries: { code: string; name: string }[];
  /** Social networks its social media runs search; empty = Instagram + Facebook. */
  socials?: SocialNetwork[];
  /** Off: leads come only from its social networks (no web search, no website visits). */
  webSearch?: boolean;
  /** Sites the team pointed the Lead scout at (a directory, a Facebook group ...): searched first in every run. */
  sourceLinks?: string[];
  /** On: leads only from sourceLinks, no other web search. */
  linksOnly?: boolean;
  /** In force for runs: the switch, or the instructions say "only on this link". */
  linksOnlyActive?: boolean;
  /** Where its approved drafts can go out: its own mailboxes (or the .env one for MacWill), its WhatsApp number. */
  channels: { mailboxes: number; envMailbox: boolean; whatsapp: boolean };
  instructions: Instructions;
  /** Starts the brand's lead hunt by itself on these weekdays (0 = Sunday) at this hour, server time. */
  autopilot: { on: boolean; days: number[]; hour: number; leads: number; lastAt: string | null; nextAt: string | null };
  /** The last 7 days. */
  week: { leads: number; qualified: number; sent: number };
  leads: number;
  qualified: number;
  pendingReview: number;
  plan: 'none' | 'analysing' | 'ready' | 'applied' | 'failed';
  run: { id: string; status: RunInfo['status']; paused?: boolean; stopping?: boolean; qualified: number; target: number; startedAt: string } | null;
}

export interface CategorySummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon: string;
  color: string;
  instructions: Instructions;
  brands: BrandSummary[];
}

export interface Workspaces {
  categories: CategorySummary[];
  /** Every brand together, the last 7 days. */
  week?: { leads: number; qualified: number; sent: number; pendingReview: number };
  serverTime?: string;
  serverOffsetMinutes?: number;
}

/** How busy the model is across every brand's run. */
export interface LlmLoad {
  limit: number;
  active: number;
  waiting: number;
  byBrand: Record<string, { active: number; waiting: number }>;
  structured: number;
  repaired: number;
  failed: number;
}

/** The team's instructions for the agents' system prompts, per agent ("all" goes to every one). */
export type InstructionKey = 'all' | 'strategist' | 'finder' | 'analyst' | 'writer';
export type Instructions = Partial<Record<InstructionKey, string>>;

/** Every agent's system prompt for one brand, as the model gets it. */
export interface AgentPrompts {
  brand: { id: string; name: string; engine: BrandEngine };
  agents: { key: Exclude<InstructionKey, 'all'>; label: string; prompt: string }[];
}

export type SocialNetwork = 'instagram' | 'facebook' | 'x' | 'tiktok' | 'linkedin' | 'reddit';
