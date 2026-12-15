import type { WhatsAppSettings } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { BrandNotFound, getBrand, resolveBrandId } from '../lib/brands.js';
import { encryptSecret } from '../lib/secret.js';
import { serializeLead } from '../lib/serialize.js';
import { errorMessage } from '../lib/util.js';
import { brandsChanged } from './brands.js';
import {
  getWhatsAppSettings,
  PARAM_SOURCES,
  sendLeadWhatsApp,
  sendTemplate,
  sentLast24h,
  templateParams,
  testWhatsApp,
  waNumber,
  whatsappConfigured,
  WhatsAppError,
} from '../lib/whatsapp.js';

const paramKey = z.enum(Object.keys(PARAM_SOURCES) as [string, ...string[]]);

const settingsBody = z.object({
  enabled: z.boolean().optional(),
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, 'must be the numeric phone number ID from WhatsApp Manager').optional().nullable().or(z.literal('')),
  businessAccountId: z.string().trim().regex(/^\d{5,30}$/, 'must be the numeric WhatsApp Business account ID').optional().nullable().or(z.literal('')),
  accessToken: z.string().trim().max(1000).optional().nullable(),
  apiVersion: z.string().trim().regex(/^v\d{1,2}\.\d$/, 'looks like v21.0').optional(),
  templateName: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, 'lowercase letters, digits and underscores, as in WhatsApp Manager').optional().nullable().or(z.literal('')),
  templateLanguage: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'a language code such as en or en_US').optional(),
  bodyParams: z.array(paramKey).max(10).optional(),
  dailyLimit: z.number().int().min(1).max(100_000).optional(),
});

const testSendBody = z.object({ to: z.string().trim().min(6).max(30) });
const consentBody = z.object({ agreed: z.boolean() });

const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

/** The brand a settings request is for: ?brandId= or the body's brandId, else the first brand. */
async function brandOf(request: FastifyRequest): Promise<string> {
  const query = (request.query ?? {}) as { brandId?: unknown };
  const body = (request.body ?? {}) as { brandId?: unknown };
  const requested = typeof query.brandId === 'string' ? query.brandId : typeof body.brandId === 'string' ? body.brandId : undefined;
  return resolveBrandId(requested);
}

async function serialize(s: WhatsAppSettings) {
  const brand = await getBrand(s.id);
  const [sent, recent] = await Promise.all([
    sentLast24h(s.id),
    prisma.whatsAppMessage.findMany({ where: { brandId: s.id }, orderBy: { createdAt: 'desc' }, take: 15, include: { lead: { select: { id: true, name: true } } } }),
  ]);
  return {
    brand: { id: brand.id, name: brand.name },
    enabled: s.enabled,
    configured: whatsappConfigured(s),
    ready: s.enabled && whatsappConfigured(s),
    phoneNumberId: s.phoneNumberId,
    businessAccountId: s.businessAccountId,
    hasToken: Boolean(s.accessTokenEnc),
    apiVersion: s.apiVersion,
    templateName: s.templateName,
    templateLanguage: s.templateLanguage,
    bodyParams: s.bodyParams,
    dailyLimit: s.dailyLimit,
    displayPhone: s.displayPhone,
    verifiedName: s.verifiedName,
    lastTestedAt: s.lastTestedAt?.toISOString() ?? null,
    lastError: s.lastError,
    lastErrorAt: s.lastErrorAt?.toISOString() ?? null,
    sentLast24h: sent,
    paramSources: Object.entries(PARAM_SOURCES).map(([key, p]) => ({ key, label: p.label })),
    recent: recent.map((m) => ({
      id: m.id,
      to: m.to,
      status: m.status,
      error: m.error,
      template: m.template,
      createdAt: m.createdAt.toISOString(),
      lead: m.lead ? { id: m.lead.id, name: m.lead.name } : null,
    })),
  };
}

function fail(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (error instanceof WhatsAppError) return reply.code(502).send({ error: error.message });
  if (error instanceof BrandNotFound) return reply.code(404).send({ error: error.message });
  return reply.code(500).send({ error: errorMessage(error) });
}

export async function whatsappRoutes(app: FastifyInstance) {
  app.get('/api/whatsapp', async (request, reply) => {
    try {
      return await serialize(await getWhatsAppSettings(await brandOf(request)));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.put('/api/whatsapp', async (request, reply) => {
    try {
      const body = settingsBody.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const current = await getWhatsAppSettings(brandId);
      const { accessToken, phoneNumberId, businessAccountId, templateName, ...rest } = body;
      const next = {
        ...rest,
        ...(phoneNumberId !== undefined ? { phoneNumberId: blank(phoneNumberId) } : {}),
        ...(businessAccountId !== undefined ? { businessAccountId: blank(businessAccountId) } : {}),
        ...(templateName !== undefined ? { templateName: blank(templateName) } : {}),
        // An empty token field keeps the saved one.
        ...(accessToken ? { accessTokenEnc: encryptSecret(accessToken) } : {}),
      };
      const changedConnection = Boolean(accessToken) || (phoneNumberId !== undefined && blank(phoneNumberId) !== current.phoneNumberId);
      const saved = await prisma.whatsAppSettings.update({
        where: { id: brandId },
        data: { ...next, ...(changedConnection ? { displayPhone: null, verifiedName: null, lastTestedAt: null, lastError: null, lastErrorAt: null } : {}) },
      });
      if (saved.enabled && !whatsappConfigured(saved)) {
        await prisma.whatsAppSettings.update({ where: { id: brandId }, data: { enabled: false } });
        return reply.code(400).send({ error: 'Fill in the phone number ID, access token and template before switching WhatsApp on' });
      }
      if (body.enabled !== undefined && body.enabled !== current.enabled) {
        const brand = await getBrand(brandId);
        await bus.event({ brandId, agent: 'outreach', type: 'whatsapp_toggled', message: `${brand.name}: WhatsApp sending switched ${body.enabled ? 'on' : 'off'}` });
      }
      brandsChanged();
      return await serialize(await getWhatsAppSettings(brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/whatsapp/test', async (request, reply) => {
    let settings: WhatsAppSettings;
    try {
      settings = await getWhatsAppSettings(await brandOf(request));
    } catch (error) {
      return fail(reply, error);
    }
    try {
      const info = await testWhatsApp(settings);
      await prisma.whatsAppSettings.update({
        where: { id: settings.id },
        data: { displayPhone: info.displayPhone, verifiedName: info.verifiedName, lastTestedAt: new Date(), lastError: null, lastErrorAt: null },
      });
      const parts = [`Connected to ${info.displayPhone ?? 'the number'}${info.verifiedName ? ` (${info.verifiedName})` : ''}`];
      if (info.qualityRating) parts.push(`quality ${info.qualityRating.toLowerCase()}`);
      let ok = true;
      if (info.template) {
        parts.push(`template ${info.template.status.toLowerCase()}`);
        if (info.template.status !== 'APPROVED') ok = false;
        if (info.template.bodyVariables !== null && info.template.bodyVariables !== settings.bodyParams.length) {
          ok = false;
          parts.push(`the template has ${info.template.bodyVariables} variables but ${settings.bodyParams.length} are mapped`);
        }
      } else if (!settings.businessAccountId) {
        parts.push('add the WhatsApp Business account ID to check the template too');
      }
      return { ok, message: parts.join(' · '), settings: await serialize(await getWhatsAppSettings(settings.id)) };
    } catch (error) {
      const message = errorMessage(error).slice(0, 500);
      await prisma.whatsAppSettings.update({ where: { id: settings.id }, data: { lastError: message, lastErrorAt: new Date() } });
      return { ok: false, message, settings: await serialize(await getWhatsAppSettings(settings.id)) };
    }
  });

  /** Sends the template, filled with sample values, to a number of your own. */
  app.post('/api/whatsapp/test-send', async (request, reply) => {
    try {
      const { to: raw } = testSendBody.parse(request.body ?? {});
      const to = waNumber(raw);
      if (!to) return reply.code(400).send({ error: 'Enter the number with its country code, for example +92 300 1234567' });
      const settings = await getWhatsAppSettings(await brandOf(request));
      const params = templateParams(settings, { name: 'Dr Sample Author', paperTitle: 'A sample paper title', journal: 'Sample Journal', institution: 'Sample University' });
      const sent = await sendTemplate(settings, to, params);
      await prisma.whatsAppMessage.create({ data: { brandId: settings.id, to, template: settings.templateName!, waMessageId: sent.waMessageId, status: 'SENT' } });
      return { ok: true, message: `Test message accepted by WhatsApp for +${to}`, settings: await serialize(settings) };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** A reviewer records that the author agreed to be contacted on WhatsApp (or withdraws it). */
  app.post<{ Params: { id: string } }>('/api/leads/:id/whatsapp-consent', async (request, reply) => {
    try {
      const { agreed } = consentBody.parse(request.body ?? {});
      const lead = await prisma.lead.update({ where: { id: request.params.id }, data: { phoneOptIn: agreed } });
      bus.publish({ kind: 'lead', payload: serializeLead(lead) });
      await bus.event({
        agent: 'outreach',
        type: 'whatsapp_consent',
        leadId: lead.id,
        message: agreed ? `${lead.name} marked as agreeing to WhatsApp` : `WhatsApp consent removed for ${lead.name}`,
      });
      return serializeLead(lead);
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Sends the WhatsApp template to one lead now, e.g. after the author agreed following the email. */
  app.post<{ Params: { id: string } }>('/api/leads/:id/whatsapp', async (request, reply) => {
    try {
      const lead = await prisma.lead.findUnique({ where: { id: request.params.id } });
      if (!lead) return reply.code(404).send({ error: 'Lead not found' });
      if (lead.status !== 'QUALIFIED' && lead.status !== 'CONTACTED') return reply.code(409).send({ error: `Lead is ${lead.status}; only qualified or contacted leads can be messaged` });
      const domain = lead.email?.split('@')[1];
      const suppressed = lead.email ? await prisma.suppression.count({ where: { OR: [{ email: lead.email }, ...(domain ? [{ domain }] : [])] } }) : 0;
      if (suppressed) return reply.code(409).send({ error: 'This author is on the suppression list' });
      const outcome = await reportWhatsApp(lead.id, await sendLeadWhatsApp(lead));
      if (outcome.status === 'skipped') return reply.code(409).send({ error: outcome.reason });
      if (outcome.status === 'failed') return reply.code(502).send({ error: outcome.reason });
      return outcome;
    } catch (error) {
      return fail(reply, error);
    }
  });
}

/** Publishes the lead change and an activity event for a WhatsApp attempt; returns the outcome unchanged. */
export async function reportWhatsApp<T extends Awaited<ReturnType<typeof sendLeadWhatsApp>>>(leadId: string, outcome: T): Promise<T> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) return outcome;
  if (outcome.status === 'sent') {
    bus.publish({ kind: 'lead', payload: serializeLead(lead) });
    await bus.event({
      agent: 'outreach',
      type: 'whatsapp_sent',
      level: 'success',
      leadId,
      message: `WhatsApp message sent to ${lead.name} (+${outcome.to})`,
      data: { waMessageId: outcome.waMessageId },
    });
  } else if (outcome.status === 'failed') {
    await bus.event({ agent: 'outreach', type: 'whatsapp_failed', level: 'error', leadId, message: `WhatsApp to ${lead.name} failed: ${outcome.reason}` });
  } else if (outcome.reason !== 'WhatsApp is switched off' && outcome.reason !== 'Demo lead') {
    await bus.event({ agent: 'outreach', type: 'whatsapp_skipped', level: 'info', leadId, message: `WhatsApp not sent to ${lead.name}: ${outcome.reason}` });
  }
  return outcome;
}
