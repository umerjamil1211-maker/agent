export type AgentKey = 'linkedin' | 'researcher' | 'analyst' | 'qualifier' | 'outreach';
export type EventAgent = AgentKey | 'system';
export type AgentStatus = 'idle' | 'running' | 'waiting' | 'error';
export type LeadStatus = 'NEW' | 'NEEDS_CONTACT' | 'QUALIFIED' | 'REJECTED' | 'CONTACTED';
export type SourceType = 'ARTICLE' | 'PUBMED' | 'ORCID' | 'FACULTY_PAGE' | 'DEPT_DIRECTORY' | 'LAB_PAGE' | 'CLINICAL_TRIAL' | 'WEB_PAGE';
export type DraftStatus = 'GENERATING' | 'PENDING_REVIEW' | 'SENT' | 'REJECTED' | 'FAILED';

export interface Assignment {
  id: string;
  label: string;
}

export interface AgentState {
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
  updatedAt: string;
}

export interface AgentEvent {
  id: string;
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
}

export interface RunInfo {
  id: string;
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
  lead?: { id: string; name: string; institution: string | null; email: string | null; paperTitle: string; isDemo: boolean } | null;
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

export interface ServerState {
  agents: AgentState[];
  run: RunInfo | null;
  lastRun: RunInfo | null;
  live: { ready: boolean; missing: string[]; warnings: string[] };
  mailer: boolean;
  linkedin?: { enabled: boolean; job: LinkedInJob };
  defaultMode: 'live' | 'demo';
  defaults: { topics: string[]; countries?: { code: string; name: string }[]; maxLeads: number; sinceDays: number; fitThreshold: number };
  services: Record<string, string>;
}

export interface LeadDetail extends Lead {
  drafts: Draft[];
  events: AgentEvent[];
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
}

export interface SmtpList {
  max: number;
  accounts: SmtpAccount[];
  totals: { accounts: number; ready: number; sentLast24h: number; capacity: number; remaining: number };
}
