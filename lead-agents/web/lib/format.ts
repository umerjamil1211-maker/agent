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
  linkedin: { dot: 'bg-azure-500', chip: 'bg-azure-50 text-azure-700 ring-azure-200', text: 'text-azure-700' },
  scout: { dot: 'bg-teal-500', chip: 'bg-teal-50 text-teal-700 ring-teal-200', text: 'text-teal-700' },
  researcher: { dot: 'bg-brand-400', chip: 'bg-brand-50 text-brand-700 ring-brand-200', text: 'text-brand-700' },
  phone: { dot: 'bg-coral-500', chip: 'bg-coral-50 text-coral-700 ring-coral-200', text: 'text-coral-700' },
  analyst: { dot: 'bg-sky-500', chip: 'bg-sky-50 text-sky-700 ring-sky-200', text: 'text-sky-700' },
  qualifier: { dot: 'bg-amber-500', chip: 'bg-amber-50 text-amber-800 ring-amber-200', text: 'text-amber-800' },
  outreach: { dot: 'bg-violet-500', chip: 'bg-violet-50 text-violet-700 ring-violet-200', text: 'text-violet-700' },
  system: { dot: 'bg-slate-400', chip: 'bg-slate-100 text-slate-600 ring-slate-200', text: 'text-slate-600' },
};

/** Each agent's identity colour as an RGB variable, for beams, halos and rings (components/ui/motion). */
export const AGENT_RGB: Record<EventAgent, string> = {
  linkedin: 'var(--c-azure-500)',
  scout: 'var(--c-teal-500)',
  researcher: 'var(--c-brand-400)',
  phone: 'var(--c-coral-500)',
  analyst: 'var(--c-sky-500)',
  qualifier: 'var(--c-amber-500)',
  outreach: 'var(--c-violet-500)',
  system: 'var(--c-slate-400)',
};

export const AGENT_ORDER: AgentKey[] = ['linkedin', 'scout', 'researcher', 'phone', 'analyst', 'qualifier', 'outreach'];

export const DISCOVERY_LABEL: Record<string, string> = { openalex: 'OpenAlex', crossref: 'Crossref', pubmed: 'PubMed', linkedin: 'LinkedIn agent', instagram: 'Instagram', facebook: 'Facebook', x: 'X (Twitter)', tiktok: 'TikTok', reddit: 'Reddit', web: 'Web search' };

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

const POST_NETWORKS: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', x: 'X', tiktok: 'TikTok', linkedin: 'LinkedIn', reddit: 'Reddit' };

/**
 * The social network a lead was found on (Instagram, Facebook, X, TikTok, Reddit, or a LinkedIn post),
 * or null. LinkedIn agent leads are not social leads: only a LinkedIn post that asked for the service is.
 */
export function socialNetworkOf(lead: { discoverySource: string; paperTitle: string }): string | null {
  const network = POST_NETWORKS[lead.discoverySource];
  if (!network) return null;
  if (lead.discoverySource === 'linkedin' && !/^Asked on LinkedIn/.test(lead.paperTitle)) return null;
  return network;
}

/**
 * A social lead named after its post ("Reddit post in r/dubai: a CRM for a dental clinic"): the
 * need as the title and "Reddit post · r/dubai" as the line under it. Other names stay as they are.
 */
export function socialPostName(name: string): { title: string; where: string } | null {
  const m = /^(Instagram|Facebook|X \(Twitter\)|X|TikTok|LinkedIn|Reddit) post(?: in ([^:]+))?:\s*(.+)$/.exec(name);
  return m ? { title: m[3]!, where: `${m[1]} post${m[2] ? ` · ${m[2]}` : ''}` } : null;
}

/** A buyer who asked in a public social post and printed no contact: the post to answer on. */
export function postToAnswer(lead: { status: string; discoverySource: string; sources: { url: string }[] }): { url: string; network: string } | null {
  const network = POST_NETWORKS[lead.discoverySource];
  const url = lead.sources[0]?.url;
  if (lead.status !== 'NEEDS_CONTACT' || !network || !url) return null;
  return { url, network };
}
