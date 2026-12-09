import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../config.js';

let transporter: Transporter | null = null;

export function mailerConfigured(): boolean {
  return Boolean(config.SMTP_HOST && config.SMTP_FROM);
}

export async function sendEmail(to: string, subject: string, text: string): Promise<string> {
  if (!mailerConfigured()) throw new Error('SMTP is not configured (SMTP_HOST and SMTP_FROM)');
  transporter ??= nodemailer.createTransport({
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
    headers: { 'List-Unsubscribe': `<mailto:${config.SMTP_FROM}?subject=unsubscribe>` },
  });
  return info.messageId;
}
