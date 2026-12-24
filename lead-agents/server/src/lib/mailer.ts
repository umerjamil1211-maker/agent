import nodemailer, { type Transporter } from 'nodemailer';
import type { SmtpAccount } from '@prisma/client';
import { config } from '../config.js';
import { DEFAULT_BRAND_ID } from './brand-context.js';
import type { BrandInfo } from './brands.js';
import { prisma } from './db.js';
import { decryptSecret } from './secret.js';
import { errorMessage } from './util.js';

/**
 * Sending through a pool of SMTP accounts (up to MAX_SMTP_ACCOUNTS).
 *
 * Accounts are tried in `position` order. An account is skipped while it is disabled, paused, or
 * has already sent `dailyLimit` emails in the last 24 hours. When its server answers with a
 * sending-limit error the account is paused for 24 hours and the next one is tried; connection
 * and login failures also move on to the next account. A rejected recipient stops the attempt,
 * because another mailbox would be rejected the same way.
 *
 * Every brand sends from its own accounts only: one brand's email never leaves another brand's
 * mailbox. The single SMTP_* account from .env stands in for the MacWill brand while it has none.
 */
export const MAX_SMTP_ACCOUNTS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const AUTH_PAUSE_MS = 60 * 60 * 1000;

export interface SendResult {
  messageId: string;
  accountId: string | null;
  accountLabel: string;
}

export class MailerError extends Error {}

interface SmtpError {
  responseCode?: number;
  code?: string;
  response?: string;
  message?: string;
}

const LIMIT_PATTERN = /quota|limit|exceed|too many|rate|daily|throttl|temporarily|try again later|suspend/i;

/** What a failed send means for the account that tried it. */
export function classifySmtpError(error: unknown): 'limit' | 'auth' | 'connection' | 'recipient' | 'other' {
  const e = (error ?? {}) as SmtpError;
  const text = `${e.response ?? ''} ${e.message ?? ''}`;
  const code = e.responseCode;
  if (e.code === 'EAUTH' || code === 535 || code === 534 || code === 530) return 'auth';
  if (code === 421 || code === 450 || code === 451 || code === 452 || code === 454) return 'limit';
  if ((code === 550 || code === 554 || code === 553) && LIMIT_PATTERN.test(text)) return 'limit';
  if (code === 550 || code === 551 || code === 553 || code === 501) return 'recipient';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'EENVELOPE'].includes(e.code ?? '')) return 'connection';
  if (LIMIT_PATTERN.test(text)) return 'limit';
  return 'other';
}

const transporters = new Map<string, Transporter>();

function transporterFor(account: SmtpAccount): Transporter {
  const cacheKey = `${account.id}:${account.updatedAt.getTime()}`;
  let transporter = transporters.get(cacheKey);
  if (!transporter) {
    for (const k of transporters.keys()) if (k.startsWith(`${account.id}:`)) transporters.delete(k);
    transporter = nodemailer.createTransport({
      host: account.host,
      port: account.port,
      secure: account.secure,
      auth: account.username ? { user: account.username, pass: account.passwordEnc ? decryptSecret(account.passwordEnc) : '' } : undefined,
      connectionTimeout: 20_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    transporters.set(cacheKey, transporter);
  }
  return transporter;
}

function envConfigured(): boolean {
  return Boolean(config.SMTP_HOST && config.SMTP_FROM);
}

/** The .env account only ever sends for the MacWill brand, which it was set up for. */
function envServes(brandId: string): boolean {
  return brandId === DEFAULT_BRAND_ID && envConfigured();
}

export async function mailerConfigured(brandId: string): Promise<boolean> {
  if (envServes(brandId)) return true;
  return (await prisma.smtpAccount.count({ where: { enabled: true, brandId } })) > 0;
}

export function sentSince(): Date {
  return new Date(Date.now() - DAY_MS);
}

/** Sends in the last 24 hours per account id. */
export async function usageByAccount(brandId?: string): Promise<Map<string, number>> {
  const rows = await prisma.emailSend.groupBy({
    by: ['accountId'],
    where: { sentAt: { gte: sentSince() }, ...(brandId ? { account: { brandId } } : {}) },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.accountId, r._count._all]));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * The HTML part of an outreach email: the MacWill logo on top, then the draft text with its paragraphs
 * and line breaks kept and links made clickable. The plain-text part is sent alongside it unchanged.
 */
export function emailHtml(text: string, logoUrl: string | null = config.EMAIL_LOGO_URL, logoAlt = 'MacWill Publishers'): string {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const html = escapeHtml(block)
        .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1" style="color:#0b5cad;">$1</a>')
        .replace(/\n/g, '<br>');
      return `<p style="margin:0 0 14px;">${html}</p>`;
    })
    .join('');
  const logo = logoUrl
    ? `<div style="margin:0 0 20px;"><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(logoAlt)}" width="180" style="display:block;width:180px;max-width:100%;height:auto;border:0;"></div>`
    : '';
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;"><div style="max-width:600px;padding:16px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2933;">${logo}${paragraphs}</div></body></html>`;
}

function fromHeader(email: string, name?: string | null): string {
  return name ? `"${name.replace(/"/g, '')}" <${email}>` : email;
}

async function sendWithAccount(account: SmtpAccount, brand: BrandInfo, to: string, subject: string, text: string): Promise<string> {
  const info = await transporterFor(account).sendMail({
    from: fromHeader(account.fromEmail, account.fromName ?? brand.name),
    to,
    subject,
    text,
    html: emailHtml(text, brand.logoUrl, brand.name),
    headers: { 'List-Unsubscribe': `<mailto:${account.fromEmail}?subject=unsubscribe>` },
  });
  return info.messageId;
}

async function sendWithEnv(brand: BrandInfo, to: string, subject: string, text: string): Promise<SendResult> {
  const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
  });
  const info = await transporter.sendMail({
    from: config.SMTP_FROM,
    to,
    subject,
    text,
    html: emailHtml(text, brand.logoUrl, brand.name),
    headers: { 'List-Unsubscribe': `<mailto:${config.SMTP_FROM}?subject=unsubscribe>` },
  });
  return { messageId: info.messageId, accountId: null, accountLabel: `${config.SMTP_FROM} (.env)` };
}

export async function sendEmail(brand: BrandInfo, to: string, subject: string, text: string, draftId?: string): Promise<SendResult> {
  const accounts = await prisma.smtpAccount.findMany({ where: { enabled: true, brandId: brand.id }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] });
  if (!accounts.length) {
    if (envServes(brand.id)) return sendWithEnv(brand, to, subject, text);
    throw new MailerError(`${brand.name} has no SMTP account yet, so nothing was sent. Add its mailbox under SMTP accounts while ${brand.name} is selected.`);
  }

  const usage = await usageByAccount(brand.id);
  const now = new Date();
  const skipped: string[] = [];

  for (const account of accounts) {
    if (account.pausedUntil && account.pausedUntil > now) {
      skipped.push(`${account.label}: paused`);
      continue;
    }
    if ((usage.get(account.id) ?? 0) >= account.dailyLimit) {
      skipped.push(`${account.label}: daily limit reached`);
      continue;
    }
    try {
      const messageId = await sendWithAccount(account, brand, to, subject, text);
      await prisma.$transaction([
        prisma.emailSend.create({ data: { accountId: account.id, draftId, to, messageId } }),
        prisma.smtpAccount.update({ where: { id: account.id }, data: { lastUsedAt: new Date(), lastError: null, lastErrorAt: null, pausedUntil: null } }),
      ]);
      return { messageId, accountId: account.id, accountLabel: account.label };
    } catch (error) {
      const kind = classifySmtpError(error);
      const message = errorMessage(error).slice(0, 500);
      if (kind === 'recipient') throw new MailerError(`The recipient was rejected by ${account.label}: ${message}`);
      const pause = kind === 'limit' ? DAY_MS : kind === 'auth' ? AUTH_PAUSE_MS : 0;
      await prisma.smtpAccount.update({
        where: { id: account.id },
        data: { lastError: message, lastErrorAt: new Date(), pausedUntil: pause ? new Date(Date.now() + pause) : undefined },
      });
      skipped.push(`${account.label}: ${kind === 'limit' ? 'sending limit reported' : kind === 'auth' ? 'login failed' : 'failed'}`);
    }
  }
  throw new MailerError(`No SMTP account could send this email (${skipped.join('; ')}). The draft stays pending.`);
}

export interface ThreadReply {
  to: string;
  subject: string;
  text: string;
  /** Message-ID of the email being answered, so the reply lands in the same thread. */
  inReplyTo: string;
  references: string[];
}

/**
 * The answer to an email a brand mailbox received: it goes out from that same mailbox (never
 * rotated to another), in the same thread, and counts toward the mailbox's daily limit.
 */
export async function sendThreadReply(account: SmtpAccount, brand: BrandInfo, reply: ThreadReply): Promise<string> {
  if (!account.enabled) throw new MailerError(`${account.label} is turned off under SMTP accounts: turn it on to reply from it`);
  if (account.pausedUntil && account.pausedUntil > new Date()) throw new MailerError(`${account.label} is paused after a sending error: resume it under SMTP accounts first`);
  const sent = (await usageByAccount(brand.id)).get(account.id) ?? 0;
  if (sent >= account.dailyLimit) throw new MailerError(`${account.label} reached its daily limit of ${account.dailyLimit} emails: try again tomorrow`);
  try {
    const info = await transporterFor(account).sendMail({
      from: fromHeader(account.fromEmail, account.fromName ?? brand.name),
      to: reply.to,
      subject: reply.subject,
      text: reply.text,
      html: emailHtml(reply.text, null, brand.name),
      inReplyTo: reply.inReplyTo,
      references: reply.references,
    });
    await prisma.$transaction([
      prisma.emailSend.create({ data: { accountId: account.id, to: reply.to, messageId: info.messageId } }),
      prisma.smtpAccount.update({ where: { id: account.id }, data: { lastUsedAt: new Date(), lastError: null, lastErrorAt: null } }),
    ]);
    return info.messageId;
  } catch (error) {
    if (error instanceof MailerError) throw error;
    const message = errorMessage(error).slice(0, 500);
    const kind = classifySmtpError(error);
    await prisma.smtpAccount.update({ where: { id: account.id }, data: { lastError: message, lastErrorAt: new Date(), ...(kind === 'limit' ? { pausedUntil: new Date(Date.now() + DAY_MS) } : {}) } });
    throw new MailerError(`${account.label} could not send the reply: ${message}`);
  }
}

/** Opens a connection and logs in, without sending anything. */
export async function verifyAccount(account: SmtpAccount): Promise<void> {
  await transporterFor(account).verify();
}
