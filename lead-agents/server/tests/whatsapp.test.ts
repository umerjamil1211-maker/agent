import type { WhatsAppSettings } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/lib/secret.js';
import {
  cleanParam,
  explainGraphError,
  firstName,
  sendTemplate,
  templateParams,
  waNumber,
  whatsappEligibility,
  WhatsAppError,
} from '../src/lib/whatsapp.js';

const lead = {
  isDemo: false,
  phone: '+447700900123',
  phones: [{ value: '+447700900123', isGeneric: false }],
  phoneOptIn: true,
  repliedAt: null,
  whatsappSentAt: null,
};

function settings(over: Partial<WhatsAppSettings> = {}): WhatsAppSettings {
  return {
    id: 'default',
    enabled: true,
    phoneNumberId: '123456789012',
    businessAccountId: null,
    accessTokenEnc: encryptSecret('EAAG-test-token'),
    apiVersion: 'v21.0',
    templateName: 'paper_outreach',
    templateLanguage: 'en',
    bodyParams: ['firstName', 'paperTitle'],
    dailyLimit: 250,
    displayPhone: null,
    verifiedName: null,
    lastTestedAt: null,
    lastError: null,
    lastErrorAt: null,
    updatedAt: new Date(),
    ...over,
  };
}

describe('WhatsApp eligibility', () => {
  it('allows an author who agreed, with a personal number', () => {
    expect(whatsappEligibility(lead)).toEqual({ ok: true, reason: null, to: '447700900123' });
  });

  it('also allows an author who replied by email', () => {
    expect(whatsappEligibility({ ...lead, phoneOptIn: false, repliedAt: new Date() }).ok).toBe(true);
  });

  it('refuses a listed number without consent', () => {
    const e = whatsappEligibility({ ...lead, phoneOptIn: false });
    expect(e.ok).toBe(false);
    expect(e.reason).toMatch(/not agreed/);
  });

  it('refuses no phone, switchboard lines, demo leads and repeats', () => {
    expect(whatsappEligibility({ ...lead, phone: null }).reason).toMatch(/No phone/);
    expect(whatsappEligibility({ ...lead, phones: [{ value: '+447700900123', isGeneric: true }] }).reason).toMatch(/switchboard/);
    expect(whatsappEligibility({ ...lead, isDemo: true }).ok).toBe(false);
    expect(whatsappEligibility({ ...lead, whatsappSentAt: new Date() }).reason).toMatch(/Already/);
  });
});

describe('template values', () => {
  it('drops academic titles from the first name', () => {
    expect(firstName('Prof. Ayesha Khan')).toBe('Ayesha');
    expect(firstName('Dr John Smith')).toBe('John');
  });

  it('removes newlines and caps length, as WhatsApp requires', () => {
    expect(cleanParam('Line one\nline   two\t end')).toBe('Line one line two end');
    expect(cleanParam('x'.repeat(300))).toHaveLength(198);
    expect(cleanParam('  ')).toBe('-');
  });

  it('fills variables in the configured order', () => {
    const values = templateParams({ bodyParams: ['paperTitle', 'firstName', 'journal'] }, { name: 'Dr Sara Ali', paperTitle: 'Gut flora', journal: null, institution: null });
    expect(values).toEqual(['Gut flora', 'Sara', 'your journal']);
  });

  it('turns a phone into digits with country code', () => {
    expect(waNumber('+92 300 1234567')).toBe('923001234567');
    expect(waNumber('123')).toBeNull();
    expect(waNumber(null)).toBeNull();
  });
});

describe('sending', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts an approved template to the Cloud API', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.ABC' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendTemplate(settings(), '447700900123', ['Sara', 'Gut flora']);
    expect(result).toEqual({ waMessageId: 'wamid.ABC', to: '447700900123' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v21.0/123456789012/messages');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer EAAG-test-token');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '447700900123',
      type: 'template',
      template: { name: 'paper_outreach', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Sara' }, { type: 'text', text: 'Gut flora' }] }] },
    });
  });

  it('explains Meta errors in actionable words', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code: 132001, message: 'Template name does not exist in the translation' } }), { status: 404 }));
    await expect(sendTemplate(settings(), '447700900123', [])).rejects.toThrow(/Template not found/);
    expect(explainGraphError({ error: { code: 190, message: 'expired' } }, 401).message).toMatch(/access token/);
    expect(explainGraphError(null, 500)).toBeInstanceOf(WhatsAppError);
  });

  it('refuses to send when the setup is incomplete', async () => {
    await expect(sendTemplate(settings({ templateName: null }), '447700900123', [])).rejects.toThrow(/not fully set up/);
  });
});
