import { describe, expect, it } from 'vitest';
import {
  candidateFromPost,
  cleanIntentPlan,
  askIsPrinted,
  intentQuery,
  isSellerAd,
  matchService,
  keepBuyers,
  normalizePostUrl,
  postAuthor,
  postLeadName,
  postsFromResults,
  properName,
  reachablePost,
  type SocialPost,
} from '../src/agents/social-posts.js';
import { normalizeSocialUrl, socialName } from '../src/agents/social.js';
import type { BrandInfo } from '../src/lib/brands.js';
import { normalizeNetworks } from '../src/lib/socials.js';

const brand = { name: 'Pixel Forge' } as BrandInfo;

describe('social networks', () => {
  it('keeps known networks in order and reads twitter as x', () => {
    expect(normalizeNetworks(['reddit', 'Twitter', 'facebook', 'myspace', 'facebook'])).toEqual(['facebook', 'x', 'reddit']);
    expect(normalizeNetworks(undefined)).toEqual([]);
  });

  it('finds X and TikTok business pages, not their posts', () => {
    expect(normalizeSocialUrl('https://twitter.com/BakeHouseDXB')).toEqual({ network: 'x', url: 'https://x.com/BakeHouseDXB', handle: 'bakehousedxb' });
    expect(normalizeSocialUrl('https://x.com/BakeHouseDXB/status/1789000000000')).toBeNull();
    expect(normalizeSocialUrl('https://x.com/search?q=x')).toBeNull();
    expect(normalizeSocialUrl('https://www.tiktok.com/@bakehouse.dxb?lang=en')).toEqual({ network: 'tiktok', url: 'https://www.tiktok.com/@bakehouse.dxb', handle: 'bakehouse.dxb' });
    expect(normalizeSocialUrl('https://www.tiktok.com/@bakehouse.dxb/video/7300000000000')).toBeNull();
    expect(socialName('Bake House (@BakeHouseDXB) / X', 'x')).toBe('Bake House');
    expect(socialName('Bake House Dubai (@bakehouse.dxb) Official | TikTok', 'tiktok')).toBe('Bake House Dubai');
  });
});

describe('buying posts agent', () => {
  it('keeps single posts on every network, not profiles or groups', () => {
    expect(normalizePostUrl('https://twitter.com/sara_k/status/1789000000000?s=20')).toEqual({ network: 'x', url: 'https://x.com/sara_k/status/1789000000000', handle: 'sara_k' });
    expect(normalizePostUrl('https://x.com/sara_k')).toBeNull();
    expect(normalizePostUrl('https://www.instagram.com/p/C1abcDE/')).toEqual({ network: 'instagram', url: 'https://www.instagram.com/p/C1abcDE/', handle: undefined });
    expect(normalizePostUrl('https://www.instagram.com/bakehouse/p/C1abcDE/')?.handle).toBe('bakehouse');
    expect(normalizePostUrl('https://www.facebook.com/groups/dubaibiz/posts/12345/')).toEqual({ network: 'facebook', url: 'https://www.facebook.com/groups/dubaibiz/posts/12345/', place: 'group dubaibiz' });
    expect(normalizePostUrl('https://www.facebook.com/BakeHouse/posts/pfbid0abc')).toEqual({ network: 'facebook', url: 'https://www.facebook.com/BakeHouse/posts/pfbid0abc', handle: 'BakeHouse' });
    expect(normalizePostUrl('https://www.facebook.com/permalink.php?story_fbid=11&id=22')?.url).toBe('https://www.facebook.com/permalink.php?story_fbid=11&id=22');
    expect(normalizePostUrl('https://www.facebook.com/BakeHouse')).toBeNull();
    expect(normalizePostUrl('https://www.reddit.com/r/dubai/comments/abc12/need_a_website_for_my_shop/')).toEqual({
      network: 'reddit',
      url: 'https://www.reddit.com/r/dubai/comments/abc12/need_a_website_for_my_shop/',
      place: 'r/dubai',
    });
    expect(normalizePostUrl('https://www.reddit.com/r/dubai/')).toBeNull();
    expect(normalizePostUrl('https://www.linkedin.com/posts/ali-raza-12_need-a-website-activity-7100-abcd')?.handle).toBe('ali-raza-12');
    expect(normalizePostUrl('https://www.tiktok.com/@sara/video/7300000000000')?.handle).toBe('sara');
  });

  it('reads the poster from the result title', () => {
    expect(postAuthor('Sara Khan on X: "Need a website for my bakery, any recommendations?" / X')).toBe('Sara Khan');
    expect(postAuthor('Ali Raza on LinkedIn: Looking for a web developer')).toBe('Ali Raza');
    expect(postAuthor('Looking for a web developer : r/dubai')).toBeUndefined();
    expect(postAuthor('r/dubai on Reddit: need a website')).toBeUndefined();
    expect(postAuthor("Kavish Nijhawan's Post")).toBe('Kavish Nijhawan');
  });

  it('keeps search redirect links only when the search was limited to a network', () => {
    const goto = 'https://www.google.com/goto?url=CAESwwEBxCJF1zVd8sb2';
    const results = [
      { title: "Kavish Nijhawan's Post", url: goto, snippet: "I'm looking for a web developer for an upcoming brand" },
      { title: "Kavish Nijhawan's Post", url: `${goto}XYZ`, snippet: "I'm looking for a web developer for an upcoming brand" },
    ];
    const posts = postsFromResults(results, 'q', 'AE', 'linkedin');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ network: 'linkedin', url: goto, author: 'Kavish Nijhawan' });
    expect(postsFromResults(results, 'q', 'AE')).toHaveLength(0);
    expect(postsFromResults([{ title: 't', url: 'https://www.google.com/search?q=x', snippet: '' }], 'q', 'AE', 'linkedin')).toHaveLength(0);
  });

  it('reads contacts printed in the post', () => {
    const [post] = postsFromResults(
      [{ title: 'Sara Khan on X: "Need a website for my bakery"', url: 'https://x.com/sara_k/status/1789000000000', snippet: 'DM or email sara@sweetcrumbs.ae / 050 123 4567' }],
      '"need a website" United Arab Emirates',
      'AE',
    );
    expect(post).toMatchObject({ network: 'x', author: 'Sara Khan', emails: ['sara@sweetcrumbs.ae'], phones: ['+971501234567'], country: 'AE' });
  });

  it('plans short topics buyers ask for, never the seller voice', () => {
    const plan = cleanIntentPlan(
      [
        { topic: 'Website', service: 'Web design' },
        { topic: 'need a website', service: 'Web design' },
        { topic: 'we build websites', service: 'Web design' },
        { topic: 'ERP solutions', service: 'ERP' },
        { topic: '"looking for a logo designer"', service: 'Branding' },
        { topic: 'CRM', service: 'CRM' },
      ],
      ['need someone to build an app', 'website'],
    );
    expect(plan.map((p) => p.topic)).toEqual(['app', 'website', 'logo designer', 'crm']);
  });

  it('asks with other words each round and uses the short country name', () => {
    const plan = { topic: 'erp', service: 'ERP' };
    expect(intentQuery(plan, 'AE', 1)).toBe('("looking for" OR "need a" OR "need an" OR "need someone") "erp" UAE');
    expect(intentQuery(plan, 'QA', 2)).toBe('("recommend" OR "any suggestions" OR "anyone know" OR "who can") "erp" Qatar');
    expect(intentQuery(plan, undefined, 1)).toBe('("looking for" OR "need a" OR "need an" OR "need someone") "erp"');
  });

  const post = (over: Partial<SocialPost> = {}): SocialPost => ({
    network: 'x',
    url: 'https://x.com/sara_k/status/1',
    handle: 'sara_k',
    author: 'Sara Khan',
    title: 'Sara Khan on X: "Need a website for Sweet Crumbs bakery"',
    snippet: 'Any recommendations? email sara@sweetcrumbs.ae',
    query: 'q',
    emails: ['sara@sweetcrumbs.ae'],
    phones: [],
    ...over,
  });

  it('keeps buyers only, with printed names', () => {
    const verdict = { index: 1, voice: 'buyer', ask: 'Need a website for Sweet Crumbs bakery', service: 'Web design', buyer: true, fit: 85, poster: 'Sara Khan', business: 'Sweet Crumbs', need: 'a bakery website', country: 'AE', reason: 'Wants a site' };
    const kept = keepBuyers(
      [verdict, { ...verdict, index: 2, buyer: false }, { ...verdict, index: 3, fit: 40 }, { ...verdict, index: 4, business: 'Invented Co', poster: 'Nobody' }],
      [post(), post({ url: 'u2' }), post({ url: 'u3' }), post({ url: 'u4', author: undefined })],
      brand,
    );
    expect(kept.map((k) => k.url)).toEqual(['https://x.com/sara_k/status/1', 'u4']);
    expect(kept[0]).toMatchObject({ business: 'Sweet Crumbs', poster: 'Sara Khan', country: 'AE' });
    expect(kept[1]).toMatchObject({ business: '', poster: '' });
    expect(postLeadName(kept[1]!)).toBe('@sara_k');
  });

  const cisco = post({
    network: 'facebook',
    title: 'Cisco Catalyst Switches, Routers, SFPs, Servers, and Wireless APs',
    snippet: '+971 58 237 6438 ✅ Cisco Catalyst Switches Available ... ... Cisco Routers ISR Cisco SFP 1G - 10G 51- Commercial Bank of Dubai Building ... Looking for product…',
  });

  it('drops seller adverts before the model, keeps real requests', () => {
    expect(isSellerAd(cisco)).toBe(true);
    expect(isSellerAd(post({ title: 'Web Design Dubai', snippet: 'We build websites for small businesses. Get a free quote! Call us now 050 1234567' }))).toBe(true);
    expect(isSellerAd(post({ title: 'ERP Software UAE', snippet: 'Looking for an ERP? Contact us today for a free demo. Our solutions fit every business.' }))).toBe(true);
    expect(isSellerAd(post({ title: 'Ali Raza on LinkedIn', snippet: 'Hire me! I will design your logo. My portfolio: dribbble.com/ali' }))).toBe(true);
    expect(isSellerAd(post())).toBe(false);
    expect(isSellerAd(post({ title: 'ERP for scaffolding rental : r/dubai', snippet: 'We are looking for an ERP for our scaffolding rental business. Any recommendations? Budget available.' }))).toBe(false);
    expect(isSellerAd(post({ title: 'Need CRM', snippet: 'Can anyone recommend a CRM for a dental clinic in Dubai? Is there a free trial anywhere?' }))).toBe(false);
  });

  it('keeps a buyer only when the model speaks as a buyer and quotes words printed in the post', () => {
    const verdict = { index: 1, voice: 'buyer', ask: 'Need a website for Sweet Crumbs bakery', service: 'Web design', buyer: true, fit: 85, poster: 'Sara Khan', business: '', need: 'a website', country: '', reason: 'r' };
    expect(keepBuyers([verdict], [post()], brand)).toHaveLength(1);
    expect(keepBuyers([{ ...verdict, voice: 'seller' }], [post()], brand)).toHaveLength(0);
    expect(keepBuyers([{ ...verdict, ask: 'I urgently need a full ecommerce store' }], [post()], brand)).toHaveLength(0);
    expect(keepBuyers([{ ...verdict, ask: '' }], [post()], brand)).toHaveLength(0);
    expect(keepBuyers([{ ...verdict, ask: 'Looking for product' }], [cisco], brand)).toHaveLength(0);
    expect(askIsPrinted('Cisco Catalyst Switches Available', cisco)).toBe(false);
  });

  it('keeps only people who need one of the brand services', () => {
    const shop = { name: 'Pixel Forge', services: [{ key: 'web_design', name: 'Web design' }, { key: 'crm', name: 'CRM software' }] } as BrandInfo;
    expect(matchService('Web design', shop)).toBe('Web design');
    expect(matchService('web design', shop)).toBe('Web design');
    expect(matchService('CRM', shop)).toBe('CRM software');
    expect(matchService('Cisco routers', shop)).toBe('');
    expect(matchService('', shop)).toBe('');
    expect(matchService('Anything', { services: [{ key: 'services', name: 'Our services' }] })).toBe('Anything');
    const verdict = { index: 1, voice: 'buyer', ask: 'Need a website for Sweet Crumbs bakery', service: 'Web design', buyer: true, fit: 85, poster: 'Sara Khan', business: '', need: 'a website', country: '', reason: 'r' };
    expect(keepBuyers([verdict], [post()], shop)[0]).toMatchObject({ service: 'Web design' });
    expect(keepBuyers([{ ...verdict, service: 'Plumbing' }], [post()], shop)).toHaveLength(0);
    expect(keepBuyers([{ ...verdict, service: '' }], [post()], shop)).toHaveLength(0);
    expect(askIsPrinted('looking for an ERP for our scaffolding ... rental business', post({ snippet: 'We are looking for an ERP for our scaffolding rental business.' }))).toBe(true);
  });

  it('keeps real business names, not descriptions', () => {
    const text = 'Need a simple CRM for my small insurance business. We are Gulf Shield Insurance in Dubai';
    expect(properName('Gulf Shield Insurance', text)).toBe('Gulf Shield Insurance');
    expect(properName('Small insurance business', text)).toBe('');
    expect(properName('small insurance business', text)).toBe('');
    expect(properName('501 c 3 non-profit organization', '501 c 3 non-profit organization')).toBe('');
    expect(properName('Outbound sales agency', 'Outbound sales agency needs a dialer')).toBe('');
  });

  it('turns a buyer post into a lead: a person keeps the post contacts, a business gets its site looked up', () => {
    const base = { ...post(), fit: 85, poster: 'Sara Khan', business: '', need: 'a bakery website', service: '', reason: 'r' };
    const person = candidateFromPost(base);
    expect(person).toMatchObject({ company: 'Sara Khan', email: 'sara@sweetcrumbs.ae', noSiteSearch: true, signal: 'Asked on X (Twitter) for a bakery website' });
    expect(person.keepWithoutContact).toBe(true);
    const anonymous = { ...base, network: 'reddit' as const, handle: undefined, poster: '', place: 'r/dubai', need: 'a CRM for a dental clinic' };
    expect(postLeadName(anonymous)).toBe('Reddit post in r/dubai: a CRM for a dental clinic');
    const business = candidateFromPost({ ...base, business: 'Sweet Crumbs' });
    expect(business).toMatchObject({ company: 'Sweet Crumbs', person: 'Sara Khan', noSiteSearch: false });
    expect(reachablePost({ ...base, emails: [] })).toBe(false);
    expect(reachablePost({ ...base, emails: [], business: 'Sweet Crumbs' })).toBe(true);
  });
});
