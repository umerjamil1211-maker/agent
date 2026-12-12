'use client';

import { useMemo, useState } from 'react';
import { AGENT_LABEL, AGENT_TONE, clockTime } from '@/lib/format';
import type { AgentEvent, EventAgent } from '@/lib/types';
import { IconAlert, IconCheck, IconChevron, IconX } from './icons';
import { Card, cx } from './shared';

const FILTERS: (EventAgent | 'all')[] = ['all', 'linkedin', 'scout', 'researcher', 'phone', 'analyst', 'qualifier', 'outreach', 'system'];
const SHORT_LABEL: Record<EventAgent | 'all', string> = {
  all: 'All',
  linkedin: 'LinkedIn',
  scout: 'Scout',
  researcher: 'Researcher',
  phone: 'Phone',
  analyst: 'Analyst',
  qualifier: 'CRM',
  outreach: 'Outreach',
  system: 'System',
};

function LevelMark({ level }: { level: AgentEvent['level'] }) {
  if (level === 'success') return <IconCheck size={13} className="text-brand-600" />;
  if (level === 'warn') return <IconAlert size={13} className="text-amber-600" />;
  if (level === 'error') return <IconX size={13} className="text-red-600" />;
  return <span className="mx-[4.5px] h-1 w-1 rounded-full bg-slate-300" />;
}

function isUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//.test(value);
}

function DetailValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="text-ink-muted">—</span>;
  if (isUrl(value)) {
    return (
      <a href={value} target="_blank" rel="noreferrer noopener" className="break-all text-brand-700 underline decoration-brand-200 underline-offset-2 hover:decoration-brand-500">
        {value}
      </a>
    );
  }
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object' || v === null)) {
      return <span className="break-words">{value.map(String).join(', ') || '—'}</span>;
    }
    return (
      <ul className="space-y-1">
        {value.slice(0, 8).map((v, i) => (
          <li key={i} className="rounded bg-card px-2 py-1 ring-1 ring-line">
            {typeof v === 'object' && v
              ? Object.entries(v as Record<string, unknown>).map(([k, val]) => (
                  <div key={k} className="flex gap-2">
                    <span className="shrink-0 text-ink-muted">{k}</span>
                    <DetailValue value={val} />
                  </div>
                ))
              : String(v)}
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === 'object') return <code className="break-all text-[11px]">{JSON.stringify(value)}</code>;
  return <span className="break-words">{String(value)}</span>;
}

function EventRow({ event }: { event: AgentEvent }) {
  const [open, setOpen] = useState(false);
  const tone = AGENT_TONE[event.agent] ?? AGENT_TONE.system;
  const details = Object.entries(event.data ?? {}).filter(([k]) => k !== 'demo');
  const expandable = details.length > 0;
  return (
    <li className="animate-fadein border-b border-line/70 last:border-0">
      <button
        type="button"
        onClick={() => expandable && setOpen((o) => !o)}
        className={cx('group flex w-full items-start gap-2.5 px-4 py-2 text-left', expandable && 'hover:bg-canvas/70')}
        aria-expanded={expandable ? open : undefined}
      >
        <span className="mt-[3px] w-[54px] shrink-0 font-mono text-[11px] tabular-nums text-ink-muted">{clockTime(event.createdAt)}</span>
        <span className="mt-[5px] flex shrink-0 items-center">
          <span className={cx('h-2 w-2 rounded-full', tone.dot)} title={AGENT_LABEL[event.agent]} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cx('block text-[13px] leading-snug', event.level === 'error' ? 'text-red-700' : 'text-ink')}>{event.message}</span>
          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-muted">
            <LevelMark level={event.level} />
            {AGENT_LABEL[event.agent]}
          </span>
        </span>
        {expandable && <IconChevron size={14} className={cx('mt-1 shrink-0 text-ink-muted transition-transform', open && 'rotate-90')} />}
      </button>
      {open && (
        <dl className="mx-4 mb-3 ml-[84px] space-y-1.5 rounded-lg bg-canvas px-3 py-2 text-[12px] text-ink-soft ring-1 ring-inset ring-line">
          {details.map(([key, value]) => (
            <div key={key} className="grid grid-cols-[96px_1fr] gap-2">
              <dt className="truncate text-ink-muted">{key}</dt>
              <dd className="min-w-0">
                <DetailValue value={value} />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

export function ActivityFeed({ events }: { events: AgentEvent[] }) {
  const [filter, setFilter] = useState<EventAgent | 'all'>('all');
  const visible = useMemo(() => (filter === 'all' ? events : events.filter((e) => e.agent === filter)).slice(0, 300), [events, filter]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of events) c[e.agent] = (c[e.agent] ?? 0) + 1;
    return c;
  }, [events]);

  return (
    <Card className="flex max-h-[720px] min-h-[420px] flex-col overflow-hidden xl:sticky xl:top-[76px] xl:max-h-[calc(100vh-96px)]">
      <div className="border-b border-line px-4 pb-3 pt-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Live activity</h2>
          <span className="text-xs tabular-nums text-ink-muted">{events.length} events</span>
        </div>
        <div className="-mx-1 mt-3 flex flex-wrap gap-1" role="tablist" aria-label="Filter by agent">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              onClick={() => setFilter(f)}
              className={cx(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors',
                filter === f ? 'bg-foreground text-background' : 'text-ink-soft hover:bg-canvas hover:text-ink',
              )}
            >
              {f !== 'all' && <span className={cx('h-1.5 w-1.5 rounded-full', AGENT_TONE[f].dot)} />}
              {SHORT_LABEL[f]}
              {f !== 'all' && counts[f] ? <span className={cx('tabular-nums', filter === f ? 'text-background/70' : 'text-ink-muted')}>{counts[f]}</span> : null}
            </button>
          ))}
        </div>
      </div>
      <ol className="flex-1 overflow-y-auto overscroll-contain" aria-live="polite">
        {visible.map((event) => (
          <EventRow key={event.id} event={event} />
        ))}
        {!visible.length && (
          <li className="px-4 py-12 text-center text-sm text-ink-muted">
            {events.length ? 'No events from this agent yet.' : 'Start a run to see every search, fetch and decision here as it happens.'}
          </li>
        )}
      </ol>
    </Card>
  );
}
