import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({ prisma: {} }));

import { cleanCampaign, cleanPosts } from '../src/agents/marketer.js';
import { adAccountPath, budgetAmount, formBody, igField, metaConfigured, parseInsights, targetingFor } from '../src/lib/meta.js';

describe('Meta helpers', () => {
  it('normalises the ad account and converts budgets to Meta units', () => {
    expect(adAccountPath('123456')).toBe('act_123456');
    expect(adAccountPath('act_123456')).toBe('act_123456');
    expect(budgetAmount(20, 'USD')).toBe(2000);
    expect(budgetAmount(1500, 'PKR')).toBe(150000);
    expect(budgetAmount(1000, 'JPY')).toBe(1000);
  });

  it('needs an ad account, Page and token', () => {
    expect(metaConfigured({ adAccountId: '1', pageId: '2', accessTokenEnc: 'x' })).toBe(true);
    expect(metaConfigured({ adAccountId: '1', pageId: null, accessTokenEnc: 'x' })).toBe(false);
  });

  it('sends objects as JSON form fields and skips empty values', () => {
    const body = formBody({ name: 'A', special_ad_categories: [], status: 'PAUSED', skip: undefined });
    expect(body.get('special_ad_categories')).toBe('[]');
    expect(body.has('skip')).toBe(false);
  });

  it('targets the approved audience on Facebook, and Instagram only when linked', () => {
    const t = targetingFor({ countries: ['AE'], ageMin: 16, ageMax: 70 }, [{ name: 'Real estate', id: '6003' }, { name: 'Unknown' }], false);
    expect(t).toMatchObject({ geo_locations: { countries: ['AE'] }, age_min: 18, age_max: 65, publisher_platforms: ['facebook'], targeting_automation: { advantage_audience: 0 } });
    expect(t.flexible_spec).toEqual([{ interests: [{ id: '6003', name: 'Real estate' }] }]);
    expect(targetingFor({ countries: [], ageMin: 25, ageMax: 45 }, [], true).publisher_platforms).toEqual(['facebook', 'instagram']);
    expect(igField('v21.0')).toBe('instagram_actor_id');
    expect(igField('v22.0')).toBe('instagram_user_id');
  });

  it('reads insights, counting lead and contact actions', () => {
    const i = parseInsights({ spend: '12.5', impressions: '3400', clicks: '80', ctr: '2.35', cpc: '0.16', actions: [{ action_type: 'lead', value: '3' }, { action_type: 'link_click', value: '80' }] });
    expect(i).toMatchObject({ spend: 12.5, impressions: 3400, clicks: 80, leads: 3, reach: 0 });
  });
});

describe('AI marketer output', () => {
  it('clamps ages, dedupes interests and drops empty ads', () => {
    const c = cleanCampaign({
      name: 'Clinics UAE',
      summary: 's',
      audience: 'a',
      angle: 'g',
      interests: ['Dentistry', 'Dentistry', 'x'],
      ageMin: 12,
      ageMax: 90,
      schedule: 'run',
      tips: ['t1'],
      ads: [
        { headline: 'Book more patients', primaryText: 'Your clinic site should fill your calendar.', description: 'Free audit', cta: 'GET_QUOTE', imageBrief: 'dentist' },
        { headline: '', primaryText: 'no headline', description: '', cta: 'LEARN_MORE', imageBrief: '' },
      ],
    });
    expect(c).toMatchObject({ ageMin: 18, ageMax: 65, interests: [{ name: 'Dentistry' }] });
    expect(c.ads).toHaveLength(1);
  });

  it('schedules posts on the planned day and time, only on chosen platforms', () => {
    const from = new Date(2026, 11, 15, 9, 0);
    const posts = cleanPosts(
      [
        { day: 1, time: '18:30', platform: 'facebook', text: 'Tip of the day', imageBrief: '' },
        { day: 2, time: 'evening', platform: 'instagram', text: 'Not chosen', imageBrief: '' },
      ],
      7,
      ['facebook'],
      from,
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]!.scheduledFor).toEqual(new Date(2026, 11, 16, 18, 30));
  });
});
