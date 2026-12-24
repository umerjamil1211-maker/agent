import { describe, expect, it, vi } from 'vitest';

// The qualifier writes to the database: replace it with an in-memory one for this test.
vi.mock('../src/agents/qualifier.js', () => ({
  qualifyProspect: async (p: { key: string; author: { name: string } }) => ({
    id: p.key,
    name: p.author.name,
    status: 'QUALIFIED',
    email: `${p.key}@uni.example`,
    emailVerified: true,
    missingFields: [],
  }),
}));

const { runPipeline } = await import('../src/orchestrator/pipeline.js');
const { RunControl } = await import('../src/orchestrator/control.js');
const { sleep } = await import('../src/lib/util.js');
type Prospect = import('../src/orchestrator/types.js').Prospect;
type RunContext = import('../src/orchestrator/types.js').RunContext;

function prospect(i: number, withPhone: boolean): Prospect {
  return {
    key: `a${i}`,
    author: { name: `Author ${i}` },
    paper: { title: `Paper ${i}` },
    sources: [],
    email: { value: `a${i}@uni.example`, isGeneric: false },
    ...(withPhone ? { phone: { value: '+97150000000', isGeneric: false } } : {}),
  } as unknown as Prospect;
}

describe('pipeline with the Phone hunter', () => {
  it('sends only authors without a phone to the Phone hunter, in parallel, and loses no lead', async () => {
    const ctx: RunContext = {
      runId: 'r',
      demo: false,
      fatalError: null,
      control: new RunControl(),
      stats: { withPhone: 0, errors: 0 } as unknown as RunContext['stats'],
      emit: async () => {},
    };
    const hunted: string[] = [];
    const drafted: string[] = [];
    let hunting = 0;
    let peak = 0;
    await runPipeline(ctx, {
      phoneWorkers: 3,
      async research(_ctx, handOff) {
        for (let i = 0; i < 8; i++) handOff(prospect(i, i % 4 === 0));
      },
      async findPhone(p) {
        hunting += 1;
        peak = Math.max(peak, hunting);
        hunted.push(p.key);
        try {
          await sleep(20);
          // One hunt finds a number, one fails: either way the author goes on.
          if (p.key === 'a1') p.phone = { value: '+97150000001', isGeneric: false } as Prospect['phone'];
          if (p.key === 'a2') throw new Error('site down');
        } finally {
          hunting -= 1;
        }
      },
      async analyze() {
        return { relevantServices: ['article_promotion'], evidence: [], fitScore: 80, reasoning: 'ok' } as never;
      },
      async draft(lead) {
        drafted.push(lead.id);
      },
    });
    // a0 and a4 already had a phone.
    expect(hunted.sort()).toEqual(['a1', 'a2', 'a3', 'a5', 'a6', 'a7']);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
    expect(ctx.stats.withPhone).toBe(1);
    expect(drafted.sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
  });

  it('drops a business lead the hunter found no contact for, without counting it, and keeps the one it found', async () => {
    const { LeadTarget } = await import('../src/orchestrator/target.js');
    const target = new LeadTarget(5);
    const ctx: RunContext = {
      runId: 'r',
      demo: false,
      fatalError: null,
      control: new RunControl(),
      stats: { withPhone: 0, errors: 0, noContact: 0, rejected: 0 } as unknown as RunContext['stats'],
      emit: async () => {},
      target,
    } as unknown as RunContext;
    const analysed: string[] = [];
    const biz = (key: string) => ({ key, leadType: 'business', huntContact: true, author: { name: key, institution: key }, paper: { title: 't' }, sources: [] }) as unknown as Prospect;
    await runPipeline(ctx, {
      phoneWorkers: 2,
      async research(_ctx, handOff) {
        for (const k of ['found', 'nothing']) {
          target.start(k);
          handOff(biz(k));
        }
      },
      async findPhone(p) {
        if (p.key === 'found') p.phone = { value: '+97150000009', isGeneric: false } as Prospect['phone'];
      },
      async analyze(p) {
        analysed.push(p.key);
        return { relevantServices: ['x'], evidence: [], fitScore: 80, reasoning: 'ok' } as never;
      },
      async draft() {},
    });
    expect(analysed).toEqual(['found']);
    expect(ctx.stats.noContact).toBe(1);
    expect(target.pending).toBe(0);
    expect(target.accepted).toBe(1);
  });
});
