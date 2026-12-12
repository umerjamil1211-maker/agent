import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { prisma } from './db.js';

/** Name of the HttpOnly cookie that carries the session token. The dashboard middleware reads it too. */
export const SESSION_COOKIE = 'mw_session';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;
export const MIN_PASSWORD_LENGTH = 10;

function scrypt(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password, salt, keylen, { ...options, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, SCRYPT.keylen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const key = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

// Compared against when the email is unknown, so a wrong email and a wrong password take as long.
let dummyHash: Promise<string> | null = null;
export function dummyPasswordHash() {
  dummyHash ??= hashPassword(randomBytes(24).toString('hex'));
  return dummyHash;
}

const tokenId = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(userId: string, opts: { remember: boolean; days: number; hours: number; userAgent?: string; ip?: string }) {
  const token = randomBytes(32).toString('base64url');
  const ttlMs = opts.remember ? opts.days * 86_400_000 : opts.hours * 3_600_000;
  const expiresAt = new Date(Date.now() + ttlMs);
  await prisma.session.create({
    data: { id: tokenId(token), userId, expiresAt, userAgent: opts.userAgent?.slice(0, 300), ip: opts.ip },
  });
  return { token, expiresAt };
}

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
}

// lastSeenAt is written at most once a minute per session, not on every request.
const touched = new Map<string, number>();

export async function readSession(token: string | undefined): Promise<{ sessionId: string; user: SessionUser } | null> {
  if (!token || token.length > 128) return null;
  const id = tokenId(token);
  const session = await prisma.session.findUnique({ where: { id }, include: { user: { select: { id: true, email: true, name: true } } } });
  if (!session) return null;
  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id } }).catch(() => undefined);
    return null;
  }
  const last = touched.get(id) ?? 0;
  if (Date.now() - last > 60_000) {
    touched.set(id, Date.now());
    void prisma.session.update({ where: { id }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
  }
  return { sessionId: id, user: session.user };
}

export async function destroySession(token: string | undefined) {
  if (!token) return;
  const id = tokenId(token);
  touched.delete(id);
  await prisma.session.deleteMany({ where: { id } });
}

export async function purgeExpiredSessions() {
  await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      /* malformed value: ignore */
    }
  }
  return out;
}

export function sessionCookie(token: string, opts: { expires?: Date; secure: boolean }) {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    opts.secure ? 'Secure' : '',
    opts.expires ? `Expires=${opts.expires.toUTCString()}` : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function clearedSessionCookie(secure: boolean) {
  return [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', secure ? 'Secure' : '', 'Max-Age=0'].filter(Boolean).join('; ');
}

/** Failed sign-ins per IP and per email; blocks for the rest of the window once the limit is hit. */
export class LoginThrottle {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Seconds until the key may try again, or 0 when it may try now. */
  retryAfter(key: string): number {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= Date.now()) return 0;
    return entry.count >= this.limit ? Math.ceil((entry.resetAt - Date.now()) / 1000) : 0;
  }

  fail(key: string) {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
    else entry.count += 1;
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }

  clear(key: string) {
    this.hits.delete(key);
  }
}
