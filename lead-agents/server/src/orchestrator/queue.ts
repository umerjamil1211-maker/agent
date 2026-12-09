/** Minimal async FIFO used to hand prospects from one agent to the next. */
export class AsyncQueue<T> {
  private items: T[] = [];
  private takers: ((value: IteratorResult<T>) => void)[] = [];
  private closed = false;

  constructor(private readonly onChange?: (items: readonly T[]) => void) {}

  /** Returns false (and drops the item) once the queue is closed, e.g. after a stop. */
  push(item: T): boolean {
    if (this.closed) return false;
    const taker = this.takers.shift();
    if (taker) taker({ value: item, done: false });
    else this.items.push(item);
    this.onChange?.(this.items);
    return true;
  }

  /** No more items will arrive; consumers finish once drained. */
  close(): void {
    this.closed = true;
    for (const taker of this.takers.splice(0)) taker({ value: undefined as never, done: true });
  }

  get pending(): readonly T[] {
    return this.items;
  }

  next(): Promise<IteratorResult<T>> {
    const item = this.items.shift();
    if (item !== undefined) {
      this.onChange?.(this.items);
      return Promise.resolve({ value: item, done: false });
    }
    if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
    return new Promise((resolve) => this.takers.push(resolve));
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => this.next() };
  }
}
