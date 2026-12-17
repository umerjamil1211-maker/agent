import { describe, expect, it } from 'vitest';
import {
  accountsFromResults,
  candidateFromAccount,
  cleanSocialPlan,
  contactsFromSnippet,
  keepGoodAccounts,
  normalizeSocialUrl,
  socialName,
  socialQuery,
  type SocialAccount,
} from '../src/agents/social.js';
import type { BrandInfo } from '../src/lib/brands.js';

const brand = { name: 'Pixel Forge' } as BrandInfo;

describe('social media agent', () => {
  it('keeps account pages, drops posts, reels, groups and profile ids', () => {
    expect(normalizeSocialUrl('https://www.instagram.com/SmileDentalDXB/?hl=en')).toEqual({ network: 'instagram', url: 'https://www.instagram.com/smiledentaldxb/', handle: 'smiledentaldxb' });
    expect(normalizeSocialUrl('https://www.instagram.com/p/C1abc/')).toBeNull();
    expect(normalizeSocialUrl('https://www.instagram.com/reel/C1abc/')).toBeNull();
    expect(normalizeSocialUrl('https://m.facebook.com/BakeHouseDubai/about')).toEqual({ network: 'facebook', url: 'https://www.facebook.com/BakeHouseDubai', handle: 'BakeHouseDubai' });
    expect(normalizeSocialUrl('https://www.facebook.com/groups/123')).toBeNull();
    expect(normalizeSocialUrl('https://www.facebook.com/profile.php?id=1000')).toBeNull();
    expect(normalizeSocialUrl('https://example.com/x')).toBeNull();
  });

  it('reads the account name from the result title', () => {
    expect(socialName('Smile Dental Clinic (@smiledentaldxb) • Instagram photos and videos', 'instagram')).toBe('Smile Dental Clinic');
    expect(socialName('Bake House Dubai | Facebook', 'facebook')).toBe('Bake House Dubai');
    expect(socialName('Bake House Dubai - Home', 'facebook')).toBe('Bake House Dubai');
  });

  it('reads email, phone and a real website from the bio, not link-in-bio hosts', () => {
    const c = contactsFromSnippet('Opening soon in JLT! Book: hello@smiledental.ae · +971 4 234 5678 · linktr.ee/smile · www.smiledental.ae', 'AE');
    expect(c.emails).toEqual(['hello@smiledental.ae']);
    expect(c.phones).toEqual(['+97142345678']);
    expect(c.website).toBe('https://smiledental.ae');
    expect(contactsFromSnippet('Links: linktr.ee/bakehouse wa.me/97150').website).toBeUndefined();
  });

  it('turns results into accounts', () => {
    const accounts = accountsFromResults(
      [
        { title: 'Smile Dental Clinic (@smiledentaldxb) • Instagram photos and videos', url: 'https://www.instagram.com/smiledentaldxb/', snippet: 'New branch opening soon. hello@smiledental.ae' },
        { title: 'A post', url: 'https://www.instagram.com/p/xyz/', snippet: '' },
      ],
      '"dental clinic" United Arab Emirates',
      'AE',
    );
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ network: 'instagram', name: 'Smile Dental Clinic', emails: ['hello@smiledental.ae'], country: 'AE' });
  });

  it('plans: drops generic types, keeps team niches first', () => {
    const plan = cleanSocialPlan(
      [
        { niche: 'businesses', signals: [], why: '' },
        { niche: 'dental clinic', signals: ['opening soon', 'x'], why: 'New clinics need websites' },
      ],
      ['bakery'],
    );
    expect(plan.map((p) => p.niche)).toEqual(['bakery', 'dental clinic']);
    expect(plan[1]!.signals).toEqual(['opening soon']);
  });

  it('adds a signal word from the second round and the country', () => {
    const plan = { niche: 'dental clinic', signals: ['opening soon', 'new branch'], why: '' };
    expect(socialQuery(plan, 'AE', 1)).toBe('"dental clinic" United Arab Emirates');
    expect(socialQuery(plan, undefined, 2)).toBe('"dental clinic" "opening soon"');
    expect(socialQuery(plan, undefined, 3)).toBe('"dental clinic" "new branch"');
  });

  it('keeps only good fits whose name is printed, never the brand itself', () => {
    const account = (name: string): SocialAccount => ({
      network: 'facebook',
      url: `https://www.facebook.com/${name.replace(/\s/g, '')}`,
      handle: name,
      name,
      title: `${name} | Facebook`,
      snippet: 'Bakery in Dubai, now open',
      query: 'q',
      emails: [],
      phones: [],
    });
    const accounts = [account('Bake House'), account('Pixel Forge'), account('Cake Co')];
    const kept = keepGoodAccounts(
      [
        { index: 1, fit: 85, business: 'Bake House', country: 'AE', reason: 'New bakery needs a website' },
        { index: 2, fit: 90, business: 'Pixel Forge', country: '', reason: 'x' },
        { index: 3, fit: 80, business: 'Invented Name', country: '', reason: 'x' },
      ],
      accounts,
      brand,
    );
    expect(kept.map((k) => k.business)).toEqual(['Bake House']);
    expect(candidateFromAccount(kept[0]!)).toMatchObject({ company: 'Bake House', country: 'AE', sourceTitle: 'Bake House (Facebook page)' });
  });
});
