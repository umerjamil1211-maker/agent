'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { API_URL, post } from '@/lib/api';
import { useLive, type Connection } from '@/lib/useLive';
import { ActivityFeed } from './ActivityFeed';
import { AgentTeam } from './AgentTeam';
import { EvidenceDrawer } from './EvidenceDrawer';
import { IconX } from './icons';
import { LeadsPanel } from './LeadsPanel';
import { ReviewQueue } from './ReviewQueue';
import { RunControls } from './RunControls';
import { cx, SectionTitle } from './ui';

const CONNECTION: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: 'Connecting', dot: 'bg-slate-400' },
  open: { label: 'Live', dot: 'bg-brand-500' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-amber-500' },
  offline: { label: 'Offline', dot: 'bg-red-500' },
};

export function Dashboard() {
  const { state } = useLive();
  const [openLead, setOpenLead] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [, setTick] = useState(0);

  // Re-render relative timestamps.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const onError = useCallback((message: string) => setToast(message), []);
  const reenrich = useCallback(async (id: string) => {
    try {
      await post(`/api/leads/${id}/reenrich`);
    } catch (e) {
      setToast(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const leads = useMemo(() => Object.values(state.leads), [state.leads]);
  const drafts = useMemo(() => Object.values(state.drafts), [state.drafts]);
  const services = state.server?.services;
  const conn = CONNECTION[state.connection];
  const mode = state.run?.mode ?? (state.server ? (state.server.live.ready ? 'LIVE' : 'DEMO') : null);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-line bg-white/90 backdrop-blur supports-[backdrop-filter]:bg-white/75">
        <div className="mx-auto flex h-[60px] max-w-[1600px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand-700 text-[13px] font-bold text-white">M</span>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">MacWill Lead Agents</h1>
              <p className="hidden truncate text-xs text-ink-muted sm:block">Authors who need editing, publishing and promotion support</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden items-center gap-1.5 text-xs font-medium text-ink-soft md:inline-flex" title={`Event stream: ${API_URL}/api/stream`}>
              <span className={cx('h-1.5 w-1.5 rounded-full', conn.dot)} />
              {conn.label}
            </span>
            {mode && (
              <span
                className={cx(
                  'hidden rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset md:inline-flex',
                  mode === 'DEMO' ? 'bg-amber-50 text-amber-800 ring-amber-200' : 'bg-brand-50 text-brand-700 ring-brand-200',
                )}
                title={mode === 'DEMO' ? 'Fictional authors replayed through the real pipeline' : 'Live sources and models'}
              >
                {mode === 'DEMO' ? 'Demo mode' : 'Live mode'}
              </span>
            )}
            <RunControls server={state.server} run={state.run} connection={state.connection} onError={onError} />
          </div>
        </div>
      </header>

      {state.loadError && !state.loaded && (
        <div className="mx-auto mt-6 max-w-[1600px] px-4 sm:px-6">
          <div className="rounded-xl bg-white px-5 py-4 text-sm text-ink-soft shadow-card ring-1 ring-red-200">
            <div className="font-medium text-red-700">Cannot reach the API at {API_URL}</div>
            <p className="mt-1">
              Start the server with <code className="rounded bg-canvas px-1.5 py-0.5 text-[12px]">pnpm dev:server</code> (and Postgres with{' '}
              <code className="rounded bg-canvas px-1.5 py-0.5 text-[12px]">pnpm db:up</code>). The page reconnects on its own. ({state.loadError})
            </p>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-[1600px] space-y-6 px-4 py-6 sm:px-6">
        {!state.run && state.lastRun?.status === 'FAILED' && state.lastRun.error && (
          <div role="alert" className="rounded-xl bg-white px-5 py-4 shadow-card ring-1 ring-red-200">
            <div className="text-sm font-medium text-red-700">The last run failed</div>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">{state.lastRun.error}</p>
          </div>
        )}
        <section aria-labelledby="team">
          <div id="team">
            <SectionTitle
              title="Your agent team"
              hint="Each author moves left to right: researched, analysed, qualified, then drafted for your review."
              right={
                state.lastRun && !state.run ? (
                  <span className="text-xs text-ink-muted">
                    Last run {state.lastRun.status.toLowerCase()} ·{' '}
                    <span className="tabular-nums">
                      {state.lastRun.stats?.qualified ?? 0} qualified, {state.lastRun.stats?.needsContact ?? 0} need contact, {state.lastRun.stats?.duplicates ?? 0} duplicates
                    </span>
                  </span>
                ) : undefined
              }
            />
          </div>
          <div className="mt-3">
            <AgentTeam agents={state.agents} />
          </div>
        </section>

        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_420px]">
          <div className="min-w-0 space-y-6">
            <LeadsPanel leads={leads} stats={state.stats} services={services} runActive={Boolean(state.run)} onOpen={setOpenLead} onReenrich={reenrich} />
            <ReviewQueue drafts={drafts} streaming={state.streaming} services={services} mailer={state.server?.mailer ?? false} onError={onError} />
          </div>
          <ActivityFeed events={state.events} />
        </div>
      </main>

      <EvidenceDrawer
        leadId={openLead}
        live={openLead ? state.leads[openLead] : undefined}
        services={services}
        runActive={Boolean(state.run)}
        onClose={() => setOpenLead(null)}
        onReenrich={reenrich}
        onError={onError}
      />

      {toast && (
        <div role="alert" className="fixed bottom-5 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 animate-fadein items-start gap-3 rounded-xl bg-ink px-4 py-3 text-[13px] text-white shadow-pop">
          <span className="leading-snug">{toast}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setToast(null)} className="text-white/60 hover:text-white">
            <IconX size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
