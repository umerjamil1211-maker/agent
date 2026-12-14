import { sleep } from '../lib/util.js';
import type { RunControl } from './control.js';

/**
 * The run's lead target: stop once `goal` leads have been qualified (each with a published email or phone).
 * Authors handed to the analyst but not yet qualified are "in flight", so the researcher does not
 * overshoot the target while the later agents are still working.
 */
export class LeadTarget {
  accepted = 0;
  private inFlight = new Set<string>();

  constructor(
    readonly goal: number,
    private readonly onChange: (accepted: number) => void = () => undefined,
  ) {}

  get reached(): boolean {
    return this.accepted >= this.goal;
  }

  /** An author with at least one contact was handed to the analyst. */
  start(key: string): void {
    this.inFlight.add(key);
  }

  /** The later agents are done with this author; `counted` when it became a qualified lead. */
  settle(key: string, counted: boolean): void {
    if (!this.inFlight.delete(key)) return;
    if (counted) {
      this.accepted += 1;
      this.onChange(this.accepted);
    }
  }

  /**
   * Wait until another author is needed. Returns false once the target is reached.
   * While enough authors are in flight to meet the target, the researcher waits for their outcome.
   */
  async waitForRoom(control: RunControl): Promise<boolean> {
    // Every discovery loop passes through here before its next author, so a stop or pause takes effect at once.
    await control.checkpoint();
    while (!this.reached && this.accepted + this.inFlight.size >= this.goal) {
      await control.checkpoint();
      await sleep(400);
    }
    return !this.reached;
  }
}
