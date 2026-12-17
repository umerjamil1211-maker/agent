import { describe, expect, it } from 'vitest';
import { SearchCreditsError, serperError } from '../src/lib/search.js';
import { isFatalError } from '../src/orchestrator/types.js';

describe('search account errors', () => {
  it('stops the run when Serper has no credits left, with a clear message', async () => {
    const error = await serperError(new Response(JSON.stringify({ message: 'Not enough credits', statusCode: 400 }), { status: 400 }));
    expect(error).toBeInstanceOf(SearchCreditsError);
    expect(error.message).toMatch(/credits are used up/);
    expect(isFatalError(error)).toBe(true);
  });

  it('keeps other Serper errors retryable and shows Serper’s words', async () => {
    const error = await serperError(new Response(JSON.stringify({ message: 'Query too long' }), { status: 400 }));
    expect(error.message).toBe('Serper search failed: HTTP 400 (Query too long)');
    expect(isFatalError(error)).toBe(false);
    expect(isFatalError(await serperError(new Response('', { status: 403 })))).toBe(true);
  });
});
