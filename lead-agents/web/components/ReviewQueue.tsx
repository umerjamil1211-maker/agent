'use client';

import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { toast } from 'sonner';
import { patch, post } from '@/lib/api';
import { relative, serviceLabel } from '@/lib/format';
import type { Draft, Lead, WhatsAppEligibility, WhatsAppOutcome } from '@/lib/types';
import { IconAlert, IconPencil, IconSend, IconX } from './icons';
import { Button, Card, cx, Flag, SectionTitle } from './shared';
import { Switch } from './ui/switch';

function wordsAboveFooter(body: string): number {
  const index = body.lastIndexOf('\n—\n');
  const main = index >= 0 ? body.slice(0, index) : body;
  return main.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

function Typing({ draft, text }: { draft: Draft; text: string }) {
  return (
    <article className="min-w-0 rounded-xl bg-card p-4 ring-1 ring-brand-200">
      <div className="flex items-center justify-between gap-3">
        <div className="text-[13px]">
          <span className="font-medium text-ink">{draft.lead?.name ?? 'Author'}</span>
          <span className="text-ink-muted"> · {draft.lead?.institution}</span>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-700">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-60" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-brand-500" />
          </span>
          Outreach agent is writing
        </span>
      </div>
      <pre className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-ink-soft">
        {text}
        <span className="ml-px inline-block h-[1.05em] w-[2px] translate-y-[2px] animate-caret bg-brand-600" />
      </pre>
    </article>
  );
}

/** What WhatsApp will do for this draft, and the reviewer's switch for it. */
function WhatsAppLine({
  eligibility,
  isDemo,
  checked,
  onChecked,
  onOpenLead,
}: {
  eligibility: WhatsAppEligibility | undefined;
  isDemo: boolean;
  checked: boolean;
  onChecked: (v: boolean) => void;
  onOpenLead: () => void;
}) {
  if (isDemo || !eligibility) return null;
  if (eligibility.ok) {
    return (
      <label className="mt-3 flex cursor-pointer items-center justify-between gap-3 rounded-lg bg-[#25d366]/[0.07] px-3 py-2 ring-1 ring-inset ring-[#25d366]/25">
        <span className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-soft">
          <MessageCircle className="h-4 w-4 shrink-0 text-[#25d366]" />
          <span className="truncate">
            Also send on WhatsApp to <span className="font-mono text-ink">+{eligibility.to}</span>
          </span>
        </span>
        <Switch checked={checked} onCheckedChange={onChecked} aria-label="Also send on WhatsApp" />
      </label>
    );
  }
  const noConsent = Boolean(eligibility.to) && /not agreed/.test(eligibility.reason ?? '');
  return (
    <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-canvas px-3 py-2 text-[12.5px] text-ink-muted">
      <span className="flex min-w-0 items-center gap-2">
        <MessageCircle className="h-4 w-4 shrink-0" />
        <span className="truncate" title={eligibility.reason ?? undefined}>
          WhatsApp: email only · {noConsent ? 'no consent from the author yet' : eligibility.reason}
        </span>
      </span>
      {noConsent && (
        <button type="button" className="shrink-0 font-medium text-brand-700 hover:underline" onClick={onOpenLead}>
          Record consent
        </button>
      )}
    </div>
  );
}

function reportOutcome(name: string, outcome: WhatsAppOutcome | undefined) {
  if (!outcome) return;
  if (outcome.status === 'sent') toast.success(`WhatsApp sent to ${name} (+${outcome.to})`);
  else if (outcome.status === 'failed') toast.error(`Email sent, but WhatsApp failed: ${outcome.reason}`);
}

function PendingDraft({
  draft,
  lead,
  services,
  whatsappReady,
  onOpenLead,
  onError,
}: {
  draft: Draft;
  lead?: Lead;
  services?: Record<string, string>;
  whatsappReady: boolean;
  onOpenLead: (id: string) => void;
  onError: (m: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [sendWhatsApp, setSendWhatsApp] = useState(true);
  const eligibility = lead?.whatsapp ?? draft.lead?.whatsapp;
  const willWhatsApp = whatsappReady && Boolean(eligibility?.ok) && sendWhatsApp;
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState<null | 'save' | 'approve' | 'reject'>(null);

  const run = async (kind: 'save' | 'approve' | 'reject', fn: () => Promise<unknown>) => {
    setBusy(kind);
    try {
      await fn();
      if (kind === 'save') setEditing(false);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const words = wordsAboveFooter(editing ? body : draft.body);
  const blocked = draft.flags.length > 0;

  return (
    <article className={cx('min-w-0 rounded-xl bg-card p-4 ring-1', blocked ? 'ring-amber-200' : 'ring-line')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{draft.lead?.name ?? 'Author'}</span>
            {draft.lead?.isDemo && <Flag tone="slate">demo · will not send</Flag>}
          </div>
          <div className="mt-0.5 truncate text-ink-muted">
            To {draft.lead?.email ?? 'unknown'} · {relative(draft.updatedAt)}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {draft.services.map((s) => (
            <span key={s} className="rounded-md bg-brand-50 px-1.5 py-0.5 text-[11px] font-medium text-brand-700">
              {serviceLabel(s, services)}
            </span>
          ))}
        </div>
      </div>

      {editing ? (
        <div className="mt-3 space-y-2">
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            aria-label="Subject"
            className="h-9 w-full rounded-lg border-0 px-3 text-[13px] font-medium text-ink ring-1 ring-inset ring-line focus:ring-2 focus:ring-brand-400"
          />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={14}
            aria-label="Body"
            className="w-full rounded-lg border-0 px-3 py-2 text-[13px] leading-relaxed text-ink ring-1 ring-inset ring-line focus:ring-2 focus:ring-brand-400"
          />
        </div>
      ) : (
        <div className="mt-3 rounded-lg bg-canvas px-4 py-3">
          <div className="text-[13px] font-medium text-ink">{draft.subject || '(no subject)'}</div>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-ink-soft">{draft.body}</pre>
        </div>
      )}

      {blocked && (
        <ul className="mt-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900">
          {draft.flags.map((f) => (
            <li key={f} className="flex gap-2">
              <IconAlert size={14} className="mt-0.5 shrink-0" />
              {f}
            </li>
          ))}
        </ul>
      )}

      {whatsappReady && !editing && (
        <WhatsAppLine
          eligibility={eligibility}
          isDemo={Boolean(draft.lead?.isDemo)}
          checked={sendWhatsApp}
          onChecked={setSendWhatsApp}
          onOpenLead={() => onOpenLead(draft.leadId)}
        />
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className={cx('text-xs tabular-nums', words > 120 ? 'font-medium text-red-700' : 'text-ink-muted')}>{words} / 120 words</span>
        <div className="flex flex-wrap gap-2">
          {editing ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => (setEditing(false), setSubject(draft.subject), setBody(draft.body))}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => run('save', () => patch(`/api/drafts/${draft.id}`, { subject, body }))}>
                Save changes
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => run('reject', () => post(`/api/drafts/${draft.id}/reject`, {}))}>
                <IconX size={13} /> Reject
              </Button>
              <Button size="sm" disabled={busy !== null} onClick={() => (setSubject(draft.subject), setBody(draft.body), setEditing(true))}>
                <IconPencil size={13} /> Edit
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy !== null || blocked}
                title={blocked ? 'Fix the flagged rules first' : willWhatsApp ? 'Send this email now, then the WhatsApp message' : 'Send this email now'}
                onClick={() =>
                  run('approve', async () => {
                    const result = await post<{ whatsapp?: WhatsAppOutcome }>(`/api/drafts/${draft.id}/approve`, { whatsapp: willWhatsApp });
                    reportOutcome(draft.lead?.name ?? 'the author', result?.whatsapp);
                  })
                }
              >
                <IconSend size={13} /> {busy === 'approve' ? 'Sending…' : willWhatsApp ? 'Approve & send both' : 'Approve & send'}
              </Button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

interface Props {
  drafts: Draft[];
  leads: Record<string, Lead>;
  streaming: Record<string, string>;
  services?: Record<string, string>;
  mailer: boolean;
  whatsappReady: boolean;
  onOpenLead: (id: string) => void;
  onError: (message: string) => void;
}

export function ReviewQueue({ drafts, leads, streaming, services, mailer, whatsappReady, onOpenLead, onError }: Props) {
  const [showHistory, setShowHistory] = useState(false);
  const generating = drafts.filter((d) => d.status === 'GENERATING');
  const pending = drafts.filter((d) => d.status === 'PENDING_REVIEW').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const history = drafts.filter((d) => d.status === 'SENT' || d.status === 'REJECTED' || d.status === 'FAILED').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return (
    <Card className="p-5">
      <SectionTitle
        title="Review queue"
        hint={
          <>
            Nothing is sent automatically. Each draft waits here for a person to approve it.
            {!mailer && ' No SMTP account is set up yet (SMTP accounts page), so only demo drafts can be approved.'}
            {whatsappReady && ' WhatsApp is on: authors who agreed to it also get the WhatsApp template.'}
          </>
        }
        right={
          <span className="rounded-full bg-canvas px-2.5 py-1 text-xs font-medium tabular-nums text-ink-soft ring-1 ring-inset ring-line">
            {pending.length} pending
          </span>
        }
      />
      <div className="mt-4 grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-2">
        {generating.map((d) => (
          <Typing key={d.id} draft={d} text={streaming[d.id] ?? ''} />
        ))}
        {pending.map((d) => (
          <PendingDraft
            key={`${d.id}-${d.updatedAt}`}
            draft={d}
            lead={leads[d.leadId]}
            services={services}
            whatsappReady={whatsappReady}
            onOpenLead={onOpenLead}
            onError={onError}
          />
        ))}
      </div>
      {!generating.length && !pending.length && (
        <p className="py-8 text-center text-sm text-ink-muted">No drafts waiting. The outreach agent writes one for every qualified lead.</p>
      )}

      {history.length > 0 && (
        <div className="mt-4 border-t border-line pt-3">
          <button type="button" className="text-[13px] font-medium text-ink-soft hover:text-ink" onClick={() => setShowHistory((s) => !s)}>
            {showHistory ? 'Hide' : 'Show'} reviewed drafts ({history.length})
          </button>
          {showHistory && (
            <ul className="mt-2 divide-y divide-line">
              {history.slice(0, 30).map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                  <span className="min-w-0 truncate text-ink">
                    {d.lead?.name ?? 'Author'} <span className="text-ink-muted">· {d.subject}</span>
                  </span>
                  <Flag tone={d.status === 'SENT' ? 'brand' : d.status === 'FAILED' ? 'red' : 'slate'}>
                    {d.status === 'SENT' ? (d.lead?.isDemo ? 'approved (demo)' : 'sent') : d.status.toLowerCase()}
                  </Flag>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
