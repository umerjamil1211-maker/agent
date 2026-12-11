import { describe, expect, it } from 'vitest';
import { sleep, TaskPool } from '../src/lib/util.js';

describe('TaskPool', () => {
  it('runs at most `size` tasks at once and waits for all on drain', async () => {
    const pool = new TaskPool(3);
    let running = 0;
    let peak = 0;
    let done = 0;
    for (let i = 0; i < 8; i++) {
      await pool.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await sleep(20);
        running -= 1;
        done += 1;
      });
    }
    await pool.drain();
    expect(peak).toBe(3);
    expect(done).toBe(8);
  });

  it('rethrows the first task error', async () => {
    const pool = new TaskPool(2);
    await pool.run(async () => {
      throw new Error('fatal');
    });
    await expect(pool.drain()).rejects.toThrow('fatal');
  });
});
