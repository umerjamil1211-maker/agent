export class ProviderError extends Error {
  constructor(readonly provider: string, readonly status: number) { super(`${provider} request failed (${status})`); }
}

export class ProviderHttp {
  constructor(private readonly options: {
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    acquire?: (provider: string) => Promise<void>;
  } = {}) {}

  async json(provider: string, url: string): Promise<unknown> {
    const sleep = this.options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.options.acquire?.(provider);
      let response: Response;
      try {
        response = await (this.options.fetchImpl ?? fetch)(url, {
          signal: AbortSignal.timeout(15000), redirect: 'error', headers: { accept: 'application/json' },
        });
      } catch {
        if (attempt === 2) throw new ProviderError(provider, 0);
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
          const retry = Number(response.headers.get('retry-after'));
          await sleep(Math.min(30000, Math.max(1000 * 2 ** attempt, Number.isFinite(retry) ? retry * 1000 : 0)));
          continue;
        }
        throw new ProviderError(provider, response.status);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new ProviderError(provider, 502);
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 2_000_000) throw new ProviderError(provider, 413);
          chunks.push(value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
      } finally { await reader.cancel().catch(() => undefined); }
    }
    throw new ProviderError(provider, 503);
  }
}
