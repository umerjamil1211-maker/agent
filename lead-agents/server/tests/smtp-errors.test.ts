import { describe, expect, it } from 'vitest';
import { classifySmtpError } from '../src/lib/mailer.js';

describe('classifySmtpError', () => {
  it('treats quota answers as a sending limit', () => {
    expect(classifySmtpError({ responseCode: 550, response: '550 5.4.5 Daily user sending quota exceeded' })).toBe('limit');
    expect(classifySmtpError({ responseCode: 421, response: '421 Too many messages, try again later' })).toBe('limit');
    expect(classifySmtpError({ responseCode: 554, response: '554 5.2.0 Sending limit exceeded' })).toBe('limit');
    expect(classifySmtpError({ responseCode: 452, response: '452 4.5.3 Too many recipients' })).toBe('limit');
  });
  it('treats a failed login as auth', () => {
    expect(classifySmtpError({ code: 'EAUTH', responseCode: 535, response: '535 Authentication failed' })).toBe('auth');
  });
  it('treats an unknown mailbox as a recipient problem', () => {
    expect(classifySmtpError({ responseCode: 550, response: '550 5.1.1 User unknown' })).toBe('recipient');
  });
  it('treats network errors as connection problems', () => {
    expect(classifySmtpError({ code: 'ETIMEDOUT', message: 'Connection timeout' })).toBe('connection');
  });
});
