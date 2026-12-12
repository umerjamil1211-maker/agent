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
  scout: 'Lead scout',
  researcher: 'Lead researcher',
  phone: 'Phone hunter',
  analyst: 'Research analyst',
  qualifier: 'CRM qualification',
  outreach: 'Outreach agent',
  system: 'System',
};

/** One restrained identity colour per agent, used for dots and initials only. */
export const AGENT_TONE: Record<EventAgent, { dot: string; chip: string; text: string }> = {
  linkedin: { dot: 'bg-[#3b8de0]', chip: 'bg-[#0d2238] text-[#7db4ec] ring-[#1d3d60]', text: 'text-[#7db4ec]' },
  scout: { dot: 'bg-[#3fb8a8]', chip: 'bg-[#0e2522] text-[#6fd3c5] ring-[#1d443f]', text: 'text-[#6fd3c5]' },
  researcher: { dot: 'bg-brand-400', chip: 'bg-brand-50 text-brand-700 ring-brand-200', text: 'text-brand-700' },
  phone: { dot: 'bg-[#e8875b]', chip: 'bg-[#2a1810] text-[#f0a37f] ring-[#4a2a1c]', text: 'text-[#f0a37f]' },
  analyst: { dot: 'bg-sky-500', chip: 'bg-sky-50 text-sky-700 ring-sky-200', text: 'text-sky-700' },
  qualifier: { dot: 'bg-amber-500', chip: 'bg-amber-50 text-amber-800 ring-amber-200', text: 'text-amber-800' },
  outreach: { dot: 'bg-violet-500', chip: 'bg-violet-50 text-violet-700 ring-violet-200', text: 'text-violet-700' },
  system: { dot: 'bg-slate-400', chip: 'bg-slate-100 text-slate-600 ring-slate-200', text: 'text-slate-600' },
};

export const AGENT_ORDER: AgentKey[] = ['linkedin', 'scout', 'researcher', 'phone', 'analyst', 'qualifier', 'outreach'];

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
