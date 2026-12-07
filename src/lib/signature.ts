import { createHmac, timingSafeEqual } from 'node:crypto';

// Reject replays: a captured request is only valid for a short window.
const MAX_SKEW_MS = 5 * 60 * 1000;

// Anything below 1e11 is epoch seconds (1973-2286); above it is epoch millis.
// Laravel's time() and JS Date.now() disagree by a factor of 1000, and either
// side may sign the header, so the window check normalises instead of guessing.
const EPOCH_SECONDS_CEILING = 100_000_000_000;

function toEpochMs(timestamp: number): number {
  return timestamp < EPOCH_SECONDS_CEILING ? timestamp * 1000 : timestamp;
}

export type SignatureVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Signs `<timestamp>.<rawBody>` so the body cannot be swapped after signing.
 * The Laravel developer must produce the same value.
 *
 * `timestamp` is sent verbatim in the header; seconds and milliseconds both
 * work, but the same form must appear in the header and in the signed string.
 */
export function sign(rawBody: string, timestamp: string, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export function verifySignature(params: {
  rawBody: string;
  timestamp: string | undefined;
  signature: string | undefined;
  secret: string;
  now?: number;
}): SignatureVerdict {
  const { rawBody, timestamp, signature, secret } = params;

  if (!timestamp || !signature) {
    return { ok: false, reason: 'missing signature headers' };
  }

  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt)) {
    return { ok: false, reason: 'invalid timestamp' };
  }

  const now = params.now ?? Date.now();
  if (Math.abs(now - toEpochMs(sentAt)) > MAX_SKEW_MS) {
    return { ok: false, reason: 'timestamp outside allowed window' };
  }

  const expected = Buffer.from(sign(rawBody, timestamp, secret), 'utf8');
  const received = Buffer.from(signature, 'utf8');

  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { ok: false, reason: 'signature mismatch' };
  }

  return { ok: true };
}
