import type { SmtpAccount } from '@prisma/client';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { MAX_SMTP_ACCOUNTS, usageByAccount, verifyAccount } from '../lib/mailer.js';
import { encryptSecret } from '../lib/secret.js';
import { errorMessage } from '../lib/util.js';

const accountBody = z.object({
  label: z.string().trim().min(1).max(80),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
  username: z.string().trim().max(255).optional().nullable(),
  password: z.string().max(500).optional().nullable(),
  fromEmail: z.email(),
  fromName: z.string().trim().max(120).optional().nullable(),
  dailyLimit: z.number().int().min(1).max(100_000),
  enabled: z.boolean().optional(),
});


const updateBody = accountBody.partial().extend({ position: z.number().int().min(0).max(1000).optional() });
const reorderBody = z.object({ ids: z.array(z.string()).max(MAX_SMTP_ACCOUNTS) });

function serialize(account: SmtpAccount, sentLast24h: number) {
  const now = new Date();
  const paused = Boolean(account.pausedUntil && account.pausedUntil > now);
  const limitReached = sentLast24h >= account.dailyLimit;
  return {
    id: account.id,
    label: account.label,
    host: account.host,
    port: account.port,
    secure: account.secure,
    username: account.username,
    hasPassword: Boolean(account.passwordEnc),
    fromEmail: account.fromEmail,
    fromName: account.fromName,
    dailyLimit: account.dailyLimit,
    enabled: account.enabled,
    position: account.position,
    pausedUntil: paused ? account.pausedUntil!.toISOString() : null,
    lastError: account.lastError,
    lastErrorAt: account.lastErrorAt?.toISOString() ?? null,
    lastUsedAt: account.lastUsedAt?.toISOString() ?? null,
    sentLast24h,
    remaining: Math.max(0, account.dailyLimit - sentLast24h),
    state: !account.enabled ? 'disabled' : paused ? 'paused' : limitReached ? 'limit' : 'ready',
  };
}

async function listAccounts() {
  const [accounts, usage] = await Promise.all([
    prisma.smtpAccount.findMany({ orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
    usageByAccount(),
  ]);
  const items = accounts.map((a) => serialize(a, usage.get(a.id) ?? 0));
  return {
    max: MAX_SMTP_ACCOUNTS,
    accounts: items,
    totals: {
      accounts: items.length,
      ready: items.filter((a) => a.state === 'ready').length,
      sentLast24h: items.reduce((n, a) => n + a.sentLast24h, 0),
      capacity: items.filter((a) => a.enabled).reduce((n, a) => n + a.dailyLimit, 0),
      remaining: items.filter((a) => a.state === 'ready').reduce((n, a) => n + a.remaining, 0),
    },
  };
}

function fail(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  return reply.code(500).send({ error: errorMessage(error) });
}

const blankToNull = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

export async function smtpRoutes(app: FastifyInstance) {
  app.get('/api/smtp', async () => listAccounts());

  app.post('/api/smtp', async (request, reply) => {
    try {
      const body = accountBody.parse(request.body ?? {});
      const count = await prisma.smtpAccount.count();
      if (count >= MAX_SMTP_ACCOUNTS) return reply.code(409).send({ error: `You can save at most ${MAX_SMTP_ACCOUNTS} SMTP accounts` });
      const last = await prisma.smtpAccount.findFirst({ orderBy: { position: 'desc' }, select: { position: true } });
      await prisma.smtpAccount.create({
        data: {
          label: body.label,
          host: body.host,
          port: body.port,
          secure: body.secure,
          username: blankToNull(body.username),
          passwordEnc: body.password ? encryptSecret(body.password) : null,
          fromEmail: body.fromEmail,
          fromName: blankToNull(body.fromName),
          dailyLimit: body.dailyLimit,
          enabled: body.enabled ?? true,
          position: (last?.position ?? -1) + 1,
        },
      });
      return await listAccounts();
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/smtp/:id', async (request, reply) => {
    try {
      const body = updateBody.parse(request.body ?? {});
      const { password, username, fromName, ...rest } = body;
      await prisma.smtpAccount.update({
        where: { id: request.params.id },
        data: {
          ...rest,
          ...(username !== undefined ? { username: blankToNull(username) } : {}),
          ...(fromName !== undefined ? { fromName: blankToNull(fromName) } : {}),
          // An empty password field keeps the saved one.
          ...(password ? { passwordEnc: encryptSecret(password) } : {}),
          // Changing the connection settings gives the account a fresh start.
          ...(rest.host || rest.port || password || username !== undefined ? { lastError: null, lastErrorAt: null, pausedUntil: null } : {}),
        },
      });
      return await listAccounts();
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/smtp/reorder', async (request, reply) => {
    try {
      const { ids } = reorderBody.parse(request.body ?? {});
      await prisma.$transaction(ids.map((id, position) => prisma.smtpAccount.update({ where: { id }, data: { position } })));
      return await listAccounts();
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/smtp/:id', async (request, reply) => {
    try {
      await prisma.smtpAccount.delete({ where: { id: request.params.id } });
      return await listAccounts();
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/smtp/:id/resume', async (request, reply) => {
    try {
      await prisma.smtpAccount.update({ where: { id: request.params.id }, data: { pausedUntil: null, lastError: null, lastErrorAt: null } });
      return await listAccounts();
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/smtp/:id/test', async (request, reply) => {
    const account = await prisma.smtpAccount.findUnique({ where: { id: request.params.id } });
    if (!account) return reply.code(404).send({ error: 'SMTP account not found' });
    try {
      await verifyAccount(account);
      await prisma.smtpAccount.update({ where: { id: account.id }, data: { lastError: null, lastErrorAt: null } });
      return { ok: true, message: `Connected to ${account.host} and logged in` };
    } catch (error) {
      const message = errorMessage(error).slice(0, 500);
      await prisma.smtpAccount.update({ where: { id: account.id }, data: { lastError: message, lastErrorAt: new Date() } });
      return { ok: false, message };
    }
  });
}
