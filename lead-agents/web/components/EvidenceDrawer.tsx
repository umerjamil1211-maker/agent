'use client';

import { useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api, post } from '@/lib/api';
import { clockTime, DISCOVERY_LABEL, hostPath, MISSING_LABEL, postToAnswer, relative, serviceLabel, shortDate, SOURCE_LABEL } from '@/lib/format';
import type { ContactEntry, Lead, LeadDetail } from '@/lib/types';
import { countryName } from './CountryPicker';
import { IconCheck, IconExternal, IconLinkedIn, IconMail, IconPhone, IconRefresh, IconShield, IconX } from './icons';
import { Button, cx, FitScore, Flag, LeadStatusBadge } from './shared';
import { Switch } from './ui/switch';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line px-6 py-5">
      <h3 className="text-xs font-semibold text-ink-soft">{title}</h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function LinkedInSection({ lead, onError }: { lead: Lead; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const lookup = async () => {
    setBusy(true);
    try {
      const res = await post<{ found: boolean }>(`/api/leads/${lead.id}/linkedin`);
      if (!res.found && !lead.linkedinUrl) onError(`No LinkedIn profile could be matched to ${lead.name} with confidence`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const action = (
    <Button size="sm" disabled={busy || lead.isDemo} onClick={lookup} title={lead.isDemo ? 'Not available for demo leads' : undefined}>
      <IconRefresh size={13} className={busy ? 'animate-spin' : undefined} /> {lead.linkedinCheckedAt ? 'Search again' : 'Find on LinkedIn'}
    </Button>
  );

  return (
    <Section title="LinkedIn">
      {lead.linkedinUrl ? (
        <div className="flex gap-3">
          <IconLinkedIn size={16} className="mt-0.5 shrink-0 text-[#0a66c2]" />
          <div className="min-w-0 flex-1 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              <Ext href={lead.linkedinUrl}>{lead.linkedinUrl.replace(/^https:\/\/www\./, '')}</Ext>
              <Flag tone={lead.linkedinConfidence === 'high' ? 'brand' : 'amber'} title="How strongly the search result ties this profile to the author">
                {lead.linkedinConfidence === 'high' ? 'strong match' : 'likely match'}
              </Flag>
            </div>
            {lead.linkedinHeadline && <p className="mt-1.5 leading-snug text-ink">{lead.linkedinHeadline}</p>}
            {lead.linkedinLocation && <p className="mt-0.5 text-ink-muted">{lead.linkedinLocation}</p>}
            {lead.linkedinReasons.length > 0 && <p className="mt-1.5 text-[12px] text-ink-muted">Matched on: {lead.linkedinReasons.join(' · ')}</p>}
          </div>
        </div>
      ) : (
        <p className="text-[13px] text-ink-muted">
          {lead.linkedinCheckedAt ? `No profile matched with confidence (checked ${shortDate(lead.linkedinCheckedAt)}).` : 'Not looked up yet.'}
        </p>
      )}
      <div className="mt-3 flex items-center justify-between gap-3">
        <p className="text-[12px] leading-relaxed text-ink-muted">Read from public search results; LinkedIn itself is never opened by the agents. Check the profile before relying on it.</p>
        <div className="shrink-0">{action}</div>
      </div>
    </Section>
  );
}

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 break-all text-brand-700 underline decoration-brand-200 underline-offset-2 hover:decoration-brand-500">
      {children}
      <IconExternal size={11} className="shrink-0" />
    </a>
  );
}

/** The author's other phones / emails, each with the page it was read from. */
function MoreContacts({ entries, mono = false }: { entries: ContactEntry[]; mono?: boolean }) {
  if (!entries.length) return null;
  return (
    <ul className="mt-2 space-y-1.5 border-l-2 border-line pl-3">
      {entries.map((c) => (
        <li key={c.value}>
          <span className={cx('font-medium text-ink', mono && 'font-mono')}>{c.value}</span>
          {c.isGeneric && <span className="ml-1.5 text-ink-muted">(generic)</span>}
          {c.sourceUrl && (
            <div className="text-ink-muted">
              {c.sourceType ? SOURCE_LABEL[c.sourceType] : 'Source'}: <Ext href={c.sourceUrl}>{hostPath(c.sourceUrl)}</Ext>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Consent for WhatsApp, what will happen, and a manual send for authors who agreed after the email. */
function WhatsAppPanel({
  lead,
  history,
  whatsappReady,
  onError,
}: {
  lead: Lead;
  history: NonNullable<LeadDetail['whatsappMessages']>;
  whatsappReady: boolean;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState<null | 'consent' | 'send'>(null);
  const eligibility = lead.whatsapp;
  const canSend = whatsappReady && eligibility?.ok && (lead.status === 'QUALIFIED' || lead.status === 'CONTACTED');

  const act = async (kind: 'consent' | 'send', fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2.5 rounded-lg bg-canvas px-3 py-3 text-[12.5px] leading-relaxed text-ink-soft">
      <div className="flex items-start gap-3">
        <IconShield size={15} className="mt-0.5 shrink-0 text-ink-muted" />
        <div className="min-w-0 flex-1">
          <label className="flex items-center justify-between gap-3">
            <span className="font-medium text-ink">Agreed to WhatsApp</span>
            <Switch
              checked={lead.phoneOptIn}
              disabled={busy !== null || lead.isDemo || !lead.phone}
              aria-label="Author agreed to be contacted on WhatsApp"
              onCheckedChange={(agreed) => act('consent', async () => void (await post(`/api/leads/${lead.id}/whatsapp-consent`, { agreed })))}
            />
          </label>
          <p className="mt-1 text-ink-muted">
            {!lead.phone
              ? 'No phone number, so email only.'
              : lead.repliedAt
                ? `The author replied by email (${shortDate(lead.repliedAt)}), so WhatsApp is allowed.`
                : 'Switch on only when the author has said yes to WhatsApp, for example in an email reply. A listed number is not consent.'}
          </p>
        </div>
      </div>

      {lead.phone && !lead.isDemo && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
          <span className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4 shrink-0 text-[#25d366]" />
            {lead.whatsappSentAt
              ? `WhatsApp sent ${shortDate(lead.whatsappSentAt)}`
              : eligibility?.ok
                ? whatsappReady
                  ? 'Ready for WhatsApp'
                  : 'Allowed, but WhatsApp is switched off in Settings'
                : `WhatsApp: ${eligibility?.reason ?? 'not allowed'}`}
          </span>
          {canSend && (
            <Button
              size="sm"
              disabled={busy !== null}
              onClick={() =>
                act('send', async () => {
                  const r = await post<{ to: string }>(`/api/leads/${lead.id}/whatsapp`);
                  toast.success(`WhatsApp sent to ${lead.name} (+${r.to})`);
                })
              }
            >
              {busy === 'send' ? 'Sending…' : 'Send WhatsApp now'}
            </Button>
          )}
        </div>
      )}

      {history.length > 0 && (
        <ul className="space-y-1 border-t border-line pt-2.5">
          {history.map((m) => (
            <li key={m.id} className="flex items-start justify-between gap-3">
              <span className={cx('min-w-0', m.status === 'FAILED' && 'text-red-700')}>
                {m.status === 'SENT' ? `Sent to +${m.to}` : `Failed: ${m.error ?? 'unknown error'}`}
              </span>
              <span className="shrink-0 text-ink-muted">{relative(m.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Props {
  leadId: string | null;
  live?: Lead;
  services?: Record<string, string>;
  runActive: boolean;
  whatsappReady: boolean;
  onClose: () => void;
  onReenrich: (id: string) => Promise<void>;
  onError: (message: string) => void;
}

export function EvidenceDrawer({ leadId, live, services, runActive, whatsappReady, onClose, onReenrich, onError }: Props) {
  const [detail, setDetail] = useState<LeadDetail | null>(null);

  useEffect(() => {
    if (!leadId) return;
    let cancelled = false;
    setDetail(null);
    api<LeadDetail>(`/api/leads/${leadId}`)
      .then((d) => !cancelled && setDetail(d))
      .catch((e) => onError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [leadId, live?.updatedAt, onError]);

  useEffect(() => {
    if (!leadId) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [leadId, onClose]);

  if (!leadId) return null;
  const lead: Lead | LeadDetail | undefined = live ? { ...detail, ...live } : detail ?? undefined;

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-ink/20" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label="Lead evidence" className="relative flex h-full w-full max-w-[560px] animate-slidein flex-col bg-card shadow-pop">
        <header className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
          {lead ? (
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold tracking-tight text-ink">{lead.name}</h2>
                <LeadStatusBadge status={lead.status} />
                {lead.isDemo && <Flag tone="slate">demo data</Flag>}
              </div>
              <p className="mt-1 text-[13px] text-ink-muted">
                {lead.institution ?? 'Institution unknown'}
                {lead.country ? ` · ${countryName(lead.country)}` : ''}
                {lead.institutionDomain ? ` · ${lead.institutionDomain}` : ''}
              </p>
              {lead.statusReason && <p className="mt-2 text-[13px] text-ink-soft">{lead.statusReason}</p>}
            </div>
          ) : (
            <div className="h-12 w-64 animate-pulse rounded bg-canvas" />
          )}
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close drawer">
            <IconX size={16} />
          </Button>
        </header>

        {lead && (
          <div className="flex-1 overflow-y-auto">
            {lead.status === 'NEEDS_CONTACT' && postToAnswer(lead) && (
              <div className="mx-6 mb-3 flex items-center justify-between gap-3 rounded-lg bg-brand-50 px-4 py-3 ring-1 ring-inset ring-brand-200 dark:bg-brand-500/10 dark:ring-brand-500/30">
                <div className="text-[13px] text-ink-soft">
                  Asked in a public {postToAnswer(lead)!.network} post with no email or phone. Answer them on the post.
                </div>
                <a
                  href={postToAnswer(lead)!.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-brand-600 px-3 text-[13px] font-medium text-white hover:bg-brand-700"
                >
                  Reply on the post <IconExternal size={12} />
                </a>
              </div>
            )}
            {lead.status === 'NEEDS_CONTACT' && (
              <div className="mx-6 mb-5 flex items-center justify-between gap-3 rounded-lg bg-amber-50 px-4 py-3 ring-1 ring-inset ring-amber-200">
                <div className="text-[13px] text-amber-900">
                  Missing: {lead.missingFields.map((f) => MISSING_LABEL[f] ?? f).join(', ')}
                </div>
                <Button size="sm" disabled={runActive} onClick={() => onReenrich(lead.id)} title={runActive ? 'Available when the current run finishes' : undefined}>
                  <IconRefresh size={13} /> Re-enrich
                </Button>
              </div>
            )}

            <Section title="Contact">
              <div className="space-y-3">
                <div className="flex gap-3">
                  <IconMail size={16} className="mt-0.5 shrink-0 text-ink-muted" />
                  <div className="min-w-0 text-[13px]">
                    {lead.email ? (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink">{lead.email}</span>
                          {lead.emailVerified ? (
                            <Flag tone="brand">
                              <IconCheck size={11} className="mr-0.5" /> MX valid
                            </Flag>
                          ) : (
                            <Flag tone="red">no MX record</Flag>
                          )}
                          {lead.emailObfuscated && <Flag tone="slate">decoded from obfuscated text</Flag>}
                          {lead.domainMismatch && <Flag>domain differs from institution</Flag>}
                        </div>
                        {lead.emailSourceUrl && (
                          <div className="mt-1 text-ink-muted">
                            {lead.emailSourceType ? SOURCE_LABEL[lead.emailSourceType] : 'Source'}: <Ext href={lead.emailSourceUrl}>{hostPath(lead.emailSourceUrl)}</Ext>
                          </div>
                        )}
                        <MoreContacts entries={(lead.emails ?? []).filter((e) => e.value !== lead.email)} />
                      </>
                    ) : (
                      <span className="text-ink-muted">No email published on any page searched</span>
                    )}
                  </div>
                </div>
                <div className="flex gap-3">
                  <IconPhone size={16} className="mt-0.5 shrink-0 text-ink-muted" />
                  <div className="min-w-0 text-[13px]">
                    {lead.phone ? (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-medium text-ink">{lead.phone}</span>
                          {lead.phoneRaw && lead.phoneRaw !== lead.phone && <span className="text-ink-muted">printed as “{lead.phoneRaw}”</span>}
                        </div>
                        {lead.phoneSourceUrl && (
                          <div className="mt-1 text-ink-muted">
                            {lead.phoneSourceType ? SOURCE_LABEL[lead.phoneSourceType] : 'Source'}: <Ext href={lead.phoneSourceUrl}>{hostPath(lead.phoneSourceUrl)}</Ext>
                          </div>
                        )}
                        <MoreContacts entries={(lead.phones ?? []).filter((ph) => ph.value !== lead.phone)} mono />
                      </>
                    ) : (
                      <span className="text-ink-muted">No phone published on any page searched</span>
                    )}
                  </div>
                </div>
                <WhatsAppPanel lead={lead} history={detail?.whatsappMessages ?? []} whatsappReady={whatsappReady} onError={onError} />
              </div>
            </Section>

            <LinkedInSection lead={lead} onError={onError} />

            {lead.leadType === 'business' ? (
              <Section title="Why now">
                <p className="text-[14px] font-medium leading-snug text-ink">{lead.paperTitle}</p>
                <dl className="mt-2 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1 text-[13px]">
                  <dt className="text-ink-muted">Organisation</dt>
                  <dd className="text-ink-soft">{lead.institution ?? lead.name}</dd>
                  {lead.jobTitle && (
                    <>
                      <dt className="text-ink-muted">Role</dt>
                      <dd className="text-ink-soft">{lead.jobTitle}</dd>
                    </>
                  )}
                  <dt className="text-ink-muted">Website</dt>
                  <dd>{lead.website ? <Ext href={lead.website}>{lead.website.replace(/^https?:[/][/](www[.])?/, '')}</Ext> : '—'}</dd>
                  <dt className="text-ink-muted">Found on</dt>
                  <dd>
                    {lead.sources[0] ? <Ext href={lead.sources[0].url}>{lead.sources[0].title ?? lead.sources[0].url}</Ext> : 'Web search'}
                  </dd>
                </dl>
              </Section>
            ) : (
            <Section title="Paper">
              <p className="text-[14px] font-medium leading-snug text-ink">{lead.paperTitle}</p>
              <dl className="mt-2 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1 text-[13px]">
                <dt className="text-ink-muted">Journal</dt>
                <dd className="text-ink-soft">{lead.journal ?? '—'}</dd>
                <dt className="text-ink-muted">Published</dt>
                <dd className="text-ink-soft">{shortDate(lead.publishedAt)}</dd>
                <dt className="text-ink-muted">DOI</dt>
                <dd>{lead.doi ? <Ext href={`https://doi.org/${lead.doi}`}>{lead.doi}</Ext> : '—'}</dd>
                <dt className="text-ink-muted">ORCID</dt>
                <dd>{lead.orcid ? <Ext href={`https://orcid.org/${lead.orcid}`}>{lead.orcid}</Ext> : '—'}</dd>
                <dt className="text-ink-muted">Found via</dt>
                <dd className="text-ink-soft">
                  {DISCOVERY_LABEL[lead.discoverySource] ?? lead.discoverySource}
                  {lead.isBookAuthor ? ' · book author' : ''}
                </dd>
              </dl>
            </Section>
            )}

            <Section title="Analyst assessment">
              <div className="flex items-center gap-4">
                <FitScore score={lead.fitScore} />
                <div className="flex flex-wrap gap-1">
                  {lead.relevantServices.map((s) => (
                    <span key={s} className="rounded-md bg-brand-50 px-1.5 py-0.5 text-[11.5px] font-medium text-brand-700">
                      {serviceLabel(s, services)}
                    </span>
                  ))}
                </div>
              </div>
              {lead.reasoning && <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">{lead.reasoning}</p>}
              <ol className="mt-4 space-y-2">
                {(lead.evidence ?? []).map((e, i) => (
                  <li key={i} className="rounded-lg px-3 py-2 ring-1 ring-inset ring-line">
                    <p className="text-[13px] leading-snug text-ink">{e.claim}</p>
                    <div className="mt-1 text-[12px]">
                      <Ext href={e.sourceUrl}>{hostPath(e.sourceUrl)}</Ext>
                    </div>
                  </li>
                ))}
                {!lead.evidence?.length && <li className="text-[13px] text-ink-muted">No cited evidence.</li>}
              </ol>
            </Section>

            <Section title={`Pages and records read (${lead.sources?.length ?? 0})`}>
              <ul className="space-y-1.5 text-[12.5px]">
                {(lead.sources ?? []).map((s) => (
                  <li key={s.url} className="flex items-start gap-2">
                    <span className="mt-px w-[92px] shrink-0 text-ink-muted">{s.type === 'LINKEDIN' ? 'LinkedIn' : s.type === 'INSTAGRAM' ? 'Instagram' : s.type === 'FACEBOOK' ? 'Facebook' : s.type === 'X' ? 'X (Twitter)' : s.type === 'TIKTOK' ? 'TikTok' : s.type === 'REDDIT' ? 'Reddit' : SOURCE_LABEL[s.type as keyof typeof SOURCE_LABEL] ?? s.type}</span>
                    <Ext href={s.url}>{hostPath(s.url)}</Ext>
                  </li>
                ))}
              </ul>
            </Section>

            {detail?.events && detail.events.length > 0 && (
              <Section title="History">
                <ol className="space-y-1.5">
                  {detail.events.slice(0, 20).map((e) => (
                    <li key={e.id} className="flex gap-3 text-[12.5px]">
                      <span className="w-14 shrink-0 font-mono text-[11px] text-ink-muted">{clockTime(e.createdAt)}</span>
                      <span className={cx('text-ink-soft', e.level === 'error' && 'text-red-700')}>{e.message}</span>
                    </li>
                  ))}
                </ol>
              </Section>
            )}

            {lead.email && lead.status !== 'REJECTED' && (
              <section className="border-t border-line px-6 py-5">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={async () => {
                    try {
                      await post(`/api/leads/${lead.id}/suppress`, { reason: 'Do not contact (reviewer)', scope: 'email' });
                    } catch (e) {
                      onError(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  Add to suppression list
                </Button>
              </section>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
