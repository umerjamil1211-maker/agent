export class StopSignal extends Error {
  constructor() {
    super('run stopped');
  }
}

/** Pause / resume / stop shared by every agent loop of one run. */
export class RunControl {
  paused = false;
  stopped = false;
  private waiters: (() => void)[] = [];
  private stopListeners: (() => void)[] = [];

  pause(): void {
    if (!this.stopped) this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.wake();
  }

  stop(): void {
    this.stopped = true;
    this.paused = false;
    this.wake();
    for (const listener of this.stopListeners.splice(0)) listener();
  }

  onStop(listener: () => void): void {
    if (this.stopped) listener();
    else this.stopListeners.push(listener);
  }

  private wake(): void {
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  /** Called between steps: throws when stopped, blocks while paused. */
  async checkpoint(): Promise<void> {
    if (this.stopped) throw new StopSignal();
    while (this.paused) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
      if (this.stopped) throw new StopSignal();
    }
  }

  /** Sleep that wakes early on stop. */
  async delay(ms: number): Promise<void> {
    if (this.stopped) throw new StopSignal();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.onStop(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    await this.checkpoint();
  }
}
