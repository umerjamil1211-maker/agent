import type { AgentKey, EventAgent, LeadStatus, SourceType } from './types';

export const SOURCE_LABEL: Record<SourceType, string> = {
  ARTICLE: 'Article',
  PUBMED: 'PubMed',
  ORCID: 'ORCID',
  FACULTY_PAGE: 'Faculty page',
  DEPT_DIRECTORY: 'Dept directory',
  LAB_PAGE: 'Lab page',
  CLINICAL_TRIAL: 'ClinicalTrials.gov',
  WEB_PAGE: 'Web page',
};

export const STATUS_LABEL: Record<LeadStatus, string> = {
  NEW: 'New',
  NEEDS_CONTACT: 'Needs contact',
  QUALIFIED: 'Qualified',
  REJECTED: 'Rejected',
  CONTACTED: 'Contacted',
};

export const AGENT_LABEL: Record<EventAgent, string> = {
  linkedin: 'LinkedIn agent',
  researcher: 'Lead researcher',
  analyst: 'Research analyst',
  qualifier: 'CRM qualification',
  outreach: 'Outreach agent',
  system: 'System',
};

/** One restrained identity colour per agent, used for dots and initials only. */
export const AGENT_TONE: Record<EventAgent, { dot: string; chip: string; text: string }> = {
  linkedin: { dot: 'bg-[#0a66c2]', chip: 'bg-[#e8f1fb] text-[#0a66c2] ring-[#b9d4f1]', text: 'text-[#0a66c2]' },
  researcher: { dot: 'bg-brand-500', chip: 'bg-brand-50 text-brand-700 ring-brand-200', text: 'text-brand-700' },
  analyst: { dot: 'bg-sky-500', chip: 'bg-sky-50 text-sky-700 ring-sky-200', text: 'text-sky-700' },
  qualifier: { dot: 'bg-amber-500', chip: 'bg-amber-50 text-amber-800 ring-amber-200', text: 'text-amber-800' },
  outreach: { dot: 'bg-violet-500', chip: 'bg-violet-50 text-violet-700 ring-violet-200', text: 'text-violet-700' },
  system: { dot: 'bg-slate-400', chip: 'bg-slate-100 text-slate-600 ring-slate-200', text: 'text-slate-600' },
};

export const AGENT_ORDER: AgentKey[] = ['linkedin', 'researcher', 'analyst', 'qualifier', 'outreach'];

export const DISCOVERY_LABEL: Record<string, string> = { openalex: 'OpenAlex', crossref: 'Crossref', pubmed: 'PubMed', linkedin: 'LinkedIn agent' };

export function serviceLabel(key: string, services?: Record<string, string>): string {
  return services?.[key] ?? key.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function shortDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

export function relative(iso: string): string {
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return shortDate(iso);
}

export function hostPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return url;
  }
}

export const MISSING_LABEL: Record<string, string> = {
  email: 'Email',
  phone: 'Phone',
  personal_email: 'Personal email',
  verified_email: 'MX-valid email',
  personal_phone: 'Personal phone',
};
