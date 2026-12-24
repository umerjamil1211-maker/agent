import type { SmtpAccount } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BrandNotFound, getBrand, resolveBrandId } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { imapHostFor, verifyImap } from '../lib/email-inbox.js';
import { MAX_SMTP_ACCOUNTS, usageByAccount, verifyAccount } from '../lib/mailer.js';
import { encryptSecret } from '../lib/secret.js';
import { errorMessage } from '../lib/util.js';
import { brandsChanged } from './brands.js';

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
  /** Read this mailbox's inbox over IMAP with the same login. */
  readInbox: z.boolean().optional(),
  imapHost: z.string().trim().max(255).optional().nullable(),
  imapPort: z.number().int().min(1).max(65535).optional(),
});


/** The brand a request is for: ?brandId= or the body's brandId, else the first brand. */
async function brandOf(request: FastifyRequest): Promise<string> {
  const query = (request.query ?? {}) as { brandId?: unknown };
  const body = (request.body ?? {}) as { brandId?: unknown };
  return resolveBrandId(typeof query.brandId === 'string' ? query.brandId : typeof body.brandId === 'string' ? body.brandId : undefined);
}

class AccountNotFound extends Error {}

/** The brand an existing account belongs to, or 404. */
async function accountBrand(id: string): Promise<string> {
  const account = await prisma.smtpAccount.findUnique({ where: { id }, select: { brandId: true } });
  if (!account) throw new AccountNotFound('SMTP account not found');
  return account.brandId;
}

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
    readInbox: account.readInbox,
    imapHost: account.imapHost,
    imapHostUsed: imapHostFor(account),
    imapPort: account.imapPort,
    imapCheckedAt: account.imapCheckedAt?.toISOString() ?? null,
    imapError: account.imapError,
    state: !account.enabled ? 'disabled' : paused ? 'paused' : limitReached ? 'limit' : 'ready',
  };
}

async function listAccounts(brandId: string) {
  const [brand, accounts, usage] = await Promise.all([
    getBrand(brandId),
    prisma.smtpAccount.findMany({ where: { brandId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
    usageByAccount(brandId),
  ]);
  const items = accounts.map((a) => serialize(a, usage.get(a.id) ?? 0));
  return {
    brand: { id: brand.id, name: brand.name },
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
  if (error instanceof BrandNotFound || error instanceof AccountNotFound) return reply.code(404).send({ error: error.message });
  return reply.code(500).send({ error: errorMessage(error) });
}

const blankToNull = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

export async function smtpRoutes(app: FastifyInstance) {
  app.get('/api/smtp', async (request, reply) => {
    try {
      return await listAccounts(await brandOf(request));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/smtp', async (request, reply) => {
    try {
      const body = accountBody.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const count = await prisma.smtpAccount.count({ where: { brandId } });
      if (count >= MAX_SMTP_ACCOUNTS) return reply.code(409).send({ error: `A brand can have at most ${MAX_SMTP_ACCOUNTS} SMTP accounts` });
      const last = await prisma.smtpAccount.findFirst({ where: { brandId }, orderBy: { position: 'desc' }, select: { position: true } });
      await prisma.smtpAccount.create({
        data: {
          brandId,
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
          readInbox: body.readInbox ?? false,
          imapHost: blankToNull(body.imapHost),
          imapPort: body.imapPort ?? 993,
          position: (last?.position ?? -1) + 1,
        },
      });
      brandsChanged();
      return await listAccounts(brandId);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/smtp/:id', async (request, reply) => {
    try {
      const body = updateBody.parse(request.body ?? {});
      const { password, username, fromName, imapHost, readInbox, ...rest } = body;
      const brandId = await accountBrand(request.params.id);
      const before = await prisma.smtpAccount.findUnique({ where: { id: request.params.id }, select: { readInbox: true } });
      await prisma.smtpAccount.update({
        where: { id: request.params.id },
        data: {
          ...rest,
          ...(username !== undefined ? { username: blankToNull(username) } : {}),
          ...(fromName !== undefined ? { fromName: blankToNull(fromName) } : {}),
          ...(imapHost !== undefined ? { imapHost: blankToNull(imapHost) } : {}),
          ...(readInbox !== undefined ? { readInbox } : {}),
          // Switched on (again): start from what arrives now, not from where it stopped long ago.
          ...(readInbox && !before?.readInbox ? { imapLastUid: null, imapUidValidity: null, imapError: null } : {}),
          ...(imapHost !== undefined || rest.imapPort || password || username !== undefined ? { imapError: null } : {}),
          // An empty password field keeps the saved one.
          ...(password ? { passwordEnc: encryptSecret(password) } : {}),
          // Changing the connection settings gives the account a fresh start.
          ...(rest.host || rest.port || password || username !== undefined ? { lastError: null, lastErrorAt: null, pausedUntil: null } : {}),
        },
      });
      brandsChanged();
      return await listAccounts(brandId);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/smtp/reorder', async (request, reply) => {
    try {
      const { ids } = reorderBody.parse(request.body ?? {});
      const brandId = await brandOf(request);
      // Only the brand's own accounts are reordered.
      await prisma.$transaction(ids.map((id, position) => prisma.smtpAccount.updateMany({ where: { id, brandId }, data: { position } })));
      return await listAccounts(brandId);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/smtp/:id', async (request, reply) => {
    try {
      const brandId = await accountBrand(request.params.id);
      await prisma.smtpAccount.delete({ where: { id: request.params.id } });
      brandsChanged();
      return await listAccounts(brandId);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/smtp/:id/resume', async (request, reply) => {
    try {
      const brandId = await accountBrand(request.params.id);
      await prisma.smtpAccount.update({ where: { id: request.params.id }, data: { pausedUntil: null, lastError: null, lastErrorAt: null } });
      return await listAccounts(brandId);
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
      if (account.readInbox) {
        try {
          await verifyImap(account);
          await prisma.smtpAccount.update({ where: { id: account.id }, data: { imapError: null } });
        } catch (error) {
          const message = errorMessage(error).slice(0, 500);
          await prisma.smtpAccount.update({ where: { id: account.id }, data: { imapError: message } });
          return { ok: false, message: `Sending works, but reading the inbox failed: ${message}` };
        }
        return { ok: true, message: `Connected to ${account.host} (sending) and ${imapHostFor(account)} (inbox) and logged in` };
      }
      return { ok: true, message: `Connected to ${account.host} and logged in` };
    } catch (error) {
      const message = errorMessage(error).slice(0, 500);
      await prisma.smtpAccount.update({ where: { id: account.id }, data: { lastError: message, lastErrorAt: new Date() } });
      return { ok: false, message };
    }
  });
}
