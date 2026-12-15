import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({ prisma: {} }));

import {
  attachProfile,
  businessProfilesFromResults,
  candidateFromProfile,
  cleanPlan,
  keepGoodFits,
  linkedinQuery,
  type BusinessProfile,
} from '../src/agents/linkedin/prospector.js';
import type { BrandInfo } from '../src/lib/brands.js';
import { prospectFromCandidate } from '../src/orchestrator/web.js';

const brand: BrandInfo = {
  id: 'brand_it',
  name: 'Pixel Forge',
  websiteUrl: 'https://pixelforge.ae',
  categoryId: 'cat_it',
  categoryName: 'IT & web development',
  engine: 'web',
  services: [{ key: 'web_design', name: 'Web design' }],
  senderName: 'The Pixel Forge team',
  address: null,
  logoUrl: null,
  instructions: { category: {}, brand: {} },
  summary: 'A Dubai web agency building websites for restaurants and clinics.',
  idealCustomers: ['restaurants opening new branches', 'private clinics'],
  buyingSignals: ['opening a new branch'],
};

describe('LinkedIn prospector plan', () => {
  it('drops generic and duplicate niches, cleans roles, and keeps the team’s niches first', () => {
    const plan = cleanPlan(
      [
        { niche: 'restaurant group', roles: ['Founder', '"CEO"', 'founder'], why: 'New branches need sites' },
        { niche: 'Restaurant Group', roles: ['owner'], why: 'dup' },
        { niche: 'businesses', roles: ['owner'], why: 'too generic' },
        { niche: 'dental clinic', roles: [], why: 'no roles' },
      ],
      ['private schools'],
    );
    expect(plan.map((p) => p.niche)).toEqual(['private schools', 'restaurant group']);
    expect(plan[1]!.roles).toEqual(['Founder', 'CEO', 'founder']);
  });

  it('builds a search for the buyer titles in the niche and market, rotating titles by round', () => {
    const plan = { niche: 'dental clinic', roles: ['owner', 'founder', 'clinic manager'], why: '' };
    expect(linkedinQuery(plan, 'AE', 1)).toBe('("owner" OR "founder" OR "clinic manager") "dental clinic" United Arab Emirates');
    expect(linkedinQuery(plan, undefined, 2)).toBe('("clinic manager" OR "owner" OR "founder") "dental clinic"');
  });
});

describe('LinkedIn prospector profiles', () => {
  const results = [
    { title: 'Sara Khan - Founder - Spice Route Restaurants | LinkedIn', url: 'https://ae.linkedin.com/in/sarakhan?trk=x', snippet: 'Founder at Spice Route Restaurants · Dubai, United Arab Emirates · 500+ connections' },
    { title: 'Ali Raza - Open to work | LinkedIn', url: 'https://www.linkedin.com/in/aliraza', snippet: 'Looking for a job in marketing' },
    { title: 'Spice Route Restaurants | LinkedIn', url: 'https://www.linkedin.com/company/spice-route', snippet: 'Company page' },
    { title: 'Sara Khan - Founder - Spice Route Restaurants | LinkedIn', url: 'https://www.linkedin.com/in/sarakhan', snippet: 'duplicate' },
  ];

  it('keeps personal profiles of people who could buy, once each', () => {
    const profiles = businessProfilesFromResults(results, 'q', 'AE');
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({ url: 'https://www.linkedin.com/in/sarakhan', name: 'Sara Khan', headline: 'Founder · Spice Route Restaurants', country: 'AE' });
  });

  it('keeps only good fits whose company is printed in the result', () => {
    const profiles: BusinessProfile[] = [
      ...businessProfilesFromResults(results, 'q', 'AE'),
      { url: 'https://www.linkedin.com/in/omar', name: 'Omar Said', headline: 'CEO', snippet: 'CEO · Dubai', title: 'Omar Said - CEO | LinkedIn', query: 'q' },
      { url: 'https://www.linkedin.com/in/rival', name: 'Nina Roy', headline: 'Founder · Web Studio', snippet: 'Web Studio', title: 'Nina Roy - Founder - Web Studio | LinkedIn', query: 'q' },
    ];
    const kept = keepGoodFits(
      [
        { index: 1, fit: 88, company: 'Spice Route Restaurants', role: 'Founder', country: 'AE', reason: 'Runs a growing restaurant group' },
        { index: 2, fit: 90, company: 'Gulf Holdings', role: 'CEO', country: '', reason: 'Invented company' },
        { index: 3, fit: 10, company: 'Web Studio', role: 'Founder', country: '', reason: 'Competitor' },
      ],
      profiles,
      brand,
    );
    expect(kept.map((k) => k.name)).toEqual(['Sara Khan']);
    expect(kept[0]).toMatchObject({ fit: 88, company: 'Spice Route Restaurants', country: 'AE' });

    const candidate = candidateFromProfile(kept[0]!);
    const prospect = prospectFromCandidate(candidate);
    attachProfile(prospect, kept[0]!);
    expect(prospect.author).toMatchObject({ name: 'Sara Khan', institution: 'Spice Route Restaurants', country: 'AE' });
    expect(prospect.linkedin).toMatchObject({ url: 'https://www.linkedin.com/in/sarakhan', confidence: 'high' });
    expect(prospect.sources[0]).toMatchObject({ type: 'LINKEDIN', url: 'https://www.linkedin.com/in/sarakhan' });
    expect(prospect.discoveredVia).toBe('linkedin');
  });
});
