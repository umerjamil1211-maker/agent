import type { Prisma } from '@prisma/client';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { checkBrandDraft, publishDraft } from '../agents/outreach.js';
import { BrandNotFound, getBrand, resolveBrandId } from '../lib/brands.js';
import { anyCountryName } from '../lib/regions.js';
import { config, liveReadiness } from '../config.js';
import { agentStates } from '../events/agents.js';
import { bus, serializeEvent } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { MailerError, mailerConfigured, sendEmail } from '../lib/mailer.js';
import { llmLoad } from '../lib/llm.js';
import { DRAFT_LEAD_SELECT, serializeDraft, serializeLead, serializeRun } from '../lib/serialize.js';
import { DEFAULT_TOPICS } from '../lib/services.js';
import { errorMessage } from '../lib/util.js';
import { TARGET_COUNTRIES } from '../lib/regions.js';
import { RunConfigError, RunConflictError, runManager } from '../orchestrator/run-manager.js';
import {
  LinkedInJobConflict,
  LinkedInNotConfigured,
  linkedinJobState,
  lookupLeadLinkedIn,
  startLinkedInBackfill,
  stopLinkedInBackfill,
} from '../agents/researcher/linkedin.js';
import { linkedinEnabled } from '../lib/linkedin.js';
import { getWhatsAppSettings, sendLeadWhatsApp, whatsappConfigured } from '../lib/whatsapp.js';
import { reportWhatsApp } from './whatsapp.js';
import { SOURCE_KEYS } from '../agents/researcher/discovery.js';
import { appliedStrategy } from '../agents/strategist.js';
import { SOURCE_CATALOG } from './sources.js';

const startBody = z.object({
  brandId: z.string().min(1).max(60).optional(),
  mode: z.enum(['live', 'demo']).optional(),
  topics: z.array(z.string().min(2).max(80)).max(10).optional(),
  queries: z.array(z.string().min(3).max(160)).max(20).optional(),
  countries: z.array(z.string().length(2)).max(30).optional(),
  maxLeads: z.number().int().min(1).max(100).optional(),
  sinceDays: z.number().int().min(7).max(365).optional(),
  source: z.enum(['papers', 'linkedin', 'web', 'social']).optional(),
  networks: z.array(z.enum(['instagram', 'facebook', 'x', 'tiktok', 'linkedin', 'reddit'])).max(6).optional(),
  find: z.enum(['posts', 'pages', 'both']).optional(),
  researchers: z.number().int().min(1).max(10).optional(),
  scouts: z.number().int().min(1).max(10).optional(),
  /** Web brands: sources to run after this one when it ends short of the target. */
  then: z.array(z.enum(['web', 'linkedin', 'social'])).max(3).optional(),
  phoneHunters: z.number().int().min(0).max(10).optional(),
  sources: z.array(z.enum(SOURCE_KEYS)).max(SOURCE_KEYS.length).optional(),
});

const approveBody = z.object({ whatsapp: z.boolean().optional() });
const brandBody = z.object({ brandId: z.string().min(1).max(60).optional() });
const brandQuery = z.object({ brandId: z.string().min(1).max(60).optional() });

const leadsQuery = z.object({
  brandId: z.string().min(1).max(60).optional(),
  status: z.enum(['NEW', 'NEEDS_CONTACT', 'QUALIFIED', 'REJECTED', 'CONTACTED']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

const eventsQuery = z.object({
  brandId: z.string().min(1).max(60).optional(),
  agent: z.enum(['linkedin', 'scout', 'researcher', 'phone', 'analyst', 'qualifier', 'outreach', 'system']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(300),
  before: z.string().regex(/^\d+$/).optional(),
});

const draftEdit = z.object({ subject: z.string().min(1).max(200), body: z.string().min(1).max(5000) });
const rejectBody = z.object({ note: z.string().max(500).optional() });
const linkedinBackfillBody = z.object({ brandId: z.string().min(1).max(60).optional(), recheck: z.boolean().default(false), limit: z.number().int().min(1).max(1000).default(200) });
const suppressBody = z.object({ reason: z.string().max(300).default('Do not contact'), scope: z.enum(['email', 'domain']).default('email') });

function fail(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (error instanceof RunConflictError) return reply.code(409).send({ error: error.message });
  if (error instanceof RunConfigError) return reply.code(400).send({ error: error.message });
  if (error instanceof LinkedInJobConflict) return reply.code(409).send({ error: error.message });
  if (error instanceof LinkedInNotConfigured) return reply.code(400).send({ error: error.message });
  if (error instanceof BrandNotFound) return reply.code(404).send({ error: error.message });
  return reply.code(500).send({ error: errorMessage(error) });
}

async function stats(brandId: string) {
  const lead = (where: Prisma.LeadWhereInput = {}): Prisma.LeadWhereInput => ({ brandId, ...where });
  const [byStatus, total, withEmail, withPhone, withBoth, verified, drafts, withLinkedIn, linkedinChecked] = await Promise.all([
    prisma.lead.groupBy({ by: ['status'], where: lead(), _count: { _all: true } }),
    prisma.lead.count({ where: lead() }),
    prisma.lead.count({ where: lead({ email: { not: null } }) }),
    prisma.lead.count({ where: lead({ phone: { not: null } }) }),
    prisma.lead.count({ where: lead({ email: { not: null }, phone: { not: null } }) }),
    prisma.lead.count({ where: lead({ emailVerified: true }) }),
    prisma.draft.groupBy({ by: ['status'], where: { lead: { brandId } }, _count: { _all: true } }),
    prisma.lead.count({ where: lead({ linkedinUrl: { not: null } }) }),
    prisma.lead.count({ where: lead({ linkedinCheckedAt: { not: null } }) }),
  ]);
  const pct = (n: number) => (total ? Math.round((n / total) * 1000) / 10 : 0);
  return {
    total,
    byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
    drafts: Object.fromEntries(drafts.map((d) => [d.status, d._count._all])),
    enrichment: { withEmail, withPhone, withBoth, verified, pctEmail: pct(withEmail), pctPhone: pct(withPhone), pctBoth: pct(withBoth) },
    linkedin: { withProfile: withLinkedIn, checked: linkedinChecked, pct: pct(withLinkedIn) },
  };
}

export async function apiRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => ({ ok: true }));

  /** How busy the model is: calls in flight and waiting, per brand, and broken replies repaired. */
  app.get('/api/llm', async () => llmLoad());

  app.get('/api/state', async (request, reply) => {
    try {
      const brandId = await resolveBrandId(brandQuery.parse(request.query).brandId);
      const brand = await getBrand(brandId);
      const readiness = liveReadiness();
      const lastRun = await prisma.run.findFirst({ where: { brandId }, orderBy: { startedAt: 'desc' } });
      const strategy = await appliedStrategy(brandId);
      const web = brand.engine === 'web';
      // The team's own country list wins over the markets the AI read off the website.
      const marketCountries = (brand.countries.length ? brand.countries : (strategy?.countries ?? [])).map((code) => ({ code, name: anyCountryName(code) ?? code }));
      const gulf = brand.countries.length ? TARGET_COUNTRIES.filter((c) => brand.countries.includes(c.code)) : [];
      const paperCountries = gulf.length ? gulf : TARGET_COUNTRIES;
      return {
        brand: { id: brand.id, name: brand.name, websiteUrl: brand.websiteUrl, engine: brand.engine, categoryId: brand.categoryId, categoryName: brand.categoryName, socials: brand.socials, webSearch: brand.webSearch, sourceLinks: brand.sourceLinks, linksOnly: brand.linksOnly, instructions: brand.instructions.brand.all ?? '' },
        agents: agentStates(brandId),
        run: runManager.current(brandId),
        activeRuns: runManager.all(),
        lastRun: lastRun ? serializeRun(lastRun) : null,
        live: readiness,
        mailer: await mailerConfigured(brandId),
        whatsapp: await getWhatsAppSettings(brandId).then((w) => ({ enabled: w.enabled, ready: w.enabled && whatsappConfigured(w) })),
        linkedin: { enabled: linkedinEnabled() && !web, job: linkedinJobState(), search: linkedinEnabled() },
        llm: llmLoad(),
        defaultMode: readiness.ready ? 'live' : 'demo',
        defaults: {
          topics: web ? [] : strategy?.topics.length ? strategy.topics : DEFAULT_TOPICS,
          queries: strategy?.queries ?? [],
          sources: web ? [] : strategy?.sources.length ? strategy.sources : SOURCE_KEYS,
          strategyApplied: Boolean(strategy),
          countries: web ? marketCountries : paperCountries,
          countriesLocked: brand.countries.length > 0,
          selectedCountries: web ? marketCountries.map((c) => c.code) : undefined,
          maxLeads: 20,
          sinceDays: 60,
          fitThreshold: config.FIT_THRESHOLD,
          team: { scouts: config.SCOUT_CONCURRENCY, researchers: config.RESEARCH_CONCURRENCY, phoneHunters: config.PHONE_CONCURRENCY, analysts: config.ANALYST_CONCURRENCY, writers: config.OUTREACH_CONCURRENCY },
        },
        services: Object.fromEntries(brand.services.map((s) => [s.key, s.name])),
        sourceCatalog: SOURCE_CATALOG,
      };
    } catch (error) {
      return fail(reply, error);
    }
  });

  // ---------------------------------------------------------------- runs
  app.post('/api/runs/start', async (request, reply) => {
    try {
      return await runManager.start(startBody.parse(request.body ?? {}));
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.post('/api/runs/pause', async (request, reply) => {
    try {
      return await runManager.pause(await resolveBrandId(brandBody.parse(request.body ?? {}).brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.post('/api/runs/resume', async (request, reply) => {
    try {
      return await runManager.resume(await resolveBrandId(brandBody.parse(request.body ?? {}).brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.post('/api/runs/stop', async (request, reply) => {
    try {
      return await runManager.stop(await resolveBrandId(brandBody.parse(request.body ?? {}).brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.get('/api/runs', async (request, reply) => {
    try {
      const brandId = await resolveBrandId(brandQuery.parse(request.query).brandId);
      return (await prisma.run.findMany({ where: { brandId }, orderBy: { startedAt: 'desc' }, take: 20 })).map(serializeRun);
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.get('/api/runs/active', async () => runManager.all());

  // ---------------------------------------------------------------- events
  app.get('/api/events', async (request, reply) => {
    try {
      const q = eventsQuery.parse(request.query);
      const brandId = await resolveBrandId(q.brandId);
      const rows = await prisma.agentEvent.findMany({
        where: {
          // The brand's own events, and settings events that concern every brand.
          OR: [{ brandId }, { brandId: null }],
          ...(q.agent ? { agent: q.agent } : {}),
          ...(q.before ? { id: { lt: BigInt(q.before) } } : {}),
        },
        orderBy: { id: 'desc' },
        take: q.limit,
      });
      return rows.map(serializeEvent);
    } catch (error) {
      return fail(reply, error);
    }
  });

  // ---------------------------------------------------------------- leads
  app.get('/api/leads', async (request, reply) => {
    try {
      const q = leadsQuery.parse(request.query);
      const brandId = await resolveBrandId(q.brandId);
      const rows = await prisma.lead.findMany({ where: { brandId, ...(q.status ? { status: q.status } : {}) }, orderBy: { updatedAt: 'desc' }, take: q.limit });
      return rows.map(serializeLead);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/leads/:id', async (request, reply) => {
    const lead = await prisma.lead.findUnique({ where: { id: request.params.id }, include: { drafts: { orderBy: { createdAt: 'desc' } } } });
    if (!lead) return reply.code(404).send({ error: 'Lead not found' });
    const events = await prisma.agentEvent.findMany({ where: { leadId: lead.id }, orderBy: { id: 'desc' }, take: 50 });
    const whatsappMessages = await prisma.whatsAppMessage.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: 'desc' }, take: 10 });
    return {
      ...serializeLead(lead),
      drafts: lead.drafts,
      events: events.map(serializeEvent),
      whatsappMessages: whatsappMessages.map((m) => ({ id: m.id, to: m.to, status: m.status, error: m.error, createdAt: m.createdAt.toISOString() })),
    };
  });

  app.post<{ Params: { id: string } }>('/api/leads/:id/reenrich', async (request, reply) => {
    try {
      return await runManager.reenrich(request.params.id);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/leads/:id/suppress', async (request, reply) => {
    try {
      const body = suppressBody.parse(request.body ?? {});
      const lead = await prisma.lead.findUnique({ where: { id: request.params.id } });
      if (!lead) return reply.code(404).send({ error: 'Lead not found' });
      if (!lead.email) return reply.code(400).send({ error: 'Lead has no email to suppress' });
      const domain = lead.email.split('@')[1]!;
      if (body.scope === 'domain') {
        await prisma.suppression.upsert({ where: { domain }, create: { domain, reason: body.reason }, update: { reason: body.reason } });
      } else {
        await prisma.suppression.upsert({ where: { email: lead.email }, create: { email: lead.email, reason: body.reason }, update: { reason: body.reason } });
      }
      const updated = await prisma.lead.update({
        where: { id: lead.id },
        data: { status: 'REJECTED', statusReason: `Suppressed: ${body.reason}` },
      });
      await prisma.draft.updateMany({ where: { leadId: lead.id, status: 'PENDING_REVIEW' }, data: { status: 'REJECTED', reviewNote: 'Lead suppressed' } });
      bus.publish({ kind: 'lead', payload: serializeLead(updated) });
      await bus.event({ agent: 'qualifier', type: 'lead_suppressed', level: 'warn', leadId: lead.id, message: `${lead.name} added to the suppression list (${body.scope})`, data: { reason: body.reason } });
      return serializeLead(updated);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.get('/api/stats', async (request, reply) => {
    try {
      return await stats(await resolveBrandId(brandQuery.parse(request.query).brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });

  // ---------------------------------------------------------------- LinkedIn connector
  app.post<{ Params: { id: string } }>('/api/leads/:id/linkedin', async (request, reply) => {
    try {
      const lead = await prisma.lead.findUnique({ where: { id: request.params.id } });
      if (!lead) return reply.code(404).send({ error: 'Lead not found' });
      const { lead: updated, match } = await lookupLeadLinkedIn(lead);
      return { lead: serializeLead(updated), found: Boolean(match) };
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.get('/api/linkedin', async () => ({ enabled: linkedinEnabled(), job: linkedinJobState() }));
  app.post('/api/linkedin/backfill', async (request, reply) => {
    try {
      const body = linkedinBackfillBody.parse(request.body ?? {});
      return await startLinkedInBackfill({ ...body, brandId: await resolveBrandId(body.brandId) });
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.post('/api/linkedin/stop', async () => stopLinkedInBackfill());

  // ---------------------------------------------------------------- drafts (review queue)
  app.get('/api/drafts', async (request, reply) => {
    const status = z.enum(['GENERATING', 'PENDING_REVIEW', 'SENT', 'REJECTED', 'FAILED']).optional().parse((request.query as { status?: string }).status);
    let brandId: string;
    try {
      brandId = await resolveBrandId(brandQuery.parse(request.query).brandId);
    } catch (error) {
      return fail(reply, error);
    }
    // Every draft waiting for review is returned, however many: a capped list hid the oldest ones
    // from the review queue. Drafts already handled are capped to the latest 200.
    const include = { lead: { select: DRAFT_LEAD_SELECT } } as const;
    const pending =
      !status || status === 'PENDING_REVIEW'
        ? await prisma.draft.findMany({ where: { lead: { brandId }, status: 'PENDING_REVIEW' }, orderBy: { createdAt: 'desc' }, take: 2000, include })
        : [];
    const handled =
      status === 'PENDING_REVIEW'
        ? []
        : await prisma.draft.findMany({
            where: { lead: { brandId }, ...(status ? { status } : { status: { not: 'PENDING_REVIEW' } }) },
            orderBy: { createdAt: 'desc' },
            take: 200,
            include,
          });
    return [...pending, ...handled].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).map(serializeDraft);
  });

  app.patch<{ Params: { id: string } }>('/api/drafts/:id', async (request, reply) => {
    try {
      const body = draftEdit.parse(request.body);
      const draft = await prisma.draft.findUnique({ where: { id: request.params.id }, include: { lead: true } });
      if (!draft) return reply.code(404).send({ error: 'Draft not found' });
      if (draft.status !== 'PENDING_REVIEW') return reply.code(409).send({ error: `Draft is ${draft.status}, not pending review` });
      const flags = checkBrandDraft(await getBrand(await resolveBrandId(draft.lead.brandId)), draft.lead, body);
      await prisma.draft.update({ where: { id: draft.id }, data: { ...body, flags } });
      await bus.event({ agent: 'outreach', type: 'draft_edited', leadId: draft.leadId, message: `Draft for ${draft.lead.name} edited by reviewer`, data: { draftId: draft.id, flags } });
      return await publishDraft(draft.id);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/drafts/:id/approve', async (request, reply) => {
    try {
      const { whatsapp: wantWhatsApp } = approveBody.parse(request.body ?? {});
      const draft = await prisma.draft.findUnique({ where: { id: request.params.id }, include: { lead: true } });
      if (!draft) return reply.code(404).send({ error: 'Draft not found' });
      if (draft.status !== 'PENDING_REVIEW') return reply.code(409).send({ error: `Draft is ${draft.status}, not pending review` });
      const lead = draft.lead;
      if (lead.status !== 'QUALIFIED') return reply.code(409).send({ error: `Lead is ${lead.status}; only QUALIFIED leads can be emailed` });
      if (!lead.email) return reply.code(409).send({ error: 'Lead has no email' });
      const brand = await getBrand(await resolveBrandId(lead.brandId));
      const flags = checkBrandDraft(brand, lead, draft);
      if (flags.length) {
        await prisma.draft.update({ where: { id: draft.id }, data: { flags } });
        await publishDraft(draft.id);
        return reply.code(422).send({ error: `Fix before sending: ${flags.join('; ')}`, flags });
      }
      const domain = lead.email.split('@')[1];
      const suppressed = await prisma.suppression.count({ where: { OR: [{ email: lead.email }, ...(domain ? [{ domain }] : [])] } });
      if (suppressed) return reply.code(409).send({ error: 'This address is on the suppression list' });

      let messageId: string;
      let sentWith: string | null = null;
      if (lead.isDemo) {
        messageId = 'demo-not-sent';
      } else {
        try {
          const sent = await sendEmail(brand, lead.email, draft.subject, draft.body, draft.id);
          messageId = sent.messageId;
          sentWith = sent.accountLabel;
        } catch (error) {
          if (error instanceof MailerError) return reply.code(503).send({ error: error.message });
          throw error;
        }
      }
      const now = new Date();
      await prisma.$transaction([
        prisma.draft.update({ where: { id: draft.id }, data: { status: 'SENT', sentAt: now, flags: [], error: null } }),
        prisma.lead.update({ where: { id: lead.id }, data: { status: 'CONTACTED', contactedAt: now, statusReason: 'Email approved and sent by a reviewer' } }),
      ]);
      const updatedLead = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
      bus.publish({ kind: 'lead', payload: serializeLead(updatedLead) });
      await bus.event({
        agent: 'outreach',
        type: 'draft_sent',
        level: 'success',
        leadId: lead.id,
        message: lead.isDemo ? `Demo: draft to ${lead.name} approved (no email sent)` : `Email to ${lead.name} approved and sent via ${sentWith}`,
        data: { draftId: draft.id, messageId, demo: lead.isDemo, smtpAccount: sentWith },
      });
      // WhatsApp goes out after the email, only when it is switched on, the reviewer left it ticked and the
      // author agreed to WhatsApp. A WhatsApp problem never undoes the email that was just sent.
      const whatsapp = lead.isDemo
        ? ({ status: 'skipped', reason: 'Demo lead' } as const)
        : wantWhatsApp === false
          ? ({ status: 'skipped', reason: 'Left unticked by the reviewer' } as const)
          : await reportWhatsApp(lead.id, await sendLeadWhatsApp(updatedLead, draft.id));
      return { ...(await publishDraft(draft.id)), whatsapp };
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/drafts/:id/reject', async (request, reply) => {
    try {
      const body = rejectBody.parse(request.body ?? {});
      const draft = await prisma.draft.findUnique({ where: { id: request.params.id }, include: { lead: { select: { name: true } } } });
      if (!draft) return reply.code(404).send({ error: 'Draft not found' });
      if (draft.status !== 'PENDING_REVIEW') return reply.code(409).send({ error: `Draft is ${draft.status}, not pending review` });
      await prisma.draft.update({ where: { id: draft.id }, data: { status: 'REJECTED', reviewNote: body.note ?? null } });
      await bus.event({ agent: 'outreach', type: 'draft_rejected', level: 'warn', leadId: draft.leadId, message: `Draft for ${draft.lead.name} rejected by reviewer`, data: { draftId: draft.id, note: body.note } });
      return await publishDraft(draft.id);
    } catch (error) {
      return fail(reply, error);
    }
  });

  // ---------------------------------------------------------------- demo data
  app.post('/api/demo/reset', async (_request, reply) => {
    if (runManager.anyActive()) return reply.code(409).send({ error: 'Stop the running runs first' });
    const demoRuns = await prisma.run.findMany({ where: { mode: 'DEMO' }, select: { id: true } });
    const ids = demoRuns.map((r) => r.id);
    const where: Prisma.AgentEventWhereInput = { runId: { in: ids } };
    const [events, leads] = await prisma.$transaction([
      prisma.agentEvent.deleteMany({ where }),
      prisma.lead.deleteMany({ where: { isDemo: true } }),
      prisma.run.deleteMany({ where: { id: { in: ids } } }),
    ]);
    return { deletedEvents: events.count, deletedLeads: leads.count, deletedRuns: ids.length };
  });
}
