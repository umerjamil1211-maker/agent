import { describe, expect, it } from 'vitest';
import { EnrichmentSession } from '../src/agents/researcher/enrich.js';
import { agentStates } from '../src/events/agents.js';
import { bus } from '../src/events/bus.js';
import { RunControl } from '../src/orchestrator/control.js';
import { needsPhone } from '../src/orchestrator/pipeline.js';
import type { Prospect, RunContext } from '../src/orchestrator/types.js';
import { WorkerPool } from '../src/orchestrator/workers.js';
import { sleep } from '../src/lib/util.js';

function prospect(over: Partial<Prospect> = {}): Prospect {
  return {
    key: 'k1',
    author: { name: 'Sara Alhammadi', institution: 'UAE University', institutionDomain: 'uaeu.ac.ae', country: 'AE', correspondingConfirmed: true },
    paper: { title: 'A paper', doi: '10.1/x' },
    sources: [],
    enrichAttempts: 1,
    ...over,
  } as unknown as Prospect;
}

function context(events: { agent: string; type: string; data?: Record<string, unknown> }[]): RunContext {
  return {
    runId: 'r1',
    demo: false,
    fatalError: null,
    control: new RunControl(),
    stats: {} as RunContext['stats'],
    emit: async (agent, type, _message, options = {}) => {
      events.push({ agent, type, data: options.data });
    },
  };
}

describe('WorkerPool (sub-agents)', () => {
  it('runs at most `size` sub-agents at once, each on its own named card', async () => {
    const pool = new WorkerPool('researcher', 3);
    const seen = new Set<string>();
    let running = 0;
    let peak = 0;
    for (let i = 0; i < 7; i++) {
      await pool.run(`Author ${i}`, 'start', async (worker) => {
        running += 1;
        peak = Math.max(peak, running);
        seen.add(worker);
        await sleep(15);
        running -= 1;
      });
    }
    await pool.drain();
    expect(peak).toBe(3);
    expect([...seen].sort()).toEqual(['researcher-1', 'researcher-2', 'researcher-3']);
    const researcher = agentStates().find((a) => a.key === 'researcher')!;
    expect(researcher.workers.map((w) => w.name)).toEqual(['Researcher 1', 'Researcher 2', 'Researcher 3']);
    expect(researcher.workers.reduce((n, w) => n + w.done, 0)).toBe(7);
    expect(researcher.workers.every((w) => w.status === 'idle')).toBe(true);
  });

  it('streams the phone hunter as its own agent', () => {
    expect(agentStates().map((a) => a.key)).toEqual(['linkedin', 'scout', 'researcher', 'phone', 'analyst', 'qualifier', 'outreach']);
  });
});

describe('phone search is mandatory', () => {
  it('sends an author with only an email (or a switchboard number) to the Phone hunter', () => {
    expect(needsPhone(prospect())).toBe(true);
    expect(needsPhone(prospect({ phone: { value: '+97137135000', isGeneric: true } as Prospect['phone'] }))).toBe(true);
    expect(needsPhone(prospect({ phone: { value: '+971501234567', isGeneric: false } as Prospect['phone'] }))).toBe(false);
  });

  it('the Phone hunter may not finish before trying the phone sources', async () => {
    const events: { agent: string; type: string; data?: Record<string, unknown> }[] = [];
    const p = prospect({ email: { value: 'sara@uaeu.ac.ae', isGeneric: false } as Prospect['email'] });
    const session = new EnrichmentSession(p, context(events), 'phone', 'phone-2');
    const first = (await session.run('finish', JSON.stringify({ summary: 'nothing' }))) as { ok: boolean; error?: string };
    expect(first.ok).toBe(false);
    expect(first.error).toContain('get_clinical_trials_contacts');
    expect(session.finished).toBe(false);
    // Its steps are tagged with the sub-agent, so they show on that worker's card.
    expect(events.at(-1)).toMatchObject({ agent: 'phone', type: 'phone_hunt', data: { worker: 'phone-2' } });
    // Non-phone sources are refused.
    const orcid = (await session.run('get_orcid_public', JSON.stringify({ orcid: '0000-0000-0000-0000' }))) as { ok: boolean };
    expect(orcid.ok).toBe(false);
  });

  it('the researcher hands an author with an email on instead of hunting the phone itself', async () => {
    const withEmail = new EnrichmentSession(prospect({ email: { value: 'sara@uaeu.ac.ae', isGeneric: false } as Prospect['email'] }), context([]), 'contact');
    expect(withEmail.handoffReady()).toBe(true);
    expect(withEmail.phoneNudge()).toBeNull();
    // No email at all: the phone is the only way in, so the researcher must hunt it.
    const noEmail = new EnrichmentSession(prospect(), context([]), 'contact');
    expect(noEmail.handoffReady()).toBe(false);
    expect(noEmail.phoneNudge()).toContain('get_clinical_trials_contacts');
  });
});

bus.removeAllListeners();
