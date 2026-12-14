'use client';

import { useCallback, useEffect, useReducer, useRef } from 'react';
import { api, API_URL, ApiError, auth, redirectToLogin } from './api';
import type { AgentEvent, AgentState, Draft, Lead, LinkedInJob, RunInfo, ServerState, Stats } from './types';

const MAX_EVENTS = 800;

export type Connection = 'connecting' | 'open' | 'reconnecting' | 'offline';

export interface LiveState {
  connection: Connection;
  loaded: boolean;
  loadError: string | null;
  server: ServerState | null;
  agents: AgentState[];
  run: RunInfo | null;
  lastRun: RunInfo | null;
  events: AgentEvent[];
  leads: Record<string, Lead>;
  drafts: Record<string, Draft>;
  streaming: Record<string, string>;
  stats: Stats | null;
  linkedinJob: LinkedInJob | null;
}

type Action =
  | { type: 'loaded'; server: ServerState; events: AgentEvent[]; leads: Lead[]; drafts: Draft[]; stats: Stats }
  | { type: 'loadError'; error: string }
  | { type: 'connection'; value: Connection }
  | { type: 'hello'; agents: AgentState[]; run: RunInfo | null }
  | { type: 'event'; event: AgentEvent }
  | { type: 'agent'; agent: AgentState }
  | { type: 'run'; run: RunInfo }
  | { type: 'lead'; lead: Lead }
  | { type: 'draft'; draft: Draft }
  | { type: 'token'; draftId: string; token: string; reset?: boolean }
  | { type: 'stats'; stats: Stats }
  | { type: 'server'; server: ServerState }
  | { type: 'linkedin'; job: LinkedInJob };

const initial: LiveState = {
  connection: 'connecting',
  loaded: false,
  loadError: null,
  server: null,
  agents: [],
  run: null,
  lastRun: null,
  events: [],
  leads: {},
  drafts: {},
  streaming: {},
  stats: null,
  linkedinJob: null,
};

function reducer(state: LiveState, action: Action): LiveState {
  switch (action.type) {
    case 'loaded': {
      // Keep anything the stream delivered while the snapshot was loading.
      const ids = new Set(action.events.map((e) => e.id));
      const newer = state.events.filter((e) => !ids.has(e.id));
      return {
        ...state,
        loaded: true,
        loadError: null,
        server: action.server,
        agents: state.agents.length ? state.agents : action.server.agents,
        run: action.server.run,
        lastRun: action.server.lastRun,
        events: [...newer, ...action.events].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, MAX_EVENTS),
        leads: { ...Object.fromEntries(action.leads.map((l) => [l.id, l])), ...state.leads },
        drafts: { ...Object.fromEntries(action.drafts.map((d) => [d.id, d])), ...state.drafts },
        stats: action.stats,
        linkedinJob: state.linkedinJob ?? action.server.linkedin?.job ?? null,
      };
    }
    case 'loadError':
      return { ...state, loadError: action.error };
    case 'connection':
      return { ...state, connection: action.value };
    case 'hello':
      return { ...state, agents: action.agents, run: action.run };
    case 'event':
      if (state.events.some((e) => e.id === action.event.id)) return state;
      return { ...state, events: [action.event, ...state.events].slice(0, MAX_EVENTS) };
    case 'agent': {
      const exists = state.agents.some((a) => a.key === action.agent.key);
      return {
        ...state,
        agents: exists ? state.agents.map((a) => (a.key === action.agent.key ? action.agent : a)) : [...state.agents, action.agent],
      };
    }
    case 'run':
      return action.run.active === false
        ? { ...state, run: null, lastRun: action.run }
        : { ...state, run: action.run };
    case 'lead':
      return { ...state, leads: { ...state.leads, [action.lead.id]: action.lead } };
    case 'draft': {
      const streaming = { ...state.streaming };
      if (action.draft.status !== 'GENERATING') delete streaming[action.draft.id];
      const previous = state.drafts[action.draft.id];
      return { ...state, streaming, drafts: { ...state.drafts, [action.draft.id]: { ...previous, ...action.draft, lead: action.draft.lead ?? previous?.lead } } };
    }
    case 'token':
      return {
        ...state,
        streaming: { ...state.streaming, [action.draftId]: action.reset ? '' : (state.streaming[action.draftId] ?? '') + action.token },
      };
    case 'stats':
      return { ...state, stats: action.stats };
    case 'server':
      return { ...state, server: action.server };
    case 'linkedin':
      return { ...state, linkedinJob: action.job };
  }
}

export function useLive() {
  const [state, dispatch] = useReducer(reducer, initial);
  const statsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshStats = useCallback(() => {
    if (statsTimer.current) clearTimeout(statsTimer.current);
    statsTimer.current = setTimeout(() => {
      api<Stats>('/api/stats')
        .then((stats) => dispatch({ type: 'stats', stats }))
        .catch(() => undefined);
    }, 600);
  }, []);

  const load = useCallback(async () => {
    try {
      const [server, events, leads, drafts, stats] = await Promise.all([
        api<ServerState>('/api/state'),
        api<AgentEvent[]>('/api/events?limit=300'),
        api<Lead[]>('/api/leads?limit=1000'),
        api<Draft[]>('/api/drafts'),
        api<Stats>('/api/stats'),
      ]);
      dispatch({ type: 'loaded', server, events, leads, drafts, stats });
    } catch (error) {
      dispatch({ type: 'loadError', error: error instanceof Error ? error.message : String(error) });
    }
  }, []);

  const refreshServer = useCallback(() => {
    api<ServerState>('/api/state')
      .then((server) => dispatch({ type: 'server', server }))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void load();
    const source = new EventSource(`${API_URL}/api/stream`, { withCredentials: true });
    let everOpened = false;
    const on = <T,>(name: string, handler: (data: T) => void) =>
      source.addEventListener(name, (e) => handler(JSON.parse((e as MessageEvent<string>).data) as T));

    source.onopen = () => {
      if (everOpened) void load(); // catch up on leads/drafts after a reconnect
      everOpened = true;
      dispatch({ type: 'connection', value: 'open' });
    };
    source.onerror = () => {
      const closed = source.readyState === EventSource.CLOSED;
      dispatch({ type: 'connection', value: closed ? 'offline' : 'reconnecting' });
      // The stream refuses a signed-out browser; find out whether that is why it closed.
      if (closed) auth.me().catch((e) => e instanceof ApiError && e.status === 401 && redirectToLogin());
    };
    on<{ agents: AgentState[]; run: RunInfo | null }>('hello', (d) => dispatch({ type: 'hello', agents: d.agents, run: d.run }));
    on<AgentEvent>('event', (event) => {
      dispatch({ type: 'event', event });
      // WhatsApp switched on or off (here or in another tab): the review queue shows it.
      if (event.type === 'whatsapp_toggled' || event.type === 'strategy_applied' || event.type === 'strategy_cleared') refreshServer();
    });
    on<AgentState>('agent', (agent) => dispatch({ type: 'agent', agent }));
    on<RunInfo>('run', (run) => {
      dispatch({ type: 'run', run });
      if (run.active === false) refreshServer();
      refreshStats();
    });
    on<Lead>('lead', (lead) => {
      dispatch({ type: 'lead', lead });
      refreshStats();
    });
    on<LinkedInJob>('linkedin', (job) => {
      dispatch({ type: 'linkedin', job });
      if (!job.running) refreshStats();
    });
    on<Draft>('draft', (draft) => dispatch({ type: 'draft', draft }));
    on<{ draftId: string; token: string; reset?: boolean }>('token', (t) => dispatch({ type: 'token', draftId: t.draftId, token: t.token, reset: t.reset }));

    return () => {
      source.close();
      if (statsTimer.current) clearTimeout(statsTimer.current);
    };
  }, [load, refreshServer, refreshStats]);

  return { state, reload: load, refreshStats, refreshServer };
}
