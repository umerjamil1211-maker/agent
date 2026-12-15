import type { Lead, WhatsAppSettings } from '@prisma/client';
import { prisma } from './db.js';
import { DEFAULT_BRAND_ID } from './brand-context.js';
import { decryptSecret } from './secret.js';
import { errorMessage } from './util.js';

/**
 * WhatsApp Business through Meta's Cloud API (graph.facebook.com).
 *
 * Messages a business starts must use a template approved in WhatsApp Manager; free text is only
 * allowed inside the 24 hours after the person last wrote to you. So every outreach message here is
 * a template, with its {{1}}, {{2}}… body variables filled from the lead (see PARAM_SOURCES).
 *
 * WhatsApp's Business Messaging Policy requires the person's opt-in before a business messages them,
 * and a number printed on a web page is not an opt-in. A lead is eligible only when a reviewer has
 * recorded that the author agreed to WhatsApp, or the author replied by email.
 */

const GRAPH = 'https://graph.facebook.com';
const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;

export class WhatsAppError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

type LeadForParams = Pick<Lead, 'name' | 'paperTitle' | 'journal' | 'institution'>;

/** The lead values a template variable can be filled with, in the order the reviewer picks them. */
export const PARAM_SOURCES: Record<string, { label: string; value: (lead: LeadForParams) => string }> = {
  firstName: { label: 'First name', value: (l) => firstName(l.name) },
  name: { label: 'Full name', value: (l) => l.name },
  paperTitle: { label: 'Paper title', value: (l) => l.paperTitle },
  journal: { label: 'Journal', value: (l) => l.journal ?? 'your journal' },
  institution: { label: 'Institution', value: (l) => l.institution ?? 'your institution' },
};

const TITLES = /^(dr|prof|professor|mr|mrs|ms|miss|sir|assoc|assist)\.?$/i;

export function firstName(name: string): string {
  const parts = name.trim().split(/\s+/).filter((p) => !TITLES.test(p));
  return parts[0] ?? name.trim();
}

/** Template variables may not contain newlines, tabs or more than four spaces in a row, and are capped in length. */
export function cleanParam(value: string): string {
  const clean = value.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return clean.length > 200 ? `${clean.slice(0, 197)}…` : clean || '-';
}

export function templateParams(settings: Pick<WhatsAppSettings, 'bodyParams'>, lead: LeadForParams): string[] {
  return settings.bodyParams.map((key) => cleanParam(PARAM_SOURCES[key]?.value(lead) ?? ''));
}

/** Digits only, country code first: what the Cloud API expects in `to`. */
export function waNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/** A brand's WhatsApp settings (id = brand id), created switched off on first use. */
export async function getWhatsAppSettings(brandId: string): Promise<WhatsAppSettings> {
  return prisma.whatsAppSettings.upsert({ where: { id: brandId }, create: { id: brandId }, update: {} });
}

/** Everything needed to send is filled in (it may still be switched off). */
export function whatsappConfigured(s: WhatsAppSettings): boolean {
  return Boolean(s.phoneNumberId && s.accessTokenEnc && s.templateName && s.templateLanguage);
}

export function whatsappReady(s: WhatsAppSettings): boolean {
  return s.enabled && whatsappConfigured(s);
}

type LeadForEligibility = Pick<Lead, 'isDemo' | 'phone' | 'phones' | 'phoneOptIn' | 'repliedAt' | 'whatsappSentAt'>;

export interface Eligibility {
  ok: boolean;
  reason: string | null;
  to: string | null;
}

/** Whether this lead may get a WhatsApp message, and why not. */
export function whatsappEligibility(lead: LeadForEligibility): Eligibility {
  const to = waNumber(lead.phone);
  if (lead.isDemo) return { ok: false, reason: 'Demo lead', to };
  if (!to) return { ok: false, reason: 'No phone number found for this author', to };
  const entries = Array.isArray(lead.phones) ? (lead.phones as { value?: string; isGeneric?: boolean }[]) : [];
  if (entries.find((e) => e?.value === lead.phone)?.isGeneric) return { ok: false, reason: 'The number is a department or switchboard line', to };
  if (!lead.phoneOptIn && !lead.repliedAt) return { ok: false, reason: 'The author has not agreed to WhatsApp and has not replied', to };
  if (lead.whatsappSentAt) return { ok: false, reason: 'Already messaged on WhatsApp', to };
  return { ok: true, reason: null, to };
}

export async function sentLast24h(brandId: string): Promise<number> {
  return prisma.whatsAppMessage.count({ where: { brandId, status: 'SENT', createdAt: { gte: new Date(Date.now() - DAY_MS) } } });
}

interface GraphError {
  error?: { message?: string; code?: number; error_subcode?: number; error_data?: { details?: string } };
}

/** Meta's error, in words a reviewer can act on. */
export function explainGraphError(body: GraphError | null, status: number): WhatsAppError {
  const e = body?.error;
  const code = e?.code;
  const detail = e?.error_data?.details ?? e?.message ?? `HTTP ${status}`;
  const hint: Record<number, string> = {
    190: 'The access token is invalid or expired. Create a permanent System User token and save it again.',
    10: 'The token is missing the whatsapp_business_messaging permission.',
    200: 'The token is missing the whatsapp_business_messaging permission.',
    100: 'A setting is wrong (phone number ID, template name or language).',
    131047: 'More than 24 hours since the author last wrote, so only a template can be sent.',
    131026: 'This number is not on WhatsApp or cannot receive messages.',
    131048: 'Meta paused sending because too many people blocked or reported messages. Send fewer and only to people who agreed.',
    131056: 'Too many messages to this number in a short time.',
    130429: 'Rate limit reached. Try again in a few minutes.',
    132000: 'The number of template variables does not match the template. Check "Template variables".',
    132001: 'Template not found in this language. Check the name and language code, and that it is approved.',
    132007: 'The template text breaks a WhatsApp policy.',
    132015: 'The template is paused because of low quality.',
    132016: 'The template is disabled.',
    133010: 'This phone number is not registered with the Cloud API yet.',
    368: 'The WhatsApp account is restricted for policy violations.',
  };
  const extra = code !== undefined ? hint[code] : undefined;
  return new WhatsAppError(extra ? `${extra} (${detail})` : detail, code);
}

async function graph<T>(settings: WhatsAppSettings, path: string, init: RequestInit = {}): Promise<T> {
  if (!settings.accessTokenEnc) throw new WhatsAppError('No access token saved');
  const token = decryptSecret(settings.accessTokenEnc);
  let response: Response;
  try {
    response = await fetch(`${GRAPH}/${settings.apiVersion}/${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new WhatsAppError(`Could not reach graph.facebook.com: ${errorMessage(error)}`);
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!response.ok) throw explainGraphError(body as GraphError | null, response.status);
  return body as T;
}

export interface PhoneInfo {
  displayPhone: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  template: { status: string; bodyVariables: number | null } | null;
}

/** Reads the phone number (proves the ID and token work) and, with a WABA ID, the template's status. */
export async function testWhatsApp(settings: WhatsAppSettings): Promise<PhoneInfo> {
  if (!settings.phoneNumberId) throw new WhatsAppError('Add the phone number ID first');
  const phone = await graph<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(
    settings,
    `${encodeURIComponent(settings.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`,
  );
  let template: PhoneInfo['template'] = null;
  if (settings.businessAccountId && settings.templateName) {
    const list = await graph<{ data?: { name: string; language: string; status: string; components?: { type: string; text?: string }[] }[] }>(
      settings,
      `${encodeURIComponent(settings.businessAccountId)}/message_templates?name=${encodeURIComponent(settings.templateName)}&fields=name,language,status,components&limit=50`,
    );
    const match = list.data?.find((t) => t.name === settings.templateName && t.language === settings.templateLanguage);
    if (!match) {
      const languages = list.data?.filter((t) => t.name === settings.templateName).map((t) => t.language) ?? [];
      throw new WhatsAppError(
        languages.length
          ? `Template "${settings.templateName}" exists in ${languages.join(', ')}, not in "${settings.templateLanguage}"`
          : `No template named "${settings.templateName}" in this WhatsApp Business account`,
      );
    }
    const body = match.components?.find((c) => c.type === 'BODY')?.text ?? '';
    const vars = new Set(body.match(/\{\{\s*[\w]+\s*\}\}/g) ?? []).size;
    template = { status: match.status, bodyVariables: body ? vars : null };
  }
  return { displayPhone: phone.display_phone_number ?? null, verifiedName: phone.verified_name ?? null, qualityRating: phone.quality_rating ?? null, template };
}

export interface WhatsAppSendResult {
  waMessageId: string;
  to: string;
}

/** Sends the configured template to one number. Throws WhatsAppError with an actionable message. */
export async function sendTemplate(settings: WhatsAppSettings, to: string, params: string[]): Promise<WhatsAppSendResult> {
  if (!whatsappConfigured(settings)) throw new WhatsAppError('WhatsApp is not fully set up (phone number ID, token and template)');
  const body = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: settings.templateName,
      language: { code: settings.templateLanguage },
      ...(params.length ? { components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] } : {}),
    },
  };
  const result = await graph<{ messages?: { id: string }[] }>(settings, `${encodeURIComponent(settings.phoneNumberId!)}/messages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const id = result.messages?.[0]?.id;
  if (!id) throw new WhatsAppError('Meta accepted the request but returned no message ID');
  return { waMessageId: id, to };
}

export type WhatsAppOutcome = { status: 'sent'; to: string; waMessageId: string } | { status: 'skipped'; reason: string } | { status: 'failed'; reason: string };

/**
 * Sends the outreach template to a lead and records the attempt. Never throws: the email has usually
 * already gone out, so a WhatsApp problem is reported rather than undoing the approval.
 */
export async function sendLeadWhatsApp(lead: Lead, draftId?: string): Promise<WhatsAppOutcome> {
  const brandId = lead.brandId ?? DEFAULT_BRAND_ID;
  const settings = await getWhatsAppSettings(brandId);
  if (!settings.enabled) return { status: 'skipped', reason: 'WhatsApp is switched off' };
  if (!whatsappConfigured(settings)) return { status: 'skipped', reason: 'WhatsApp is not fully set up' };
  const eligibility = whatsappEligibility(lead);
  if (!eligibility.ok || !eligibility.to) return { status: 'skipped', reason: eligibility.reason ?? 'Not eligible' };
  if ((await sentLast24h(brandId)) >= settings.dailyLimit) return { status: 'skipped', reason: `Daily WhatsApp limit of ${settings.dailyLimit} reached` };

  try {
    const sent = await sendTemplate(settings, eligibility.to, templateParams(settings, lead));
    const now = new Date();
    await prisma.$transaction([
      prisma.whatsAppMessage.create({ data: { brandId, leadId: lead.id, draftId, to: sent.to, template: settings.templateName!, waMessageId: sent.waMessageId, status: 'SENT' } }),
      prisma.lead.update({ where: { id: lead.id }, data: { whatsappSentAt: now } }),
      prisma.whatsAppSettings.update({ where: { id: brandId }, data: { lastError: null, lastErrorAt: null } }),
    ]);
    return { status: 'sent', to: sent.to, waMessageId: sent.waMessageId };
  } catch (error) {
    const reason = errorMessage(error).slice(0, 500);
    await prisma.$transaction([
      prisma.whatsAppMessage.create({ data: { brandId, leadId: lead.id, draftId, to: eligibility.to, template: settings.templateName ?? '', status: 'FAILED', error: reason } }),
      prisma.whatsAppSettings.update({ where: { id: brandId }, data: { lastError: reason, lastErrorAt: new Date() } }),
    ]);
    return { status: 'failed', reason };
  }
}
