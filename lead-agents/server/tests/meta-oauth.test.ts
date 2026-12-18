import { describe, expect, it } from 'vitest';
import { chooseAdAccount, choosePage, DEFAULT_META_SCOPES, signMetaState, verifyMetaState } from '../src/lib/meta-oauth.js';

describe('Continue with Facebook', () => {
  it('accepts only a fresh state this server signed', () => {
    expect(verifyMetaState(signMetaState('brand-1'))).toBe('brand-1');
    expect(verifyMetaState(signMetaState('brand-1', Date.now() - 16 * 60_000))).toBeNull();
    const [, sig] = signMetaState('brand-1').split('.');
    const forged = Buffer.from(JSON.stringify({ b: 'brand-2', t: Date.now(), n: 'x' })).toString('base64url');
    expect(verifyMetaState(`${forged}.${sig}`)).toBeNull();
    expect(verifyMetaState('garbage')).toBeNull();
  });

  it('keeps the chosen Page, else prefers one with Instagram', () => {
    const pages = [
      { id: '1', name: 'No IG', instagramUserId: null, instagramUsername: null },
      { id: '2', name: 'With IG', instagramUserId: '9', instagramUsername: 'shop' },
    ];
    expect(choosePage(pages, '1')?.id).toBe('1');
    expect(choosePage(pages, null)?.id).toBe('2');
    expect(choosePage(pages, 'gone')?.id).toBe('2');
    expect(choosePage([], null)).toBeNull();
  });

  it('picks only an active ad account, and none is fine', () => {
    const accounts = [
      { id: '11', name: 'Closed', currency: 'USD', active: false },
      { id: '22', name: 'Live', currency: 'PKR', active: true },
    ];
    expect(chooseAdAccount(accounts, 'act_11')?.id).toBe('22');
    expect(chooseAdAccount(accounts, '22')?.id).toBe('22');
    expect(chooseAdAccount(accounts, null)?.id).toBe('22');
    expect(chooseAdAccount([], null)).toBeNull();
  });

  it('asks for posts, inbox, Instagram and ads permissions', () => {
    for (const scope of ['pages_manage_posts', 'pages_messaging', 'instagram_content_publish', 'instagram_manage_messages', 'ads_management']) expect(DEFAULT_META_SCOPES).toContain(scope);
  });
});
