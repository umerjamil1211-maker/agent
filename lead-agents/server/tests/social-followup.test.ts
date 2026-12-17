import { describe, expect, it } from 'vitest';
import { contactFromResults, looksLikePersonName, pickPosterProfile, profileFromPostUrl } from '../src/agents/social-followup.js';

describe('social lead follow-up', () => {
  it('only looks up real person names', () => {
    expect(looksLikePersonName('Sara Khan')).toBe(true);
    expect(looksLikePersonName('Abdul Saleem AK')).toBe(true);
    expect(looksLikePersonName('@sara_k')).toBe(false);
    expect(looksLikePersonName('Reddit post in r/dubai: a CRM')).toBe(false);
    expect(looksLikePersonName('Sara')).toBe(false);
    expect(looksLikePersonName(undefined)).toBe(false);
  });

  it('reads the profile from a LinkedIn post link', () => {
    expect(profileFromPostUrl('https://www.linkedin.com/posts/ali-raza-12_need-a-website-activity-7100-abcd')).toBe('https://www.linkedin.com/in/ali-raza-12');
    expect(profileFromPostUrl('https://www.google.com/goto?url=abc')).toBeNull();
  });

  it('accepts one same-name profile only for a post made on LinkedIn', () => {
    const results = [{ title: 'Abdul Saleem AK - Operations Manager - Gulf Scaffolding | LinkedIn', url: 'https://ae.linkedin.com/in/abdul-saleem-ak', snippet: 'Dubai' }];
    const poster = { name: 'Abdul Saleem AK', network: 'linkedin' };
    expect(pickPosterProfile(poster, results, 'q')?.url).toBe('https://www.linkedin.com/in/abdul-saleem-ak');
    expect(pickPosterProfile({ ...poster, network: 'reddit' }, results, 'q')).toBeNull();
    const twins = [...results, { title: 'Abdul Saleem AK - Teacher | LinkedIn', url: 'https://in.linkedin.com/in/abdul-saleem-ak-2', snippet: 'Kerala' }];
    expect(pickPosterProfile(poster, twins, 'q')).toBeNull();
  });

  it('takes a phone only from a result that names the business, never a social page', () => {
    const results = [
      { title: 'Gulf Shield Insurance | Facebook', url: 'https://www.facebook.com/gulfshield', snippet: 'Call 04 111 2222' },
      { title: 'Other company', url: 'https://other.ae', snippet: 'Call 04 333 4444' },
      { title: 'Gulf Shield Insurance - Contact', url: 'https://gulfshield.ae/contact', snippet: 'Gulf Shield Insurance, Dubai. Tel 050 555 6666, info@gulfshield.ae' },
    ];
    expect(contactFromResults('Gulf Shield Insurance', 'AE', results, 'q')).toMatchObject({ phone: '+971505556666', email: 'info@gulfshield.ae', sourceUrl: 'https://gulfshield.ae/contact' });
    expect(contactFromResults('Nobody Here', 'AE', results, 'q')).toBeNull();
  });
});
