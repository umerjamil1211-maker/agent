'use client';

import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, BrainCircuit, Check, CircleAlert, CircleSlash, Inbox } from 'lucide-react';
import { AGENT_LABEL, AGENT_TONE } from '@/lib/format';
import type { AgentEvent, RunInfo } from '@/lib/types';
import { cn } from '@/lib/utils';
import { NumberTicker, Shimmer } from './ui/motion';

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function duration(from: string, to: number): string {
  const s = Math.max(0, Math.floor((to - new Date(from).getTime()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** "Brand: web lead hunt started · …" -> "Web lead hunt started · …" */
function missionText(message: string, brandName?: string): string {
  let text = message;
  if (brandName && text.startsWith(`${brandName}: `)) text = text.slice(brandName.length + 2);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const STATUS: Record<string, { label: string; dot: string; pulse?: boolean }> = {
  running: { label: 'Running', dot: 'bg-brand-400', pulse: true },
  paused: { label: 'Paused', dot: 'bg-amber-500' },
  stopping: { label: 'Stopping', dot: 'bg-amber-500', pulse: true },
  COMPLETED: { label: 'Work done', dot: 'bg-brand-500' },
  STOPPED: { label: 'Stopped', dot: 'bg-slate-400' },
  FAILED: { label: 'Failed', dot: 'bg-red-500' },
  idle: { label: 'Standing by', dot: 'bg-slate-300' },
};

/** The main agent: what the run is for, what is happening now, how far it is, and the report at the end. */
export function Orchestrator({
  run,
  lastRun,
  events,
  brandName,
  pendingReview,
  onOpenReview,
  onOpenLeads,
}: {
  run: RunInfo | null;
  lastRun: RunInfo | null;
  events: AgentEvent[];
  brandName?: string;
  pendingReview: number;
  onOpenReview: () => void;
  onOpenLeads: () => void;
}) {
  const reduce = useReducedMotion();
  const shown = run ?? lastRun;
  const active = Boolean(run);
  const now = useNow(active);

  const runEvents = useMemo(() => (shown ? events.filter((e) => e.runId === shown.id) : []), [events, shown]);
  const mission = runEvents.find((e) => e.type === 'run_started');
  const shortfall = runEvents.find((e) => e.type === 'target_short' || e.type === 'target_reached');
  const thought = active ? runEvents[0] ?? events[0] : undefined;

  const statusKey = run ? (run.stopping ? 'stopping' : run.paused || run.status === 'PAUSED' ? 'paused' : 'running') : lastRun?.status ?? 'idle';
  const status = STATUS[statusKey] ?? STATUS.idle!;
  const running = statusKey === 'running';

  const target = shown?.stats?.target ?? (typeof shown?.params?.maxLeads === 'number' ? (shown.params.maxLeads as number) : 0);
  // Qualified and need-contact leads count toward the target; rejected ones do not.
  const qualified = (shown?.stats?.qualified ?? 0) + (shown?.stats?.needsContact ?? 0);
  const progress = target ? Math.min(1, qualified / target) : 0;
  const elapsed = shown ? duration(shown.startedAt, shown.endedAt ? new Date(shown.endedAt).getTime() : now) : null;

  return (
    <section aria-labelledby="orchestrator" className="rounded-xl bg-card p-4 shadow-card ring-1 ring-line sm:p-5">
      <div className="flex items-start gap-3.5">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-foreground text-background">
          <BrainCircuit className={cn('h-5 w-5', running && 'think motion-reduce:animate-none')} />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 id="orchestrator" className="text-[15px] font-semibold tracking-[-0.01em] text-ink">
              Orchestrator
            </h2>
            <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
              <span className="relative flex h-2 w-2">
                {status.pulse && <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', status.dot)} />}
                <span className={cn('relative inline-flex h-2 w-2 rounded-full', status.dot)} />
              </span>
              {status.label}
            </span>
            {elapsed && <span className="font-mono text-[11.5px] tabular-nums text-ink-muted">{elapsed}</span>}
            {target > 0 && shown && (
              <span className="ml-auto text-[12px] tabular-nums text-ink-muted">
                <NumberTicker value={qualified} className="font-semibold text-ink" /> of {target} leads
              </span>
            )}
          </div>

          <p className="mt-0.5 line-clamp-2 text-[13px] leading-relaxed text-ink-muted">
            {mission
              ? missionText(mission.message, shown?.brandName ?? brandName)
              : 'Main agent: plans each run, hands every lead to the right agent and reports back here when the work is done.'}
          </p>

          {/* Now */}
          <div className="mt-3 min-h-[20px]" aria-live="polite">
            {active ? (
              statusKey === 'paused' ? (
                <p className="text-[13px] text-amber-800">Paused. The agents finish their current step and wait for you.</p>
              ) : (
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.p
                    key={thought?.id ?? 'planning'}
                    initial={reduce ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduce ? undefined : { opacity: 0, y: -6 }}
                    transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                    className="flex min-w-0 items-center gap-2 text-[13px]"
                  >
                    <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', thought ? AGENT_TONE[thought.agent].dot : 'bg-brand-400')} />
                    <span className={cn('shrink-0 font-medium', thought ? AGENT_TONE[thought.agent].text : 'text-ink')}>{thought ? AGENT_LABEL[thought.agent] : 'Orchestrator'}</span>
                    <span className="min-w-0 truncate" title={thought?.message}>
                      <Shimmer>{thought?.message ?? 'Planning the run'}</Shimmer>
                    </span>
                  </motion.p>
                </AnimatePresence>
              )
            ) : lastRun ? (
              <Report run={lastRun} note={shortfall?.message} pendingReview={pendingReview} onOpenReview={onOpenReview} onOpenLeads={onOpenLeads} />
            ) : (
              <p className="text-[13px] text-ink-muted">No run yet for this brand. Start one from the top bar.</p>
            )}
          </div>

          {/* Progress toward the target */}
          {shown && target > 0 && (
            <div className="mt-3 h-1 overflow-hidden rounded-full bg-canvas ring-1 ring-inset ring-line" role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={qualified} aria-label="Leads toward the target">
              <div
                className={cn('relative h-full rounded-full transition-[width] duration-700 ease-out', lastRun?.status === 'FAILED' && !active ? 'bg-red-400' : 'bg-brand-400')}
                style={{ width: `${Math.max(progress * 100, active ? 3 : 0)}%` }}
              >
                {running && <span aria-hidden className="bar-sheen absolute inset-0 motion-reduce:hidden" />}
              </div>
            </div>
          )}

          {shown && <RunTally stats={shown.stats} rejectedEvents={runEvents.filter((e) => REJECT_EVENTS.has(e.type))} />}
        </div>
      </div>
    </section>
  );
}

/** Events that mean a lead was turned down in this run: the reason is in the message. */
const REJECT_EVENTS = new Set(['lead_rejected', 'country_skipped']);

/** "Lead rejected: Acme — fit 40 below 60" -> { name: "Acme", reason: "fit 40 below 60" } */
function rejectedLine(e: AgentEvent): { name: string; reason: string } {
  const text = e.message.replace(/^(Lead rejected|Skipped):\s*/, '');
  const cut = text.search(/\s—\s|:\s/);
  return cut > 0 ? { name: text.slice(0, cut), reason: text.slice(cut).replace(/^\s*(—|:)\s*/, '') } : { name: text, reason: '' };
}

/** What happened to every lead this run looked at: qualified, rejected (and why), and those it skipped. */
function RunTally({ stats, rejectedEvents }: { stats?: RunInfo['stats']; rejectedEvents: AgentEvent[] }) {
  if (!stats) return null;
  const items = [
    { label: 'qualified', value: stats.qualified ?? 0, tone: 'text-brand-700' },
    { label: 'rejected', value: stats.rejected ?? 0, tone: 'text-red-700' },
    { label: 'need contact', value: stats.needsContact ?? 0, tone: 'text-amber-800' },
    { label: 'no email or phone', value: stats.noContact ?? 0, tone: 'text-ink-soft' },
    { label: 'duplicates (not counted, replaced by new leads)', value: stats.duplicates ?? 0, tone: 'text-ink-soft' },
  ];
  return (
    <div className="mt-3">
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] tabular-nums text-ink-muted">
        {items.map((i) => (
          <span key={i.label}>
            <span className={cn('font-semibold', i.tone)}>{i.value}</span> {i.label}
          </span>
        ))}
      </p>
      {rejectedEvents.length > 0 && (
        <details className="group mt-2">
          <summary className="cursor-pointer select-none text-[12px] font-medium text-ink-soft hover:text-ink">
            Rejected in this run ({rejectedEvents.length}){rejectedEvents.length < (stats.rejected ?? 0) ? `, latest ${rejectedEvents.length} shown` : ''}
          </summary>
          <ul className="mt-1.5 max-h-56 space-y-1 overflow-y-auto pr-1">
            {rejectedEvents.map((e) => {
              const { name, reason } = rejectedLine(e);
              return (
                <li key={e.id} className="text-[12px] leading-snug">
                  <span className="font-medium text-ink">{name}</span>
                  {reason && <span className="text-ink-muted"> · {reason}</span>}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

function Report({ run, note, pendingReview, onOpenReview, onOpenLeads }: { run: RunInfo; note?: string; pendingReview: number; onOpenReview: () => void; onOpenLeads: () => void }) {
  const s = run.stats;
  if (run.status === 'FAILED') {
    return (
      <p className="flex items-start gap-2 text-[13px] leading-snug text-red-700">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        {run.error ?? 'The run failed.'} Leads found so far are saved.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <p className="flex min-w-0 flex-1 items-start gap-2 text-[13px] leading-snug text-ink">
        {run.status === 'COMPLETED' ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" strokeWidth={2.5} /> : <CircleSlash className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" />}
        <span className="min-w-0">
          {run.status === 'COMPLETED' ? 'Work done. ' : 'You stopped the run. '}
          <span className="text-ink-soft">
            {s.qualified} qualified, {s.rejected ?? 0} rejected, {s.needsContact} still need a contact, {s.drafts} draft{s.drafts === 1 ? '' : 's'} written.
          </span>
          {note && <span className="mt-0.5 block text-[12px] text-ink-muted">{note}</span>}
        </span>
      </p>
      <div className="flex shrink-0 gap-2">
        {pendingReview > 0 && (
          <button type="button" onClick={onOpenReview} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90">
            <Inbox className="h-3.5 w-3.5" />
            Review {pendingReview}
          </button>
        )}
        <button type="button" onClick={onOpenLeads} className="group inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[12.5px] font-medium text-ink-soft ring-1 ring-inset ring-line transition-colors hover:bg-canvas hover:text-ink">
          See leads
          <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
        </button>
      </div>
    </div>
  );
}
