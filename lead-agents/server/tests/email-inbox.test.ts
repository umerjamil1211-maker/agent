import { describe, expect, it } from 'vitest';
import { bouncedRecipients, classifyEmail, imapHostFor, replySubject, stripQuoted } from '../src/lib/email-inbox.js';

const headers = (h: Record<string, string> = {}) => new Map(Object.entries(h));
const base = { subject: 'Question about editing', text: 'Hi, how much does scientific editing cost for 6000 words?', headers: headers(), ownEmails: ['editor@macwill.com'] };

describe('email inbox', () => {
  it('finds the IMAP host from the SMTP host', () => {
    expect(imapHostFor({ host: 'smtp.gmail.com', imapHost: null })).toBe('imap.gmail.com');
    expect(imapHostFor({ host: 'smtp.office365.com', imapHost: null })).toBe('outlook.office365.com');
    expect(imapHostFor({ host: 'smtp.hostinger.com', imapHost: ' imap.custom.net ' })).toBe('imap.custom.net');
  });

  it('keeps an email a person wrote', () => {
    expect(classifyEmail({ ...base, fromEmail: 'dr.khan@uni.edu' })).toBe('email');
  });

  it('skips the brand’s own mail, auto-replies and newsletters', () => {
    expect(classifyEmail({ ...base, fromEmail: 'Editor@MacWill.com' })).toBe('own');
    expect(classifyEmail({ ...base, fromEmail: 'a@b.com', subject: 'Out of office: back Monday' })).toBe('auto');
    expect(classifyEmail({ ...base, fromEmail: 'a@b.com', headers: headers({ 'auto-submitted': 'auto-replied' }) })).toBe('auto');
    expect(classifyEmail({ ...base, fromEmail: 'news@tool.io', headers: headers({ 'list-unsubscribe': '<mailto:x@tool.io>' }) })).toBe('bulk');
    expect(classifyEmail({ ...base, fromEmail: 'no-reply@service.com' })).toBe('bulk');
  });

  it('recognises bounces and unsubscribe requests', () => {
    expect(classifyEmail({ ...base, fromEmail: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)' })).toBe('bounce');
    expect(classifyEmail({ ...base, fromEmail: 'a@b.com', subject: 'unsubscribe', text: '' })).toBe('unsubscribe');
    expect(classifyEmail({ ...base, fromEmail: 'a@b.com', subject: 'Re: Your paper', text: 'Please remove me from your list.' })).toBe('unsubscribe');
  });

  it('reads the failed address of a bounce', () => {
    expect(bouncedRecipients('Final-Recipient: rfc822; old.author@uni.edu\nAction: failed', headers())).toEqual(['old.author@uni.edu']);
    expect(bouncedRecipients("Your message wasn't delivered to someone@lab.org because the address couldn't be found.", headers())).toEqual(['someone@lab.org']);
    expect(bouncedRecipients('', headers({ 'x-failed-recipients': 'A@x.com, b@y.com' }))).toEqual(['a@x.com', 'b@y.com']);
  });

  it('drops the quoted earlier messages of a reply', () => {
    const text = 'Yes, please send the quote.\n\nThanks,\nAyesha\n\nOn Mon, 21 Dec 2026 at 10:00, MacWill <editor@macwill.com> wrote:\n> Dear Dr Ayesha,\n> We can help.';
    expect(stripQuoted(text)).toBe('Yes, please send the quote.\n\nThanks,\nAyesha');
    expect(stripQuoted('Sounds good\n-----Original Message-----\nFrom: x')).toBe('Sounds good');
  });

  it('puts Re: in front of the subject once', () => {
    expect(replySubject('Your paper')).toBe('Re: Your paper');
    expect(replySubject('RE: Your paper')).toBe('RE: Your paper');
    expect(replySubject('')).toBe('Re: (no subject)');
  });
});
