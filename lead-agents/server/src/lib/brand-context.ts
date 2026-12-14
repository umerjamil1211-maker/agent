import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The brand a piece of work belongs to. A run executes inside `withBrand`, so every agent update,
 * event and stream message it produces (however deep in the call stack) is tagged with its brand
 * without passing the id through every function. Runs of different brands work at the same time.
 */
const storage = new AsyncLocalStorage<{ brandId: string }>();

/** The brand everything belonged to before brands existed. */
export const DEFAULT_BRAND_ID = 'brand_macwill';

export function withBrand<T>(brandId: string, fn: () => T): T {
  return storage.run({ brandId }, fn);
}

/** The brand of the work running now, or null outside any brand's work. */
export function currentBrandId(): string | null {
  return storage.getStore()?.brandId ?? null;
}
