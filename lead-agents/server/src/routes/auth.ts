import type { FastifyInstance, FastifyRequest, RawReplyDefaultExpression, RawRequestDefaultExpression, RawServerDefault } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import {
  LoginThrottle,
  MIN_PASSWORD_LENGTH,
  SESSION_COOKIE,
  clearedSessionCookie,
  createSession,
  destroySession,
  dummyPasswordHash,
  hashPassword,
  parseCookies,
  purgeExpiredSessions,
  readSession,
  sessionCookie,
  verifyPassword,
  type SessionUser,
} from '../lib/auth.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
    sessionId?: string;
  }
}

/** Routes anyone may call. Everything else needs a signed-in session. */
// The LinkedIn callback is a redirect from linkedin.com: it carries a signed state instead of a session.
const PUBLIC_ROUTES = new Set(['GET /api/health', 'POST /api/auth/login', 'GET /api/social/linkedin/callback', 'GET /api/marketing/meta/callback']);

/**
 * Header every state-changing request from the dashboard carries. A plain HTML form on another site
 * cannot set it, and a cross-site fetch that sets it needs a CORS preflight this API only answers for
 * the dashboard, so a signed-in browser cannot be made to act by another page.
 */
export const CLIENT_HEADER = 'x-requested-with';
const CLIENT_HEADER_VALUE = 'lead-agents';

const loginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(1).max(500),
  remember: z.boolean().default(false),
});

const passwordBody = z.object({
  current: z.string().min(1).max(500),
  next: z.string().min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters`).max(500),
});

const throttleByIp = new LoginThrottle(20, 15 * 60_000);
const throttleByEmail = new LoginThrottle(8, 15 * 60_000);

const isSecure = (request: FastifyRequest) => request.protocol === 'https';
const tokenOf = (request: FastifyRequest) => parseCookies(request.headers.cookie)[SESSION_COOKIE];

/** Create the first account from ADMIN_EMAIL / ADMIN_PASSWORD when nobody can sign in yet. */
export async function ensureAdminUser() {
  const users = await prisma.user.count();
  if (users > 0) return;
  if (!config.ADMIN_EMAIL || !config.ADMIN_PASSWORD) {
    logger.warn('no dashboard users yet: set ADMIN_EMAIL and ADMIN_PASSWORD in server/.env, or run `pnpm --filter @macwill/lead-server user:create`');
    return;
  }
  if (config.ADMIN_PASSWORD.length < MIN_PASSWORD_LENGTH) {
    logger.error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters: no user created`);
    return;
  }
  await prisma.user.create({ data: { email: config.ADMIN_EMAIL.toLowerCase(), name: 'Admin', passwordHash: await hashPassword(config.ADMIN_PASSWORD) } });
  logger.info({ email: config.ADMIN_EMAIL }, 'created the first dashboard user from ADMIN_EMAIL');
}

/**
 * Guards every route of the app (installed on the root instance, so it covers routes registered later)
 * and adds /api/auth/*.
 */
// The root instance carries the pino logger type; accept any logger so it can be passed in directly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RootInstance = FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, any>;

export async function installAuth(app: RootInstance) {
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return; // CORS preflight carries no cookie
    const path = request.url.split('?')[0] ?? '';

    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers[CLIENT_HEADER] !== CLIENT_HEADER_VALUE) {
      return reply.code(403).send({ error: 'Request blocked: missing client header' });
    }
    if (PUBLIC_ROUTES.has(`${request.method} ${path}`)) return;

    const session = await readSession(tokenOf(request));
    if (!session) {
      return reply.code(401).header('set-cookie', clearedSessionCookie(isSecure(request))).send({ error: 'Sign in to continue' });
    }
    request.user = session.user;
    request.sessionId = session.sessionId;
  });

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Enter your email and password' });
    const { email, password, remember } = parsed.data;

    const wait = Math.max(throttleByIp.retryAfter(request.ip), throttleByEmail.retryAfter(email));
    if (wait > 0) {
      const minutes = Math.ceil(wait / 60);
      return reply
        .code(429)
        .header('retry-after', String(wait))
        .send({ error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
    }

    const user = await prisma.user.findUnique({ where: { email } });
    const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyPasswordHash()));
    if (!user || !ok) {
      throttleByIp.fail(request.ip);
      throttleByEmail.fail(email);
      logger.warn({ email, ip: request.ip }, 'failed sign-in');
      return reply.code(401).send({ error: 'That email and password do not match an account.' });
    }

    throttleByIp.clear(request.ip);
    throttleByEmail.clear(email);
    const { token, expiresAt } = await createSession(user.id, {
      remember,
      days: config.SESSION_DAYS,
      hours: config.SESSION_HOURS,
      userAgent: request.headers['user-agent'],
      ip: request.ip,
    });
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    void purgeExpiredSessions().catch(() => undefined);
    logger.info({ email, ip: request.ip }, 'signed in');

    return reply
      .header('set-cookie', sessionCookie(token, { expires: remember ? expiresAt : undefined, secure: isSecure(request) }))
      .send({ user: { id: user.id, email: user.email, name: user.name }, expiresAt: expiresAt.toISOString() });
  });

  app.get('/api/auth/me', async (request) => ({ user: request.user }));

  app.post('/api/auth/logout', async (request, reply) => {
    await destroySession(tokenOf(request));
    return reply.header('set-cookie', clearedSessionCookie(isSecure(request))).send({ ok: true });
  });

  app.post('/api/auth/password', async (request, reply) => {
    const parsed = passwordBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid password' });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: request.user!.id } });
    if (!(await verifyPassword(parsed.data.current, user.passwordHash))) return reply.code(400).send({ error: 'Your current password is not correct' });
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(parsed.data.next) } });
    // Sign out every other browser that used the old password.
    await prisma.session.deleteMany({ where: { userId: user.id, id: { not: request.sessionId } } });
    return { ok: true };
  });
}
