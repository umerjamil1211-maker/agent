import { bus, type AgentKey } from './bus.js';

export type AgentStatus = 'idle' | 'running' | 'waiting' | 'error';

export interface Assignment {
  id: string;
  label: string;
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
  updatedAt: string;
}

const DEFINITIONS: Record<AgentKey, { name: string; role: string }> = {
  linkedin: { name: 'LinkedIn agent', role: 'Finds authors in your niche on LinkedIn and matches every lead to a public LinkedIn profile' },
  researcher: { name: 'Lead researcher', role: 'Finds recent papers and the corresponding author’s published contact details' },
  analyst: { name: 'Research analyst', role: 'Checks the evidence and matches MacWill services to each author' },
  qualifier: { name: 'CRM qualification', role: 'Removes duplicates and applies the qualification rules' },
  outreach: { name: 'Outreach agent', role: 'Writes a personalised draft for human review' },
};

const AGENT_KEYS: AgentKey[] = ['linkedin', 'researcher', 'analyst', 'qualifier', 'outreach'];

function initial(key: AgentKey): AgentState {
  return {
    key,
    ...DEFINITIONS[key],
    status: 'idle',
    currentTask: null,
    active: null,
    queued: [],
    processed: 0,
    errors: 0,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

const states = new Map<AgentKey, AgentState>(AGENT_KEYS.map((k) => [k, initial(k)]));

export function agentStates(): AgentState[] {
  return AGENT_KEYS.map((k) => states.get(k)!);
}

export function updateAgent(key: AgentKey, patch: Partial<Omit<AgentState, 'key' | 'name' | 'role'>>): void {
  const next: AgentState = { ...states.get(key)!, ...patch, updatedAt: new Date().toISOString() };
  states.set(key, next);
  bus.publish({ kind: 'agent', payload: next });
}

/** Counters are per run: reset every agent when a run starts. */
export function resetAgents(status: AgentStatus = 'waiting'): void {
  for (const key of AGENT_KEYS) {
    states.set(key, { ...initial(key), status });
    bus.publish({ kind: 'agent', payload: states.get(key) });
  }
}

export function setAllAgents(status: AgentStatus, currentTask: string | null = null): void {
  for (const key of AGENT_KEYS) {
    const state = states.get(key)!;
    // An agent in error keeps showing the error until the next run.
    if (state.status === 'error' && status !== 'idle') continue;
    updateAgent(key, { status, currentTask: currentTask ?? (status === 'idle' ? null : state.currentTask) });
  }
}
