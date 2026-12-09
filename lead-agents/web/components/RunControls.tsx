'use client';

import { useEffect, useRef, useState } from 'react';
import { post } from '@/lib/api';
import type { Connection } from '@/lib/useLive';
import type { RunInfo, ServerState } from '@/lib/types';
import { IconChevronDown, IconPause, IconPlay, IconStop } from './icons';
import { Button, cx } from './ui';

interface Props {
  server: ServerState | null;
  run: RunInfo | null;
  connection: Connection;
  onError: (message: string) => void;
}

const SINCE_OPTIONS = [30, 60, 90, 180];

export function RunControls({ server, run, connection, onError }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'live' | 'demo'>('demo');
  const [topics, setTopics] = useState('');
  const [countries, setCountries] = useState('');
  const [maxLeads, setMaxLeads] = useState(10);
  const [sinceDays, setSinceDays] = useState(60);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!server) return;
    setMode(server.live.ready ? 'live' : 'demo');
    setTopics((t) => t || server.defaults.topics.join(', '));
    setMaxLeads(server.defaults.maxLeads);
    setSinceDays(server.defaults.sinceDays);
  }, [server]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const act = async (path: string, body?: unknown) => {
    setBusy(true);
    try {
      await post(path, body);
      setOpen(false);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    act('/api/runs/start', {
      mode,
      topics: topics.split(',').map((t) => t.trim()).filter((t) => t.length >= 2).slice(0, 10),
      countries: countries.split(/[,\s]+/).map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)),
      maxLeads,
      sinceDays,
    });

  const offline = connection === 'offline' || !server;

  if (run?.stopping) {
    return (
      <div className="flex items-center gap-2">
        <span className="hidden text-xs text-ink-muted sm:inline">Agents are finishing their current step</span>
        <Button variant="danger" disabled>
          <IconStop size={12} /> Stopping…
        </Button>
      </div>
    );
  }

  if (run) {
    const paused = run.status === 'PAUSED' || run.paused;
    return (
      <div className="flex items-center gap-2">
        <div className="hidden text-right text-xs leading-tight text-ink-muted sm:block">
          <div className="font-medium text-ink">
            {paused ? 'Paused' : 'Running'} · {run.mode === 'DEMO' ? 'demo' : 'live'}
          </div>
          <div className="tabular-nums">
            {run.stats?.target ? (
              <>
                <span className="font-medium text-brand-700">
                  {Math.min(run.stats.qualified ?? 0, run.stats.target)} / {run.stats.target} leads
                </span>{' '}
                · {run.stats.enriched ?? 0} authors checked
              </>
            ) : (
              <>
                {run.stats?.qualified ?? 0} qualified · {run.stats?.needsContact ?? 0} need contact
              </>
            )}
          </div>
        </div>
        {paused ? (
          <Button variant="primary" disabled={busy} onClick={() => act('/api/runs/resume')}>
            <IconPlay size={14} /> Resume
          </Button>
        ) : (
          <Button disabled={busy} onClick={() => act('/api/runs/pause')}>
            <IconPause size={14} /> Pause
          </Button>
        )}
        <Button variant="danger" disabled={busy} onClick={() => act('/api/runs/stop')}>
          <IconStop size={12} /> Stop
        </Button>
      </div>
    );
  }

  return (
    <div className="relative" ref={panel}>
      <div className="flex">
        <Button variant="primary" className="rounded-r-none" disabled={busy || offline} onClick={start} title={offline ? 'API not reachable' : undefined}>
          <IconPlay size={13} /> Start run
        </Button>
        <Button
          variant="primary"
          className="rounded-l-none border-l border-brand-700/40 px-2"
          disabled={offline}
          aria-label="Run settings"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <IconChevronDown size={15} />
        </Button>
      </div>

      {open && server && (
        <div className="absolute right-0 top-11 z-30 w-[380px] animate-fadein rounded-xl bg-white p-4 shadow-pop ring-1 ring-line">
          <div className="text-sm font-semibold text-ink">Run settings</div>

          <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-canvas p-1 ring-1 ring-inset ring-line">
            {(['live', 'demo'] as const).map((m) => {
              const disabled = m === 'live' && !server.live.ready;
              return (
                <button
                  key={m}
                  type="button"
                  disabled={disabled}
                  onClick={() => setMode(m)}
                  title={disabled ? `Missing: ${server.live.missing.join(', ')}` : undefined}
                  className={cx(
                    'h-8 rounded-md text-[13px] font-medium transition-colors',
                    mode === m ? 'bg-white text-ink shadow-card ring-1 ring-line' : 'text-ink-muted hover:text-ink',
                    disabled && 'cursor-not-allowed opacity-50 hover:text-ink-muted',
                  )}
                >
                  {m === 'live' ? 'Live data' : 'Demo replay'}
                </button>
              );
            })}
          </div>
          {!server.live.ready && (
            <p className="mt-2 text-xs leading-relaxed text-ink-muted">
              Live mode needs <span className="font-medium text-ink-soft">{server.live.missing.filter((m) => !m.startsWith('DEMO')).join(', ') || 'DEMO_MODE=false'}</span> in
              server/.env. Demo replays fictional authors through the real pipeline.
            </p>
          )}

          <label className="mt-4 block text-xs font-medium text-ink-soft" htmlFor="topics">
            Topics <span className="font-normal text-ink-muted">(comma separated)</span>
          </label>
          <textarea
            id="topics"
            rows={3}
            value={topics}
            onChange={(e) => setTopics(e.target.value)}
            disabled={mode === 'demo'}
            className="mt-1 w-full resize-none rounded-lg border-0 px-3 py-2 text-[13px] text-ink ring-1 ring-inset ring-line placeholder:text-ink-muted focus:ring-2 focus:ring-brand-400 disabled:bg-canvas disabled:text-ink-muted"
          />

          <label className="mt-3 block text-xs font-medium text-ink-soft" htmlFor="countries">
            Countries <span className="font-normal text-ink-muted">(ISO codes, optional)</span>
          </label>
          <input
            id="countries"
            value={countries}
            onChange={(e) => setCountries(e.target.value)}
            placeholder="PK, NG, BR, VN"
            disabled={mode === 'demo'}
            className="mt-1 h-9 w-full rounded-lg border-0 px-3 text-[13px] text-ink ring-1 ring-inset ring-line placeholder:text-ink-muted focus:ring-2 focus:ring-brand-400 disabled:bg-canvas"
          />

          <div className="mt-3 grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-ink-soft" htmlFor="maxLeads">
                {mode === 'live' ? 'Target leads' : 'Demo authors'}
              </label>
              <input
                id="maxLeads"
                type="number"
                min={1}
                max={100}
                value={maxLeads}
                onChange={(e) => setMaxLeads(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                className="mt-1 h-9 w-full rounded-lg border-0 px-3 text-[13px] tabular-nums text-ink ring-1 ring-inset ring-line focus:ring-2 focus:ring-brand-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink-soft" htmlFor="since">
                Published within
              </label>
              <select
                id="since"
                value={sinceDays}
                onChange={(e) => setSinceDays(Number(e.target.value))}
                disabled={mode === 'demo'}
                className="mt-1 h-9 w-full rounded-lg border-0 px-3 text-[13px] text-ink ring-1 ring-inset ring-line focus:ring-2 focus:ring-brand-400 disabled:bg-canvas"
              >
                {SINCE_OPTIONS.map((d) => (
                  <option key={d} value={d}>
                    Last {d} days
                  </option>
                ))}
              </select>
            </div>
          </div>

          {mode === 'live' && (
            <p className="mt-2 text-xs leading-relaxed text-ink-muted">
              The run stops by itself after <span className="font-medium text-ink-soft">{maxLeads}</span> qualified leads. Every lead has at least a
              published email or phone; the researcher still looks for both. Authors with neither are skipped.
            </p>
          )}

          {server.live.warnings.length > 0 && mode === 'live' && (
            <ul className="mt-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {server.live.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          <Button variant="primary" className="mt-4 w-full" disabled={busy} onClick={start}>
            <IconPlay size={13} /> Start {mode === 'demo' ? 'demo' : 'live'} run
          </Button>
        </div>
      )}
    </div>
  );
}
