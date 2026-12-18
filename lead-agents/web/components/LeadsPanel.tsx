'use client';

import { useMemo, useState } from 'react';
import { MISSING_LABEL, postToAnswer, serviceLabel, shortDate, socialNetworkOf, socialPostName } from '@/lib/format';
import type { Lead, LeadStatus, LinkedInJob, Stats } from '@/lib/types';
import { countryName } from './CountryPicker';
import { buildXlsx, downloadBlob, type Column } from '@/lib/xlsx';
import { toast } from 'sonner';
import { IconCheck, IconChevronDown, IconLinkedIn, IconRefresh, IconSearch, IconSheet } from './icons';
import { Button, Card, cx, FitScore, Flag, LeadStatusBadge, SectionTitle, SourceBadge } from './shared';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';

/** Lead tabs: one per status, and Social media, which gathers every lead found on social media whatever its status. */
type TabKey = LeadStatus | 'SOCIAL';

const TABS: { status: TabKey; label: string; empty: string }[] = [
  {
    status: 'QUALIFIED',
    label: 'Qualified',
    empty: 'No qualified leads yet. A lead qualifies with a personal, MX-valid email and a phone, both with sources, and a fit score of 60 or more.',
  },
  { status: 'NEEDS_CONTACT', label: 'Needs contact', empty: 'Leads missing a published email or phone land here, never dropped. Re-enrich them to search again.' },
  { status: 'REJECTED', label: 'Rejected', empty: 'Low-fit, suppressed and recently contacted authors appear here with the reason.' },
  { status: 'CONTACTED', label: 'Contacted', empty: 'Leads move here after a reviewer approves and sends their email.' },
  {
    status: 'SOCIAL',
    label: 'Social media',
    empty: 'Leads found on Instagram, Facebook, X, TikTok, Reddit and LinkedIn posts appear here, whatever their status. Start a run with “Social media” in Run settings.',
  },
];

const inTab = (lead: Lead, tab: TabKey) => (tab === 'SOCIAL' ? lead.status !== 'REJECTED' && socialNetworkOf(lead) !== null : lead.status === tab);

function Meter({ label, value, count, total }: { label: string; value: number; count: number; total: number }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-ink-muted">{label}</span>
        <span className="text-[11px] tabular-nums text-ink-muted">
          {count}/{total}
        </span>
      </div>
      <div className="mt-1 text-xl font-semibold tabular-nums tracking-tight text-ink">{value.toFixed(value % 1 ? 1 : 0)}%</div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full bg-brand-500 transition-[width] duration-500" style={{ width: `${Math.min(100, value)}%` }} />
      </div>
    </div>
  );
}

export function EnrichmentStats({ stats }: { stats: Stats | null }) {
  const e = stats?.enrichment;
  const total = stats?.total ?? 0;
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-b border-line px-5 py-4 sm:grid-cols-5">
      <div>
        <div className="text-xs text-ink-muted">Leads in CRM</div>
        <div className="mt-1 text-xl font-semibold tabular-nums tracking-tight text-ink">{total}</div>
        <div className="mt-1.5 text-[11px] text-ink-muted">
          <span className="tabular-nums">{e?.verified ?? 0}</span> MX-verified emails
        </div>
      </div>
      <Meter label="With email" value={e?.pctEmail ?? 0} count={e?.withEmail ?? 0} total={total} />
      <Meter label="With phone" value={e?.pctPhone ?? 0} count={e?.withPhone ?? 0} total={total} />
      <Meter label="With both" value={e?.pctBoth ?? 0} count={e?.withBoth ?? 0} total={total} />
      <Meter label="On LinkedIn" value={stats?.linkedin?.pct ?? 0} count={stats?.linkedin?.withProfile ?? 0} total={total} />
    </div>
  );
}

function EmailCell({ lead }: { lead: Lead }) {
  if (!lead.email) return <span className="text-[13px] text-ink-muted">Not found</span>;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="truncate text-[13px] text-ink" title={lead.email}>
          {lead.email}
        </span>
        {lead.emailVerified && (
          <span title="MX record found for this domain" className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-600">
            <IconCheck size={11} strokeWidth={2.4} />
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <SourceBadge type={lead.emailSourceType} url={lead.emailSourceUrl} />
        {lead.emailObfuscated && (
          <Flag tone="slate" title="Decoded from an obfuscated form printed on the page">
            decoded
          </Flag>
        )}
        {lead.domainMismatch && <Flag title="Email domain does not match the institution">domain mismatch</Flag>}
        {lead.isGeneric && lead.missingFields.includes('personal_email') && <Flag>generic</Flag>}
      </div>
    </div>
  );
}

function PhoneCell({ lead }: { lead: Lead }) {
  if (!lead.phone) return <span className="text-[13px] text-ink-muted">Not found</span>;
  return (
    <div className="space-y-1">
      <div className="whitespace-nowrap font-mono text-[12.5px] text-ink" title={lead.phoneRaw ? `Printed as: ${lead.phoneRaw}` : undefined}>
        {lead.phone}
      </div>
      {(lead.phones ?? []).slice(1).map((ph) => (
        <div key={ph.value} className="whitespace-nowrap font-mono text-[12px] text-ink-soft" title={ph.raw ? `Printed as: ${ph.raw}` : undefined}>
          {ph.value}
          {ph.isGeneric && <span className="ml-1 font-sans text-[11px] text-ink-muted">(switchboard)</span>}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-1">
        <SourceBadge type={lead.phoneSourceType} url={lead.phoneSourceUrl} />
        {lead.missingFields.includes('personal_phone') && <Flag>switchboard</Flag>}
      </div>
    </div>
  );
}

/** Small LinkedIn link beside an author's name; opens the profile without opening the drawer. */
export function LinkedInLink({ lead }: { lead: Pick<Lead, 'linkedinUrl' | 'linkedinHeadline' | 'linkedinConfidence' | 'name'> }) {
  if (!lead.linkedinUrl) return null;
  return (
    <a
      href={lead.linkedinUrl}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(e) => e.stopPropagation()}
      title={`${lead.linkedinHeadline ?? 'LinkedIn profile'} · ${lead.linkedinConfidence ?? 'medium'} confidence match`}
      aria-label={`LinkedIn profile of ${lead.name}`}
      className={cx('shrink-0 rounded-sm transition-colors hover:text-[#0a66c2]', lead.linkedinConfidence === 'high' ? 'text-[#0a66c2]/80' : 'text-ink-muted')}
    >
      <IconLinkedIn size={13} />
    </a>
  );
}

function LinkedInBackfill({ job, enabled, onStart }: { job: LinkedInJob | null; enabled: boolean; onStart: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  if (job?.running) {
    const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
    return (
      <div
        className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-[12px] text-ink-soft ring-1 ring-inset ring-line"
        title="Looking up public LinkedIn profiles through search results"
      >
        <IconLinkedIn size={13} className="text-[#0a66c2]" />
        <span className="tabular-nums">
          {job.done}/{job.total} checked · {job.found} found
        </span>
        <span className="h-1 w-14 overflow-hidden rounded-full bg-slate-100">
          <span className="block h-full rounded-full bg-[#0a66c2] transition-[width] duration-500" style={{ width: `${pct}%` }} />
        </span>
      </div>
    );
  }
  return (
    <Button
      size="sm"
      disabled={!enabled || busy}
      title={enabled ? 'Find the public LinkedIn profile of every lead not checked yet' : 'Needs web search to be configured (SEARCH_PROVIDER / SEARCH_API_KEY)'}
      onClick={async () => {
        setBusy(true);
        await onStart();
        setBusy(false);
      }}
    >
      <IconLinkedIn size={13} className="text-[#0a66c2]" /> Find LinkedIn profiles
    </Button>
  );
}

const STATUS_TEXT: Record<LeadStatus, string> = {
  NEW: 'New',
  NEEDS_CONTACT: 'Needs contact',
  QUALIFIED: 'Qualified',
  REJECTED: 'Rejected',
  CONTACTED: 'Contacted',
};

const excelDate = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

/** One spreadsheet row per lead: every email and phone found, with the page each was read from. */
function exportLeads(leads: Lead[], services: Record<string, string> | undefined, business: boolean, fileLabel: string, sheetLabel: string) {
  const columns: Column[] = [
    { header: business ? 'Lead' : 'Author', width: 28 },
    { header: business ? 'Company' : 'Institution', width: 28 },
    { header: 'Job title', width: 22 },
    { header: 'Status', width: 14 },
    { header: 'Fit score', width: 9 },
    { header: 'Email', width: 30 },
    { header: 'Email verified (MX)', width: 12 },
    { header: 'Other emails', width: 30 },
    { header: 'Phone', width: 18 },
    { header: 'Other phones', width: 22 },
    { header: 'Country', width: 16 },
    { header: 'Website', width: 30 },
    { header: 'LinkedIn', width: 34 },
    { header: 'LinkedIn headline', width: 30 },
    { header: business ? 'Why now' : 'Paper', width: 44 },
    { header: business ? 'Found on' : 'Journal', width: 20 },
    { header: 'Services', width: 30 },
    { header: 'Missing', width: 20 },
    { header: 'Status reason', width: 34 },
    { header: 'Analyst reasoning', width: 50 },
    { header: 'Email source', width: 34 },
    { header: 'Phone source', width: 34 },
    { header: 'Found', width: 12 },
    { header: 'Contacted', width: 12 },
  ];
  const rows = leads.map((l) => {
    const network = socialNetworkOf(l);
    const post = socialPostName(l.name);
    return [
      post?.title ?? l.name,
      l.institution ?? '',
      l.jobTitle ?? '',
      STATUS_TEXT[l.status] ?? l.status,
      l.fitScore,
      l.email ?? '',
      l.email ? (l.emailVerified ? 'Yes' : 'No') : '',
      (l.emails ?? []).map((e) => e.value).filter((v) => v !== l.email).join(', '),
      l.phone ?? '',
      (l.phones ?? []).map((p) => p.value).filter((v) => v !== l.phone).join(', '),
      l.country ? countryName(l.country) : '',
      l.website ?? '',
      l.linkedinUrl ?? '',
      l.linkedinHeadline ?? '',
      l.paperTitle,
      network ?? (l.leadType === 'business' ? 'Web search' : (l.journal ?? '')),
      l.relevantServices.map((s) => serviceLabel(s, services)).join(', '),
      l.missingFields.map((f) => MISSING_LABEL[f] ?? f).join(', '),
      l.statusReason ?? '',
      l.reasoning ?? '',
      l.emailSourceUrl ?? '',
      l.phoneSourceUrl ?? '',
      excelDate(l.createdAt),
      excelDate(l.contactedAt),
    ];
  });
  const stamp = new Date().toISOString().slice(0, 10);
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  downloadBlob(buildXlsx(sheetLabel, columns, rows), `${slug(fileLabel) || 'leads'}-${stamp}.xlsx`);
  toast.success(`${leads.length} lead${leads.length === 1 ? '' : 's'} exported to Excel`);
}

function ExportMenu({ visible, all, tabLabel, onExport }: { visible: number; all: number; tabLabel: string; onExport: (which: 'view' | 'all') => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={!all}
          title={all ? 'Download the leads as an Excel sheet' : 'No leads to export yet'}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand-600 px-3 text-[13px] font-medium text-white shadow-sm transition-colors hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <IconSheet size={14} /> Export to Excel <IconChevronDown size={13} className="opacity-80" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem disabled={!visible} onSelect={() => onExport('view')}>
          <IconSheet size={15} className="text-brand-600" />
          <span className="flex-1">{tabLabel} leads</span>
          <span className="text-xs tabular-nums text-muted-foreground">{visible}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onExport('all')}>
          <IconSheet size={15} className="text-brand-600" />
          <span className="flex-1">All leads</span>
          <span className="text-xs tabular-nums text-muted-foreground">{all}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface Props {
  /** Names the downloaded Excel file. */
  brandName?: string;
  leads: Lead[];
  stats: Stats | null;
  services?: Record<string, string>;
  runActive: boolean;
  linkedinEnabled: boolean;
  linkedinJob: LinkedInJob | null;
  onOpen: (id: string) => void;
  onReenrich: (id: string) => Promise<void>;
  onLinkedInBackfill: () => Promise<void>;
}

export function LeadsPanel({ brandName, leads, stats, services, runActive, linkedinEnabled, linkedinJob, onOpen, onReenrich, onLinkedInBackfill }: Props) {
  const [tab, setTab] = useState<TabKey>('QUALIFIED');
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  const counts = useMemo(() => {
    const c: Partial<Record<TabKey, number>> = {};
    for (const l of leads) {
      c[l.status] = (c[l.status] ?? 0) + 1;
      if (inTab(l, 'SOCIAL')) c.SOCIAL = (c.SOCIAL ?? 0) + 1;
    }
    return c;
  }, [leads]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return leads
      .filter((l) => inTab(l, tab))
      .filter((l) => !q || [l.name, l.institution, l.email, l.paperTitle, l.country, l.country ? countryName(l.country) : null, l.linkedinHeadline, l.website].some((v) => v?.toLowerCase().includes(q)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [leads, tab, query]);

  const current = TABS.find((t) => t.status === tab)!;
  // A web brand's leads are businesses: the table names its columns for them.
  const business = leads.length > 0 && leads.filter((l) => l.leadType === 'business').length >= leads.length / 2;

  return (
    <Card>
      <div className="px-5 pt-4">
        <SectionTitle
          title="Leads"
          hint="Every email and phone links to the page it was read from."
          right={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <LinkedInBackfill job={linkedinJob} enabled={linkedinEnabled} onStart={onLinkedInBackfill} />
              <ExportMenu
                visible={rows.length}
                all={leads.length}
                tabLabel={query ? `${current.label} (search)` : current.label}
                onExport={(which) => {
                  const brand = brandName ?? 'leads';
                  if (which === 'all') {
                    const all = [...leads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
                    exportLeads(all, services, business, `${brand} all leads`, 'All leads');
                  } else exportLeads(rows, services, business, `${brand} ${current.label} leads`, `${current.label} leads`);
                }}
              />
              <label className="relative">
                <span className="sr-only">Search leads</span>
                <IconSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={business ? 'Search company, contact, site' : 'Search name, institution, paper'}
                  className="h-8 w-60 rounded-lg border-0 pl-8 pr-3 text-[13px] text-ink ring-1 ring-inset ring-line placeholder:text-ink-muted focus:ring-2 focus:ring-brand-400"
                />
              </label>
            </div>
          }
        />
      </div>
      <div className="mt-3">
        <EnrichmentStats stats={stats} />
      </div>

      <div className="flex gap-1 overflow-x-auto border-b border-line px-3" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.status}
            type="button"
            role="tab"
            aria-selected={tab === t.status}
            onClick={() => setTab(t.status)}
            className={cx(
              '-mb-px inline-flex h-10 items-center gap-2 whitespace-nowrap border-b-2 px-2.5 text-[13px] font-medium transition-colors',
              tab === t.status ? 'border-brand-600 text-ink' : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            {t.label}
            <span className={cx('rounded-full px-1.5 text-[11px] tabular-nums', tab === t.status ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-ink-muted')}>
              {counts[t.status] ?? 0}
            </span>
          </button>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[1040px] table-fixed text-left">
          <colgroup>
            <col className="w-[15%]" />
            <col className="w-[17%]" />
            <col className="w-[12%]" />
            <col className="w-[9%]" />
            <col className="w-[17%]" />
            <col className="w-[13%]" />
            <col className="w-[5%]" />
            <col className="w-[12%]" />
          </colgroup>
          <thead>
            <tr className="border-b border-line text-[11px] font-medium text-ink-muted">
              <th className="py-2 pl-5 pr-3 font-medium">{business ? 'Lead' : 'Author'}</th>
              <th className="px-3 py-2 font-medium">Email</th>
              <th className="px-3 py-2 font-medium">Phone</th>
              <th className="px-3 py-2 font-medium">Country</th>
              <th className="px-3 py-2 font-medium">{business ? 'Why now' : 'Paper'}</th>
              <th className="px-3 py-2 font-medium">Services</th>
              <th className="px-3 py-2 font-medium">Fit</th>
              <th className="py-2 pl-3 pr-5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((lead) => (
              <tr key={lead.id} onClick={() => onOpen(lead.id)} className="cursor-pointer border-b border-line/70 align-top transition-colors last:border-0 hover:bg-canvas/60">
                <td className="py-3 pl-5 pr-3">
                  <div className="flex items-center gap-1.5">
                    <span className={cx('text-[13.5px] font-medium text-ink', socialPostName(lead.name) ? 'line-clamp-2' : 'truncate')} title={lead.name}>
                      {socialPostName(lead.name)?.title ?? lead.name}
                    </span>
                    <LinkedInLink lead={lead} />
                    {socialPostName(lead.name) ? null : socialNetworkOf(lead) ? (
                      <Flag tone="slate" title={`Asked for the service in a public ${socialNetworkOf(lead)} post or page`}>
                        via {socialNetworkOf(lead)}
                      </Flag>
                    ) : (
                      lead.discoverySource === 'linkedin' && (
                        <Flag tone="slate" title="Found by the LinkedIn agent">
                          via LinkedIn
                        </Flag>
                      )
                    )}
                    {lead.isDemo && <Flag tone="slate">demo</Flag>}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-ink-muted" title={lead.institution ?? undefined}>
                    {socialPostName(lead.name)
                      ? socialPostName(lead.name)!.where
                      : lead.leadType === 'business'
                        ? [lead.jobTitle, lead.name !== lead.institution ? lead.institution : null, lead.website?.replace(/^https?:\/\/(www\.)?/, '')]
                            .filter(Boolean)
                            .join(' · ') || 'Business'
                        : (lead.institution ?? 'Institution unknown')}
                  </div>
                </td>
                <td className="px-3 py-3">
                  <EmailCell lead={lead} />
                </td>
                <td className="px-3 py-3">
                  <PhoneCell lead={lead} />
                </td>
                <td className="px-3 py-3">
                  {lead.country ? (
                    <span className="block truncate text-[13px] text-ink" title={countryName(lead.country)}>
                      {countryName(lead.country)}
                    </span>
                  ) : (
                    <span className="text-xs text-ink-muted" title="The lead’s pages, phone and profile do not say where it is">
                      Not known
                    </span>
                  )}
                </td>
                <td className="px-3 py-3">
                  <div className="line-clamp-2 text-[13px] leading-snug text-ink" title={lead.paperTitle}>
                    {lead.paperTitle}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-ink-muted">
                    {socialNetworkOf(lead)
                      ? `Found ${shortDate(lead.createdAt)} on ${socialNetworkOf(lead)}`
                      : lead.leadType === 'business'
                        ? `Found ${shortDate(lead.createdAt)} by web search`
                        : `${lead.journal ?? 'Journal unknown'} · ${shortDate(lead.publishedAt)}`}
                  </div>
                </td>
                <td className="px-3 py-3">
                  {lead.relevantServices.length ? (
                    <ul className="space-y-1">
                      {lead.relevantServices.map((s) => (
                        <li key={s} className="flex items-center gap-1.5 text-[12px] leading-tight text-ink-soft">
                          <span className="h-1 w-1 shrink-0 rounded-full bg-brand-500" />
                          <span className="truncate" title={serviceLabel(s, services)}>
                            {serviceLabel(s, services)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-[13px] text-ink-muted">—</span>
                  )}
                </td>
                <td className="px-3 py-3">
                  <FitScore score={lead.fitScore} compact />
                </td>
                <td className="py-3 pl-3 pr-5">
                  <LeadStatusBadge status={lead.status} />
                  {lead.status === 'NEEDS_CONTACT' && (
                    <div className="mt-1.5 space-y-1.5">
                      <div className="flex flex-wrap gap-1">
                        {lead.missingFields.map((f) => (
                          <Flag key={f} tone="slate" title="Missing">
                            {MISSING_LABEL[f] ?? f}
                          </Flag>
                        ))}
                      </div>
                      {postToAnswer(lead) && (
                        <a
                          href={postToAnswer(lead)!.url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="mr-1.5 inline-flex h-8 items-center whitespace-nowrap rounded-md bg-brand-600 px-3 text-[13px] font-medium text-white hover:bg-brand-700"
                          title={`Asked in a public ${postToAnswer(lead)!.network} post: answer them there`}
                        >
                          Reply on {postToAnswer(lead)!.network}
                        </a>
                      )}
                      <Button
                        size="sm"
                        className="whitespace-nowrap"
                        disabled={runActive || pending === lead.id}
                        title={runActive ? 'Available when the current run finishes' : 'Search the sources again for the missing fields'}
                        onClick={async (e) => {
                          e.stopPropagation();
                          setPending(lead.id);
                          await onReenrich(lead.id);
                          setPending(null);
                        }}
                      >
                        <IconRefresh size={13} className={pending === lead.id ? 'animate-spin' : undefined} /> Re-enrich
                      </Button>
                    </div>
                  )}
                  {(lead.status === 'REJECTED' || lead.status === 'CONTACTED') && lead.statusReason && (
                    <p className="mt-1 text-[11.5px] leading-snug text-ink-muted">{lead.statusReason}</p>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="mx-auto max-w-md px-5 py-12 text-center text-sm leading-relaxed text-ink-muted">{query ? 'No leads match this search.' : current.empty}</p>}
      </div>
    </Card>
  );
}
