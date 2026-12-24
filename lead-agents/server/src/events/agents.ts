import { currentBrandId, DEFAULT_BRAND_ID } from '../lib/brand-context.js';
import { bus, type AgentKey, type EventLevel } from './bus.js';

export type AgentStatus = 'idle' | 'running' | 'waiting' | 'error';

export interface Assignment {
  id: string;
  label: string;
}

/** One action of a sub-agent, as shown on its live card. */
export interface WorkerStep {
  at: string;
  kind: string;
  text: string;
  level: EventLevel;
}

/** A sub-agent: one of several parallel workers of an agent (Researcher 1, Phone hunter 2 ...). */
export interface WorkerState {
  id: string;
  name: string;
  status: 'idle' | 'working';
  /** The author (or lead) it works on now. */
  label: string | null;
  /** Its latest action, e.g. “Web search: …”. */
  task: string | null;
  startedAt: string | null;
  /** Newest first, at most MAX_STEPS. */
  steps: WorkerStep[];
  /** Contacts found for the current item. */
  found: { emails: number; phones: number };
  /** Items finished by this worker in this run. */
  done: number;
}

export interface AgentState {
  key: AgentKey;
  name: string;
  role: string;
  status: AgentStatus;
  currentTask: string | null;
  /** The item being worked on now, if any. */
  active: Assignment | null;
  /** Items handed to this agent and not yet picked up. */
  queued: Assignment[];
  processed: number;
  errors: number;
  lastError: string | null;
  /** Parallel sub-agents of this agent (empty for single-worker agents). */
  workers: WorkerState[];
  updatedAt: string;
}

const DEFINITIONS: Record<AgentKey, { name: string; role: string; worker: string }> = {
  linkedin: { name: 'LinkedIn agent', role: 'Finds authors in your niche on LinkedIn and matches every lead to a public LinkedIn profile', worker: 'LinkedIn' },
  scout: { name: 'Lead scout', role: 'Searches every lead source in parallel and turns contacts printed in the records into instant leads', worker: 'Scout' },
  researcher: { name: 'Lead researcher', role: 'Finds the published email and phone of every lead the scout could not contact', worker: 'Researcher' },
  phone: { name: 'Phone & email hunter', role: 'Searches the web, registries and directory pages for the phone (and a business’s email) of every lead that lacks one', worker: 'Phone & email hunter' },
  analyst: { name: 'Research analyst', role: 'Checks the evidence and matches the brand’s services to each lead', worker: 'Analyst' },
  qualifier: { name: 'CRM qualification', role: 'Removes duplicates and applies the qualification rules', worker: 'Qualifier' },
  outreach: { name: 'Outreach agent', role: 'Writes a personalised draft for human review', worker: 'Writer' },
};

export const AGENT_KEYS: AgentKey[] = ['linkedin', 'scout', 'researcher', 'phone', 'analyst', 'qualifier', 'outreach'];

const MAX_STEPS = 6;

function initial(key: AgentKey): AgentState {
  const { worker: _worker, ...definition } = DEFINITIONS[key];
  return {
    key,
    ...definition,
    status: 'idle',
    currentTask: null,
    active: null,
    queued: [],
    processed: 0,
    errors: 0,
    lastError: null,
    workers: [],
    updatedAt: new Date().toISOString(),
  };
}

/** Every brand has its own agent team: brand id -> agent -> state. */
const teams = new Map<string, Map<AgentKey, AgentState>>();

/** The team of the brand whose work is running now (the default brand outside any run). */
function brandNow(): string {
  return currentBrandId() ?? DEFAULT_BRAND_ID;
}

function team(brandId: string): Map<AgentKey, AgentState> {
  let states = teams.get(brandId);
  if (!states) {
    states = new Map(AGENT_KEYS.map((k) => [k, initial(k)]));
    teams.set(brandId, states);
  }
  return states;
}

export function agentStates(brandId: string = brandNow()): AgentState[] {
  const states = team(brandId);
  return AGENT_KEYS.map((k) => states.get(k)!);
}

function publishAgent(brandId: string, state: AgentState) {
  bus.publish({ kind: 'agent', payload: { ...state, brandId }, brandId });
}

export function updateAgent(key: AgentKey, patch: Partial<Omit<AgentState, 'key' | 'name' | 'role'>>): void {
  const brandId = brandNow();
  const states = team(brandId);
  const next: AgentState = { ...states.get(key)!, ...patch, updatedAt: new Date().toISOString() };
  states.set(key, next);
  const timer = pending.get(`${brandId}:${key}`);
  if (timer) clearTimeout(timer);
  pending.delete(`${brandId}:${key}`);
  publishAgent(brandId, next);
}

// Sub-agent steps arrive in bursts (several per second across workers): publish each agent at most
// every PUBLISH_MS, always with its latest state.
const PUBLISH_MS = 120;
const pending = new Map<string, ReturnType<typeof setTimeout>>();

function publishSoon(brandId: string, key: AgentKey) {
  const id = `${brandId}:${key}`;
  if (pending.has(id)) return;
  pending.set(
    id,
    setTimeout(() => {
      pending.delete(id);
      publishAgent(brandId, team(brandId).get(key)!);
    }, PUBLISH_MS),
  );
}

function patchWorker(key: AgentKey, id: string, patch: (w: WorkerState) => WorkerState, immediate = false) {
  const brandId = brandNow();
  const states = team(brandId);
  const state = states.get(key)!;
  const index = state.workers.findIndex((w) => w.id === id);
  if (index < 0) return;
  const workers = state.workers.slice();
  workers[index] = patch(workers[index]!);
  states.set(key, { ...state, workers, updatedAt: new Date().toISOString() });
  if (immediate) {
    const timer = pending.get(`${brandId}:${key}`);
    if (timer) clearTimeout(timer);
    pending.delete(`${brandId}:${key}`);
    publishAgent(brandId, states.get(key)!);
  } else publishSoon(brandId, key);
}

/** Give an agent `count` idle sub-agents for this run. */
export function configureWorkers(key: AgentKey, count: number): void {
  const prefix = DEFINITIONS[key].worker;
  const workers: WorkerState[] = Array.from({ length: count }, (_, i) => ({
    id: `${key}-${i + 1}`,
    name: `${prefix} ${i + 1}`,
    status: 'idle',
    label: null,
    task: null,
    startedAt: null,
    steps: [],
    found: { emails: 0, phones: 0 },
    done: 0,
  }));
  updateAgent(key, { workers });
}

export function workerStart(key: AgentKey, id: string, label: string, task: string): void {
  patchWorker(
    key,
    id,
    (w) => ({ ...w, status: 'working', label, task, startedAt: new Date().toISOString(), steps: [], found: { emails: 0, phones: 0 } }),
    true,
  );
}

export function workerStep(key: AgentKey, id: string, kind: string, text: string, level: EventLevel = 'info'): void {
  patchWorker(key, id, (w) => ({
    ...w,
    task: text,
    steps: [{ at: new Date().toISOString(), kind, text, level }, ...w.steps].slice(0, MAX_STEPS),
    found: {
      emails: w.found.emails + (kind === 'email_found' ? 1 : 0),
      phones: w.found.phones + (kind === 'phone_found' ? 1 : 0),
    },
  }));
}

export function workerEnd(key: AgentKey, id: string): void {
  patchWorker(key, id, (w) => ({ ...w, status: 'idle', task: null, done: w.done + 1 }), true);
}

/** Counters are per run: reset every agent when a run starts. */
export function resetAgents(status: AgentStatus = 'waiting'): void {
  const brandId = brandNow();
  const states = team(brandId);
  for (const key of AGENT_KEYS) {
    states.set(key, { ...initial(key), status });
    publishAgent(brandId, states.get(key)!);
  }
}

export function setAllAgents(status: AgentStatus, currentTask: string | null = null): void {
  const states = team(brandNow());
  for (const key of AGENT_KEYS) {
    const state = states.get(key)!;
    // An agent in error keeps showing the error until the next run.
    if (state.status === 'error' && status !== 'idle') continue;
    updateAgent(key, { status, currentTask: currentTask ?? (status === 'idle' ? null : state.currentTask) });
  }
}

/** When a run ends: every sub-agent goes idle (their finished counts stay visible). */
export function idleWorkers(): void {
  const states = team(brandNow());
  for (const key of AGENT_KEYS) {
    const state = states.get(key)!;
    if (!state.workers.some((w) => w.status === 'working')) continue;
    updateAgent(key, { workers: state.workers.map((w) => ({ ...w, status: 'idle', task: null })) });
  }
}
