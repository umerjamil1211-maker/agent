import { load } from 'cheerio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { findLogo, findLogos, firstWorkingImage } from '../src/agents/strategist.js';
import { withBrand } from '../src/lib/brand-context.js';
import { extractJson, FairGate, gatedFetch, readStructured } from '../src/lib/llm.js';
import { emailHtml } from '../src/lib/mailer.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('FairGate', () => {
  it('keeps at most `limit` calls in flight', async () => {
    const gate = new FairGate(2);
    const a = await gate.acquire('x');
    await gate.acquire('x');
    let third = false;
    void gate.acquire('x').then(() => (third = true));
    await tick();
    expect(third).toBe(false);
    expect(gate.stats()).toMatchObject({ active: 2, waiting: 1 });
    a();
    await tick();
    expect(third).toBe(true);
  });

  it('serves waiting brands in turn, so a busy brand cannot starve another', async () => {
    const gate = new FairGate(1);
    const first = await gate.acquire('busy');
    const order: string[] = [];
    const releases: (() => void)[] = [];
    const wait = (key: string) => gate.acquire(key).then((release) => (order.push(key), releases.push(release)));
    void wait('busy');
    void wait('busy');
    void wait('busy');
    void wait('quiet');
    first();
    for (let i = 0; i < 4; i++) {
      await tick();
      releases.shift()?.();
    }
    await tick();
    expect(order).toEqual(['busy', 'quiet', 'busy', 'busy']);
  });

  it('ignores a second release of the same slot', async () => {
    const gate = new FairGate(1);
    const release = await gate.acquire('x');
    release();
    release();
    expect(gate.stats().active).toBe(0);
  });
});

describe('gatedFetch', () => {
  it('holds the slot until a streamed reply is read to the end', async () => {
    const gate = new FairGate(1);
    const base = (async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: 1\n\n'));
            c.enqueue(new TextEncoder().encode('data: 2\n\n'));
            c.close();
          },
        }),
      )) as unknown as typeof fetch;
    const f = gatedFetch(5_000, gate, base);
    const response = await withBrand('brand_a', () => f('http://model/v1/chat/completions'));
    expect(gate.stats()).toMatchObject({ active: 1, byBrand: { brand_a: { active: 1, waiting: 0 } } });
    expect(await response.text()).toBe('data: 1\n\ndata: 2\n\n');
    expect(gate.stats().active).toBe(0);
  });

  it('frees the slot when the request fails', async () => {
    const gate = new FairGate(1);
    const f = gatedFetch(5_000, gate, (async () => {
      throw new Error('connection reset');
    }) as unknown as typeof fetch);
    await expect(f('http://model')).rejects.toThrow('connection reset');
    expect(gate.stats().active).toBe(0);
  });

  it('starts the time limit only once the call leaves the queue, and cuts a call past it', async () => {
    const gate = new FairGate(1);
    const hang = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const f = gatedFetch(50, gate, hang);
    const started = Date.now();
    await expect(f('http://model')).rejects.toThrow(/took over/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(gate.stats().active).toBe(0);
  });
});

describe('structured replies', () => {
  const schema = z.object({ leads: z.array(z.object({ company: z.string(), fit: z.number() })) });

  it('reads JSON wrapped in thinking, code fences or chatter', () => {
    expect(extractJson('<think>hmm</think>```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here you go: {"a":2} hope it helps')).toEqual({ a: 2 });
    expect(() => extractJson('no json here')).toThrow();
  });

  it('accepts a reply that fits the schema', () => {
    const result = readStructured(schema, '{"leads":[{"company":"Acme","fit":80}]}');
    expect(result).toEqual({ ok: true, value: { leads: [{ company: 'Acme', fit: 80 }] } });
  });

  it('names what is wrong, so the model can repair it', () => {
    const broken = readStructured(schema, '{"leads":[{"company":"Acme"}]}');
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.reason).toMatch(/leads\.0\.fit/);
    const cut = readStructured(schema, '{"leads":[{"company":"Ac');
    expect(cut.ok).toBe(false);
  });
});

describe('brand logo', () => {
  it('prefers the schema.org logo', () => {
    const $ = load(
      '<script type="application/ld+json">{"@type":"Organization","logo":{"@type":"ImageObject","url":"https:\\/\\/acme.com\\/img\\/logo.png"}}</script><header><img src="/other-logo.png"></header>',
    );
    expect(findLogo($, 'https://acme.com/')).toBe('https://acme.com/img/logo.png');
  });

  it('finds the header logo and skips SVG and data URIs', () => {
    const $ = load('<header><img src="data:image/png;base64,xx" alt="logo"><img src="/a/brand-logo.svg"><a class="site-logo"><img src="/a/mark.webp"></a></header>');
    expect(findLogo($, 'https://acme.com/')).toBe('https://acme.com/a/mark.webp');
  });

  it('finds nothing when no image is marked as the logo', () => {
    expect(findLogo(load('<header><img src="/hero.jpg" alt="team"></header>'), 'https://acme.com/')).toBeUndefined();
  });

  it('puts the brand logo and name on top of its emails, or no logo', () => {
    expect(emailHtml('Hello', 'https://dg.ae/logo.png', 'Digital Gravity')).toContain('alt="Digital Gravity"');
    expect(emailHtml('Hello', null, 'Digital Gravity')).not.toContain('<img');
  });
});

describe('logo check', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists every candidate, best first', () => {
    const $ = load('<script type="application/ld+json">{"logo":"/gone-logo.webp"}</script><header><a class="logo"><img src="/dot.webp"><img src="/real-logo.png"></a></header>');
    expect(findLogos($, 'https://acme.com/')).toEqual(['https://acme.com/gone-logo.webp', 'https://acme.com/dot.webp', 'https://acme.com/real-logo.png']);
  });

  it('skips a missing image and a 1-pixel spacer', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('gone')) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
      if (url.includes('dot')) return new Response(new Uint8Array(44), { headers: { 'content-type': 'image/webp' } });
      return new Response(new Uint8Array(5000), { headers: { 'content-type': 'image/png' } });
    });
    expect(await firstWorkingImage(['https://acme.com/gone-logo.webp', 'https://acme.com/dot.webp', 'https://acme.com/real-logo.png'])).toBe('https://acme.com/real-logo.png');
  });
});
