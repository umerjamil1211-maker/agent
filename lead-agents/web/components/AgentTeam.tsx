'use client';

import { AGENT_ORDER, AGENT_TONE, relative } from '@/lib/format';
import type { AgentState } from '@/lib/types';
import { IconChevron } from './icons';
import { AgentStatusPill, cx } from './shared';

function AgentCard({ agent, step, last }: { agent: AgentState; step: number; last: boolean }) {
  const tone = AGENT_TONE[agent.key];
  const queued = agent.queued ?? [];
  const assigned = (agent.active ? 1 : 0) + queued.length;
  return (
    <div className="relative">
      <article
        className={cx(
          'flex h-full flex-col rounded-xl bg-white p-4 shadow-card ring-1 transition-shadow',
          agent.status === 'running' ? 'ring-brand-200' : agent.status === 'error' ? 'ring-red-200' : 'ring-line',
        )}
      >
        <header className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className={cx('grid h-7 w-7 shrink-0 place-items-center rounded-lg text-xs font-semibold ring-1 ring-inset', tone.chip)}>{step}</span>
            <h3 className="truncate text-sm font-semibold text-ink">{agent.name}</h3>
          </div>
          <AgentStatusPill status={agent.status} />
        </header>
        <p className="mt-2 text-xs leading-relaxed text-ink-muted">{agent.role}</p>

        <div className="mt-3 min-h-[3.25rem] rounded-lg bg-canvas px-3 py-2">
          <div className="text-[11px] font-medium text-ink-muted">Current task</div>
          <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-ink" title={agent.currentTask ?? undefined}>
            {agent.status === 'error' && agent.lastError ? <span className="text-red-700">{agent.lastError}</span> : agent.currentTask ?? 'No task'}
          </p>
        </div>

        <div className="mt-3 flex-1">
          <div className="flex items-baseline justify-between text-[11px] text-ink-muted">
            <span className="font-medium">Assignments</span>
            <span className="tabular-nums">
              {assigned} assigned · {agent.processed} done{agent.errors ? ` · ${agent.errors} failed` : ''}
            </span>
          </div>
          <ul className="mt-1.5 space-y-1">
            {agent.active && (
              <li className="flex items-center gap-2 truncate text-[12.5px] text-ink">
                <span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', tone.dot)} />
                <span className="truncate" title={agent.active.label}>
                  {agent.active.label}
                </span>
              </li>
            )}
            {queued.slice(0, agent.active ? 2 : 3).map((q) => (
              <li key={q.id} className="flex items-center gap-2 truncate text-[12.5px] text-ink-muted">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" />
                <span className="truncate" title={q.label}>
                  {q.label}
                </span>
              </li>
            ))}
            {queued.length > (agent.active ? 2 : 3) && <li className="pl-3.5 text-[12px] text-ink-muted">+{queued.length - (agent.active ? 2 : 3)} more queued</li>}
            {!agent.active && !queued.length && <li className="text-[12.5px] text-ink-muted">Nothing assigned</li>}
          </ul>
        </div>
        <footer className="mt-3 border-t border-line pt-2 text-[11px] text-ink-muted">Updated {relative(agent.updatedAt)}</footer>
      </article>
      {!last && (
        <span className="pointer-events-none absolute -right-[13px] top-1/2 z-10 hidden -translate-y-1/2 rounded-full bg-canvas p-0.5 text-ink-muted xl:block">
          <IconChevron size={14} />
        </span>
      )}
    </div>
  );
}

export function AgentTeam({ agents }: { agents: AgentState[] }) {
  const ordered = AGENT_ORDER.map((key) => agents.find((a) => a.key === key)).filter((a): a is AgentState => Boolean(a));
  if (!ordered.length) {
    return (
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        {AGENT_ORDER.map((k) => (
          <div key={k} className="h-[236px] animate-pulse rounded-xl bg-white ring-1 ring-line" />
        ))}
      </div>
    );
  }
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
      {ordered.map((agent, i) => (
        <AgentCard key={agent.key} agent={agent} step={i + 1} last={i === ordered.length - 1} />
      ))}
    </div>
  );
}
