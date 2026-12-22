'use client';
import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Ban,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDot,
  FileText,
  KeyRound,
  Layers,
  ListFilter,
  Mail,
  Phone,
  PhoneCall,
  ScanSearch,
  Search,
  Timer,
  CircleX,
  type LucideIcon,
} from 'lucide-react';
import { AGENT_ORDER, AGENT_RGB, AGENT_TONE } from '@/lib/format';
import type { AgentState, WorkerState, WorkerStep } from '@/lib/types';
import { cx } from './shared';
import { BorderBeam, NumberTicker } from './ui/motion';

/** One icon per kind of step, so a glance at a card says what the sub-agent is doing. */
const STEP_ICON: Record<string, LucideIcon> = {
  search_started: Search,
  search_results: ListFilter,
  search_failed: CircleAlert,
  web_search: Search,
  web_search_results: ListFilter,
  page_fetched: FileText,
  page_cached: FileText,
  rendered_fetch: FileText,
  page_blocked: Ban,
  email_found: Mail,
  phone_found: Phone,
  phone_hunt: PhoneCall,
  phone_hunt_started: PhoneCall,
  phone_hunt_done: CircleCheck,
  contact_rejected: CircleX,
  contacts_swept: Layers,
  obfuscated_decoded: KeyRound,
  enrichment_done: CircleCheck,
  enrichment_timeout: Timer,
  analysis_started: ScanSearch,
  analysis_done: Check,
  agent_error: CircleAlert,
  tool_failed: CircleAlert,
  no_contact_skipped: Ban,
  judging: ScanSearch,
  leads_spotted: CircleCheck,
  link_plan: ListFilter,
  link_unreadable: CircleAlert,
  posts_dropped: Ban,
  pages_dropped: Ban,
  ads_dropped: Ban,
  country_unknown: Ban,
};

const LEVEL_TEXT: Record<WorkerStep['level'], string> = {
  info: 'text-ink-soft',
  success: 'text-brand-700',
  warn: 'text-amber-700',
  error: 'text-red-700',
};

/** Re-render every second while something is working, for the elapsed timers. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function elapsed(from: string | null, now: number): string {
  if (!from) return '';
  const s = Math.max(0, Math.floor((now - new Date(from).getTime()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function ago(at: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));
  return s < 60 ? `${s}s` : `${Math.round(s / 60)}m`;
}

function LiveDot({ on, className }: { on: boolean; className: string }) {
  return (
    <span className="relative flex h-2 w-2 shrink-0">
      {on && <span className={cx('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', className)} />}
      <span className={cx('relative inline-flex h-2 w-2 rounded-full', on ? className : 'bg-slate-300')} />
    </span>
  );
}

// ------------------------------------------------------------------ pipeline strip

function workingCount(agent: AgentState): number {
  const workers = agent.workers ?? [];
  if (workers.length) return workers.filter((w) => w.status === 'working').length;
  return agent.status === 'running' ? 1 : 0;
}

function PipelineNode({ agent, step }: { agent: AgentState; step: number }) {
  const tone = AGENT_TONE[agent.key];
  const workers = agent.workers ?? [];
  const working = workingCount(agent);
  const off = agent.status === 'idle';
  const error = agent.status === 'error';
  return (
    <div
      className={cx(
        'relative flex min-w-[160px] flex-1 flex-col rounded-xl bg-card p-3 ring-1 transition-[box-shadow,opacity] xl:min-w-0',
        error ? 'ring-red-200' : 'ring-line',
        off && 'opacity-60',
      )}
    >
      <BorderBeam active={working > 0 && !error} color={AGENT_RGB[agent.key]} duration={4} />
      <div className="flex min-h-[2.1rem] items-center gap-2">
        <span className={cx('grid h-6 w-6 shrink-0 place-items-center rounded-md text-[11px] font-semibold ring-1 ring-inset', tone.chip)}>{step}</span>
        <h3 className="line-clamp-2 min-w-0 flex-1 text-[13px] font-semibold leading-tight text-ink" title={agent.name}>
          {agent.name}
        </h3>
        <LiveDot on={working > 0} className={error ? 'bg-red-500' : tone.dot} />
      </div>
      <p className="mt-2 line-clamp-2 min-h-[2.4em] text-[12px] leading-snug text-ink-muted" title={agent.currentTask ?? undefined}>
        {error && agent.lastError ? <span className="text-red-700">{agent.lastError}</span> : agent.currentTask ?? (off ? 'Off' : 'Waiting')}
      </p>
      <dl className="mt-2.5 grid grid-cols-3 gap-1 border-t border-line pt-2 tabular-nums">
        <Stat label="working" value={workers.length > 0 ? `${working}/${workers.length}` : working ? '1' : '0'} strong={working > 0} />
        <Stat label="queued" value={String(agent.queued.length)} strong={agent.queued.length > 0} />
        <Stat label="done" value={<NumberTicker value={agent.processed} />} strong />
      </dl>
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dd className={cx('text-[13px] font-semibold leading-tight', strong ? 'text-ink' : 'text-ink-muted')}>{value}</dd>
      <dt className="text-[10.5px] leading-tight text-ink-muted">{label}</dt>
    </div>
  );
}

/** The link between two agents: a moving dot while work flows along it. */
function Connector({ flowing }: { flowing: boolean }) {
  return (
    <div aria-hidden className="relative hidden w-3 shrink-0 self-center xl:block">
      <div className={cx('h-px w-full', flowing ? 'bg-brand-300' : 'bg-line')} />
      {flowing && <span className="absolute -top-[2.5px] h-1.5 w-1.5 rounded-full bg-brand-400 animate-flow motion-reduce:hidden" />}
    </div>
  );
}

// ------------------------------------------------------------------ sub-agents

function WorkerCard({ worker, agent, now }: { worker: WorkerState; agent: AgentState; now: number }) {
  const tone = AGENT_TONE[agent.key];
  // Researchers and phone hunters take many steps per author; analysts and writers one or two.
  const detailed = agent.key === 'researcher' || agent.key === 'phone';
  const working = worker.status === 'working';
  const reduce = useReducedMotion();
  const latest = worker.steps[0];
  const LatestIcon = (latest && STEP_ICON[latest.kind]) || CircleDot;
  return (
    <article
      className={cx(
        'relative flex min-w-0 flex-col rounded-xl p-3.5 ring-1 transition-colors',
        detailed ? 'min-h-[214px]' : 'min-h-[118px]',
        working ? 'bg-card ring-line' : 'bg-canvas/60 ring-line/70',
      )}
      aria-label={`${worker.name}: ${working ? `working on ${worker.label}` : 'idle'}`}
    >
      <header className="flex items-center gap-2">
        <LiveDot on={working} className={tone.dot} />
        <span className="text-[12.5px] font-semibold text-ink">{worker.name}</span>
        <span className="ml-auto font-mono text-[11px] tabular-nums text-ink-muted">{working ? elapsed(worker.startedAt, now) : `${worker.done} done`}</span>
      </header>

      {working ? (
        <>
          <div className="mt-2 truncate text-[13px] font-medium text-ink" title={worker.label ?? undefined}>
            {worker.label}
          </div>
          <div className="mt-2 overflow-hidden rounded-lg bg-canvas px-2.5 py-2">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={latest ? `${latest.at}-${latest.kind}` : 'start'}
                initial={reduce ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? undefined : { opacity: 0, y: -10 }}
                transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                className="flex gap-2"
              >
                <LatestIcon className={cx('mt-0.5 h-3.5 w-3.5 shrink-0', latest ? LEVEL_TEXT[latest.level] : 'text-ink-muted')} />
                <p className="line-clamp-2 text-[12px] leading-snug text-ink" title={worker.task ?? undefined}>
                  {worker.task ?? 'Starting'}
                  <span aria-hidden className="ml-0.5 inline-block h-3 w-[2px] translate-y-[2px] bg-brand-400 animate-caret" />
                </p>
              </motion.div>
            </AnimatePresence>
          </div>
          {detailed && (
          <ol className="mt-2 flex-1 space-y-1" aria-label="Earlier steps">
            <AnimatePresence initial={false}>
              {worker.steps.slice(1, 4).map((s, i) => {
                const Icon = STEP_ICON[s.kind] ?? CircleDot;
                return (
                  <motion.li
                    layout={!reduce}
                    key={`${s.at}-${s.kind}`}
                    initial={reduce ? false : { opacity: 0, height: 0 }}
                    animate={{ opacity: i === 0 ? 0.9 : i === 1 ? 0.7 : 0.5, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.22 }}
                    className="flex items-center gap-2 text-[11.5px]"
                  >
                    <Icon className={cx('h-3 w-3 shrink-0', LEVEL_TEXT[s.level])} />
                    <span className="min-w-0 flex-1 truncate text-ink-soft" title={s.text}>
                      {s.text}
                    </span>
                    <span className="shrink-0 tabular-nums text-ink-muted">{ago(s.at, now)}</span>
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ol>
          )}
          {detailed && (
            <footer className="mt-2 flex items-center gap-2 border-t border-line pt-2 text-[11px]">
              {agent.key !== 'phone' && (
                <span className={cx('inline-flex items-center gap-1 rounded px-1.5 py-0.5', worker.found.emails ? 'bg-brand-50 text-brand-700' : 'text-ink-muted')}>
                  <Mail className="h-3 w-3" />
                  {worker.found.emails || 'No email yet'}
                </span>
              )}
              <span className={cx('inline-flex items-center gap-1 rounded px-1.5 py-0.5', worker.found.phones ? 'bg-brand-50 text-brand-700' : 'text-ink-muted')}>
                <Phone className="h-3 w-3" />
                {worker.found.phones || 'No phone yet'}
              </span>
            </footer>
          )}
        </>
      ) : (
        <div className="flex flex-1 flex-col justify-center text-center">
          <p className="text-[12px] text-ink-muted">{worker.done ? (agent.key === 'scout' ? 'Waiting for the next search' : 'Waiting for the next author') : 'Ready'}</p>
          {worker.steps[0] && (
            <p className="mx-auto mt-1 max-w-full truncate px-2 text-[11px] text-ink-muted/80" title={worker.steps[0].text}>
              Last: {worker.steps[0].text}
            </p>
          )}
        </div>
      )}
    </article>
  );
}

function SubAgentPanel({ agent, now }: { agent: AgentState; now: number }) {
  const workers = agent.workers ?? [];
  const tone = AGENT_TONE[agent.key];
  const working = workers.filter((w) => w.status === 'working').length;
  return (
    <section aria-label={`${agent.name} sub-agents`} className="min-w-0 rounded-xl bg-card/40 p-3 ring-1 ring-line">
      <header className="mb-2.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 px-0.5">
        <h4 className="flex items-center gap-2 text-[13px] font-semibold text-ink">
          <span className={cx('h-2 w-2 rounded-full', tone.dot)} />
          {agent.name}
        </h4>
        <span className="text-[12px] tabular-nums text-ink-muted">
          {working} of {workers.length} sub-agents working
          {agent.queued.length ? ` · ${agent.queued.length} waiting in line` : ''}
        </span>
        {agent.queued[0] && (
          <span className="min-w-0 truncate text-[12px] text-ink-muted" title={agent.queued.map((q) => q.label).join('\n')}>
            Next: {agent.queued[0].label}
          </span>
        )}
      </header>
      <div className={cx('grid min-w-0 gap-2.5 sm:grid-cols-2', workers.length >= 4 ? 'xl:grid-cols-4' : workers.length === 3 ? 'xl:grid-cols-3' : '')}>
        {workers.map((w) => (
          <WorkerCard key={w.id} worker={w} agent={agent} now={now} />
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------

export function AgentTeam({ agents }: { agents: AgentState[] }) {
  const ordered = AGENT_ORDER.map((key) => agents.find((a) => a.key === key)).filter((a): a is AgentState => Boolean(a));
  const anyWorking = ordered.some((a) => workingCount(a) > 0);
  const now = useNow(anyWorking);

  if (!ordered.length) {
    return (
      <div className="flex gap-3 overflow-hidden">
        {AGENT_ORDER.map((k) => (
          <div key={k} className="h-[124px] min-w-[160px] flex-1 animate-pulse rounded-xl bg-card ring-1 ring-line xl:min-w-0" />
        ))}
      </div>
    );
  }

  // Sub-agent panels: only agents that have parallel workers this run, busiest first in pipeline order.
  const panels = ordered.filter((a) => (a.workers?.length ?? 0) > 1);
  const isWide = (a: AgentState) => a.key === 'scout' || a.key === 'researcher' || a.key === 'phone';
  const wide = panels.filter(isWide);
  const compact = panels.filter((a) => !isWide(a));

  return (
    <div className="space-y-4">
      <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-1 xl:gap-0 xl:overflow-visible">
        {ordered.map((agent, i) => {
          const next = ordered[i + 1];
          const flowing = Boolean(next && (next.queued.length > 0 || (workingCount(agent) > 0 && workingCount(next) > 0)));
          return (
            <div key={agent.key} className="contents">
              <PipelineNode agent={agent} step={i + 1} />
              {next && <Connector flowing={flowing} />}
            </div>
          );
        })}
      </div>

      {panels.length > 0 ? (
        <div className="space-y-3">
          {wide.map((agent) => (
            <SubAgentPanel key={agent.key} agent={agent} now={now} />
          ))}
          {compact.length > 0 && (
            <div className="grid gap-3 xl:grid-cols-2">
              {compact.map((agent) => (
                <SubAgentPanel key={agent.key} agent={agent} now={now} />
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="rounded-xl px-4 py-6 text-center text-[13px] text-ink-muted ring-1 ring-line">
          Start a run to see each sub-agent at work: which author it has, what it is searching and what it found.
        </p>
      )}
    </div>
  );
}
