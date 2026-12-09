export type AgentKey = 'researcher' | 'analyst' | 'qualifier' | 'outreach';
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
  isGeneric: boolean;
  domainMismatch: boolean;
  missingFields: string[];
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
}

export interface ServerState {
  agents: AgentState[];
  run: RunInfo | null;
  lastRun: RunInfo | null;
  live: { ready: boolean; missing: string[]; warnings: string[] };
  mailer: boolean;
  defaultMode: 'live' | 'demo';
  defaults: { topics: string[]; maxLeads: number; sinceDays: number; fitThreshold: number };
  services: Record<string, string>;
}

export interface LeadDetail extends Lead {
  drafts: Draft[];
  events: AgentEvent[];
}
