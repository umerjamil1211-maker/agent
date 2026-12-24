import type { LinkedInSettings, SocialInteraction } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { draftSocialReply } from '../agents/social-replier.js';
import { config } from '../config.js';
import { bus } from '../events/bus.js';
import { BrandNotFound, getBrand, resolveBrandId } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { authorizeUrl, completeConnection, getLinkedInSettings, LinkedInError, linkedinConfigured, verifyState, wantedScopes } from '../lib/linkedin-api.js';
import { logger } from '../lib/logger.js';
import { MetaError } from '../lib/meta.js';
import { withinMessageWindow } from '../lib/meta-inbox.js';
import { errorMessage } from '../lib/util.js';
import { AccountBlocked, listAccounts, serializeAccount, usageToday } from '../lib/social-accounts.js';
import { moderateComment, sendReply, syncInbox } from '../orchestrator/social-inbox.js';

/**
 * Social accounts of one brand: the LinkedIn connection (OAuth) and the social inbox, where the
 * agent's reply drafts wait for the operator to send them.
 */

export const LINKEDIN_CALLBACK = '/api/social/linkedin/callback';

class Refused extends Error {}

async function brandOf(request: FastifyRequest): Promise<string> {
  const query = (request.query ?? {}) as { brandId?: unknown };
  const body = (request.body ?? {}) as { brandId?: unknown };
  const requested = typeof query.brandId === 'string' ? query.brandId : typeof body.brandId === 'string' ? body.brandId : undefined;
  return resolveBrandId(requested);
}

function fail(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (error instanceof Refused || error instanceof AccountBlocked) return reply.code(409).send({ error: error.message });
  if (error instanceof MetaError || error instanceof LinkedInError) return reply.code(502).send({ error: error.message });
  if (error instanceof BrandNotFound) return reply.code(404).send({ error: error.message });
  return reply.code(500).send({ error: errorMessage(error) });
}

export function dashboardUrl(): string {
  return (config.DASHBOARD_URL ?? config.CORS_ORIGIN.split(',')[0] ?? 'http://localhost:3000').trim().replace(/\/$/, '');
}

export function serializeLinkedIn(s: LinkedInSettings) {
  return {
    appConfigured: linkedinConfigured(),
    pagesEnabled: config.LINKEDIN_PAGES,
    redirectUrl: config.LINKEDIN_REDIRECT_URL,
    scopesWanted: wantedScopes(),
    connected: Boolean(s.accessTokenEnc && s.memberUrn),
    memberName: s.memberName,
    scopes: s.scopes,
    organizations: (Array.isArray(s.organizations) ? s.organizations : []) as { urn: string; name: string }[],
    organizationUrn: s.organizationUrn,
    organizationName: s.organizationName,
    expiresAt: s.expiresAt?.toISOString() ?? null,
    connectedAt: s.connectedAt?.toISOString() ?? null,
    lastError: s.lastError,
  };
}

export function serializeInteraction(i: SocialInteraction) {
  return {
    id: i.id,
    platform: i.platform,
    accountId: i.accountId,
    mailboxId: i.mailboxId,
    kind: i.kind,
    authorName: i.authorName,
    /** Email: the sender's address and the subject. */
    fromEmail: i.platform === 'email' ? i.authorId : null,
    subject: i.subject,
    text: i.text,
    context: i.context,
    receivedAt: i.receivedAt.toISOString(),
    intent: i.intent,
    isLead: i.isLead,
    summary: i.summary,
    replyText: i.replyText,
    status: i.status,
    error: i.error,
    sentAt: i.sentAt?.toISOString() ?? null,
    likedAt: i.likedAt?.toISOString() ?? null,
    hiddenAt: i.hiddenAt?.toISOString() ?? null,
    removedAt: i.removedAt?.toISOString() ?? null,
    // Meta refuses message replies after 24 hours: the dashboard says so instead of offering Send.
    canReply: i.kind !== 'message' || withinMessageWindow(i.receivedAt),
  };
}

const inboxQuery = z.object({ status: z.enum(['open', 'SENT', 'IGNORED', 'all']).default('open') });
const pagePick = z.object({ organizationUrn: z.string().trim().min(5).max(200) });
const itemPatch = z.object({ replyText: z.string().max(4000).optional(), status: z.enum(['IGNORED', 'DRAFTED']).optional() });
const actionBody = z.object({ action: z.enum(['like', 'hide', 'unhide', 'delete']) });
const accountPatch = z.object({
  enabled: z.boolean().optional(),
  dailyLimit: z.number().int().min(1).max(100).optional(),
  minGapMinutes: z.number().int().min(0).max(24 * 60).optional(),
});
const sendBody = z.object({ replyText: z.string().trim().min(1, 'Write a reply first').max(4000) });

async function loadItem(id: string, brandId: string) {
  const item = await prisma.socialInteraction.findFirst({ where: { id, brandId } });
  if (!item) throw new Refused('Not found');
  return item;
}

export async function socialRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------ LinkedIn connection
  app.get('/api/social/linkedin', async (request, reply) => {
    try {
      return serializeLinkedIn(await getLinkedInSettings(await brandOf(request)));
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The LinkedIn sign-in page to send the browser to. */
  app.post('/api/social/linkedin/connect', async (request, reply) => {
    try {
      return { url: authorizeUrl(await brandOf(request)) };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /**
   * LinkedIn sends the browser back here. Public (the signed state names the brand and proves this
   * server started the sign-in); it always ends on the dashboard with the outcome in the URL.
   */
  app.get<{ Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>(LINKEDIN_CALLBACK, async (request, reply) => {
    const back = (outcome: string, message?: string) =>
      reply.redirect(`${dashboardUrl()}/?linkedin=${outcome}${message ? `&message=${encodeURIComponent(message.slice(0, 300))}` : ''}#marketing`);
    const { code, state, error, error_description } = request.query;
    const brandId = state ? verifyState(state) : null;
    if (!brandId) return back('error', 'The sign-in link expired or was not started here: press Connect LinkedIn again');
    if (error || !code) return back('error', error_description ?? error ?? 'LinkedIn did not send a code');
    try {
      const saved = await completeConnection(brandId, code);
      const brand = await getBrand(brandId);
      await bus.event({ brandId, agent: 'system', type: 'linkedin_connected', level: 'success', message: `${brand.name}: LinkedIn connected as ${saved.memberName ?? 'the member'}${saved.organizationName ? ` with the page ${saved.organizationName}` : ''}` }).catch(() => undefined);
      return back('connected');
    } catch (e) {
      logger.warn({ err: errorMessage(e) }, 'linkedin connection failed');
      await prisma.linkedInSettings.update({ where: { id: brandId }, data: { lastError: errorMessage(e).slice(0, 500) } }).catch(() => undefined);
      return back('error', errorMessage(e));
    }
  });

  app.put('/api/social/linkedin', async (request, reply) => {
    try {
      const body = pagePick.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const s = await getLinkedInSettings(brandId);
      const page = serializeLinkedIn(s).organizations.find((o) => o.urn === body.organizationUrn);
      if (!page) throw new Refused('That page is not one this LinkedIn account administers');
      return serializeLinkedIn(await prisma.linkedInSettings.update({ where: { id: brandId }, data: { organizationUrn: page.urn, organizationName: page.name } }));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete('/api/social/linkedin', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      await getLinkedInSettings(brandId);
      const cleared = await prisma.linkedInSettings.update({
        where: { id: brandId },
        data: { accessTokenEnc: null, refreshTokenEnc: null, expiresAt: null, refreshExpiresAt: null, scopes: [], memberUrn: null, memberName: null, organizations: [], organizationUrn: null, organizationName: null, connectedAt: null, lastError: null },
      });
      return serializeLinkedIn(cleared);
    } catch (error) {
      return fail(reply, error);
    }
  });

  // ------------------------------------------------------------ inbox
  app.get('/api/social/inbox', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const { status } = inboxQuery.parse(request.query ?? {});
      const where =
        status === 'open' ? { brandId, status: { in: ['NEW', 'DRAFTED', 'FAILED'] } } : status === 'all' ? { brandId } : { brandId, status };
      const [items, open, leads, mailboxes] = await Promise.all([
        prisma.socialInteraction.findMany({ where, orderBy: { receivedAt: 'desc' }, take: 200 }),
        prisma.socialInteraction.count({ where: { brandId, status: { in: ['NEW', 'DRAFTED', 'FAILED'] } } }),
        prisma.socialInteraction.count({ where: { brandId, isLead: true, status: { in: ['NEW', 'DRAFTED', 'FAILED'] } } }),
        prisma.smtpAccount.findMany({ where: { brandId, readInbox: true }, select: { id: true, label: true, fromEmail: true } }),
      ]);
      return { items: items.map(serializeInteraction), open, leads, mailboxes, syncMinutes: config.INBOX_SYNC_MINUTES };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Check every connected network now and draft replies to what is new. */
  app.post('/api/social/inbox/sync', async (request, reply) => {
    try {
      return await syncInbox(await brandOf(request));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/social/inbox/:id', async (request, reply) => {
    try {
      const body = itemPatch.parse(request.body ?? {});
      const item = await loadItem(request.params.id, await brandOf(request));
      if (item.status === 'SENT') throw new Refused('Already answered');
      const saved = await prisma.socialInteraction.update({
        where: { id: item.id },
        data: { ...(body.replyText !== undefined ? { replyText: body.replyText } : {}), ...(body.status ? { status: body.status, error: null } : {}) },
      });
      return serializeInteraction(saved);
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The agent writes the reply again. */
  app.post<{ Params: { id: string } }>('/api/social/inbox/:id/redraft', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const item = await loadItem(request.params.id, brandId);
      if (item.status === 'SENT') throw new Refused('Already answered');
      const draft = await draftSocialReply(await getBrand(brandId), item);
      const saved = await prisma.socialInteraction.update({
        where: { id: item.id },
        data: { intent: draft.intent, isLead: draft.isLead, summary: draft.summary, replyText: draft.reply || item.replyText, status: 'DRAFTED', error: null },
      });
      return serializeInteraction(saved);
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The operator's action on a comment: like, hide, show again or delete, as the brand. */
  app.post<{ Params: { id: string } }>('/api/social/inbox/:id/action', async (request, reply) => {
    try {
      const { action } = actionBody.parse(request.body ?? {});
      const item = await loadItem(request.params.id, await brandOf(request));
      return serializeInteraction(await moderateComment(item, action));
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The operator's approval: send this reply now. */
  app.post<{ Params: { id: string } }>('/api/social/inbox/:id/send', async (request, reply) => {
    try {
      const body = sendBody.parse(request.body ?? {});
      const item = await loadItem(request.params.id, await brandOf(request));
      return serializeInteraction(await sendReply(item, body.replyText));
    } catch (error) {
      return fail(reply, error);
    }
  });

  // ------------------------------------------------------------ the brand's social accounts
  /** Every Page, Instagram account and LinkedIn page the brand's sign-ins can use, with today's usage. */
  app.get('/api/social/accounts', async (request, reply) => {
    try {
      return { accounts: await listAccounts(await brandOf(request)) };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Switch an account on or off for the brand, or change its daily limit and pause between actions. */
  app.patch<{ Params: { id: string } }>('/api/social/accounts/:id', async (request, reply) => {
    try {
      const body = accountPatch.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const account = await prisma.socialAccount.findFirst({ where: { id: request.params.id, brandId } });
      if (!account) throw new Refused('Account not found');
      const saved = await prisma.socialAccount.update({ where: { id: account.id }, data: body });
      return serializeAccount(saved, (await usageToday([saved.id])).get(saved.id) ?? 0);
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The operator fixed what paused the account (signed in again, waited out a limit): it may act again. */
  app.post<{ Params: { id: string } }>('/api/social/accounts/:id/resume', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const account = await prisma.socialAccount.findFirst({ where: { id: request.params.id, brandId } });
      if (!account) throw new Refused('Account not found');
      const saved = await prisma.socialAccount.update({ where: { id: account.id }, data: { health: 'ok', healthReason: null, pausedAt: null } });
      await bus.event({ brandId, agent: 'system', type: 'account_resumed', level: 'info', message: `Resumed ${saved.name}: it may post and reply again` }).catch(() => undefined);
      return serializeAccount(saved, (await usageToday([saved.id])).get(saved.id) ?? 0);
    } catch (error) {
      return fail(reply, error);
    }
  });
}
