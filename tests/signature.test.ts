import { describe, expect, it } from 'vitest';
import { sign, verifySignature } from '../src/lib/signature.js';

const secret = 'a-very-long-test-secret-value';
const rawBody = JSON.stringify({ eventId: 'evt_01' });

describe('verifySignature', () => {
  it('accepts a correctly signed body', () => {
    const timestamp = String(Date.now());
    const signature = sign(rawBody, timestamp, secret);

    expect(verifySignature({ rawBody, timestamp, signature, secret }).ok).toBe(true);
  });

  it('rejects a tampered body', () => {
    const timestamp = String(Date.now());
    const signature = sign(rawBody, timestamp, secret);

    const verdict = verifySignature({
      rawBody: JSON.stringify({ eventId: 'evt_02' }),
      timestamp,
      signature,
      secret,
    });

    expect(verdict).toEqual({ ok: false, reason: 'signature mismatch' });
  });

  it('accepts an epoch-seconds timestamp, which is what Laravel time() sends', () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(rawBody, timestamp, secret);

    expect(verifySignature({ rawBody, timestamp, signature, secret }).ok).toBe(true);
  });

  it('rejects a stale timestamp to stop replays', () => {
    const timestamp = String(Date.now() - 10 * 60 * 1000);
    const signature = sign(rawBody, timestamp, secret);

    const verdict = verifySignature({ rawBody, timestamp, signature, secret });

    expect(verdict).toEqual({ ok: false, reason: 'timestamp outside allowed window' });
  });

  it('rejects a stale epoch-seconds timestamp too', () => {
    const timestamp = String(Math.floor((Date.now() - 10 * 60 * 1000) / 1000));
    const signature = sign(rawBody, timestamp, secret);

    const verdict = verifySignature({ rawBody, timestamp, signature, secret });

    expect(verdict).toEqual({ ok: false, reason: 'timestamp outside allowed window' });
  });

  it('rejects missing headers', () => {
    const verdict = verifySignature({
      rawBody,
      timestamp: undefined,
      signature: undefined,
      secret,
    });

    expect(verdict).toEqual({ ok: false, reason: 'missing signature headers' });
  });
});
