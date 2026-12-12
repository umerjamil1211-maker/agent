import { describe, expect, it } from 'vitest';
import { LoginThrottle, clearedSessionCookie, hashPassword, parseCookies, sessionCookie, verifyPassword } from '../src/lib/auth.js';

describe('password hashing', () => {
  it('verifies the right password and rejects others', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('correct horse batterY', hash)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same password')).not.toBe(await hashPassword('same password'));
  });
});

describe('cookies', () => {
  it('parses the session cookie among others', () => {
    expect(parseCookies('a=1; mw_session=abc%2Fdef; b=2').mw_session).toBe('abc/def');
    expect(parseCookies(undefined)).toEqual({});
  });

  it('sets an HttpOnly, SameSite=Lax cookie and clears it', () => {
    const set = sessionCookie('tok', { secure: false });
    expect(set).toContain('HttpOnly');
    expect(set).toContain('SameSite=Lax');
    expect(set).not.toContain('Secure');
    expect(sessionCookie('tok', { secure: true })).toContain('Secure');
    expect(clearedSessionCookie(false)).toContain('Max-Age=0');
  });
});

describe('LoginThrottle', () => {
  it('blocks after the limit and clears on success', () => {
    const t = new LoginThrottle(3, 60_000);
    t.fail('ip');
    t.fail('ip');
    expect(t.retryAfter('ip')).toBe(0);
    t.fail('ip');
    expect(t.retryAfter('ip')).toBeGreaterThan(0);
    t.clear('ip');
    expect(t.retryAfter('ip')).toBe(0);
  });
});
