import { configureWorkers, workerEnd, workerStart } from '../events/agents.js';
import type { AgentKey } from '../events/bus.js';
import { TaskPool } from '../lib/util.js';

/**
 * A pool of named sub-agents for one agent: at most `size` tasks run at once, each on its own
 * worker card (Researcher 1, Researcher 2 ...), which shows the item and its live steps.
 */
export class WorkerPool {
  private readonly pool: TaskPool;
  private readonly free: string[];

  constructor(
    private readonly agent: AgentKey,
    readonly size: number,
  ) {
    this.pool = new TaskPool(size);
    this.free = Array.from({ length: size }, (_, i) => `${agent}-${i + 1}`);
    configureWorkers(agent, size);
  }

  get active(): number {
    return this.pool.active;
  }

  /** Wait for a free sub-agent, then run `task` on it (without waiting for it to finish). */
  run(label: string, firstStep: string, task: (worker: string) => Promise<void>): Promise<void> {
    return this.pool.run(async () => {
      const worker = this.free.shift() ?? `${this.agent}-${this.size}`;
      workerStart(this.agent, worker, label, firstStep);
      try {
        await task(worker);
      } finally {
        workerEnd(this.agent, worker);
        this.free.push(worker);
        this.free.sort((a, b) => Number(a.split('-').pop()) - Number(b.split('-').pop()));
      }
    });
  }

  drain(): Promise<void> {
    return this.pool.drain();
  }
}
