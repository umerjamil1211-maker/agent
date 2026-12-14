import { describe, expect, it } from 'vitest';
import { cleanTrialName, europePmcArticle, pickSources, rorNameFits, trialPeople, type CtStudy } from '../src/agents/researcher/discovery.js';
import { harvestContacts } from '../src/agents/scout.js';
import { cleanPlan, normalizeWebsite, readSitePage, type StrategyPlan } from '../src/agents/strategist.js';
import type { Prospect } from '../src/orchestrator/types.js';

describe('ClinicalTrials.gov people', () => {
  it('cleans titles and degrees out of contact names', () => {
    expect(cleanTrialName('Jane Doe, MD')).toBe('Jane Doe');
    expect(cleanTrialName('Dr. Ahmed Al-Harbi, PhD (Principal Investigator)')).toBe('Ahmed Al-Harbi');
    expect(cleanTrialName('imran Professor, Faculty of Rehabilitation, PhD')).toBe('imran');
  });

  it('keeps people with their own contacts, investigators first, and drops desks and one-word names', () => {
    const study: CtStudy = {
      protocolSection: {
        sponsorCollaboratorsModule: { leadSponsor: { name: 'Riphah International University' } },
        contactsLocationsModule: {
          overallOfficials: [{ name: 'Hina Gul, PhD', role: 'PRINCIPAL_INVESTIGATOR', affiliation: 'Riphah International University' }],
          centralContacts: [
            { name: 'imran Professor, Faculty of Rehabilitation, PhD', phone: '03324390125', email: 'imran.amjad@riphah.edu.pk' },
            { name: 'Study Coordinator', email: 'trials@riphah.edu.pk' },
          ],
          locations: [{ country: 'Pakistan', facility: 'Ganga Ram Hospital', contacts: [{ name: 'Hina Gul assistant professor, PhD', phone: '03214979172', email: 'hina.gul@riphah.edu.pk' }] }],
        },
      },
    };
    const people = trialPeople(study);
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ name: 'Hina Gul', email: 'hina.gul@riphah.edu.pk', phone: '03214979172', investigator: true });
  });

  it('does not give a person an address that names someone else', () => {
    const study: CtStudy = {
      protocolSection: { contactsLocationsModule: { centralContacts: [{ name: 'Sara Khan', role: 'CONTACT', email: 'ali.raza@uni.edu.sa' }] } },
    };
    expect(trialPeople(study)[0]?.email).toBeUndefined();
  });
});

describe('Europe PMC records', () => {
  it('reads authors, ORCIDs and affiliation emails', () => {
    const article = europePmcArticle({
      pmid: '43048295',
      doi: '10.1177/22799036261494485',
      title: 'Optimizing diabetes self management education.',
      firstPublicationDate: '2026-10-20',
      journalInfo: { journal: { title: 'Journal of public health research' } },
      authorList: {
        author: [
          { firstName: 'Daniyal', lastName: 'Javed', authorId: { type: 'ORCID', value: '0009-0007-6750-0623' }, authorAffiliationDetailsList: { authorAffiliation: [{ affiliation: 'Faisalabad Medical University, Pakistan. daniyal.javed@fmu.edu.pk' }] } },
        ],
      },
    });
    expect(article).toMatchObject({ pmid: '43048295', title: 'Optimizing diabetes self management education', journal: 'Journal of public health research' });
    expect(article?.authors[0]).toMatchObject({ name: 'Daniyal Javed', orcid: '0009-0007-6750-0623', emails: ['daniyal.javed@fmu.edu.pk'] });
  });
});

describe('pickSources', () => {
  it('keeps the catalogue order and falls back to every source', () => {
    expect(pickSources(['pubmed', 'openalex']).map((s) => s.key)).toEqual(['openalex', 'pubmed']);
    expect(pickSources([]).length).toBe(5);
    expect(pickSources(['nonsense']).length).toBe(5);
  });
});

describe('harvestContacts', () => {
  const prospect = (harvested: Prospect['harvested']): Prospect => ({
    key: 'k',
    author: { name: 'Hina Gul', correspondingConfirmed: true },
    paper: { title: 'Trial', source: 'clinicaltrials', topics: [] },
    isBookAuthor: false,
    sources: [],
    enrichAttempts: 1,
    harvested,
  });

  it('records a trial phone and email with the clinical-trial source', async () => {
    const p = prospect({ email: 'hina.gul@riphah.edu.pk', phone: '+923214979172', raw: 'Hina Gul', sourceUrl: 'https://clinicaltrials.gov/study/NCT1', sourceType: 'CLINICAL_TRIAL' });
    expect(await harvestContacts([p], async () => true)).toBe(1);
    expect(p.email).toMatchObject({ value: 'hina.gul@riphah.edu.pk', sourceType: 'CLINICAL_TRIAL' });
    expect(p.phone).toMatchObject({ value: '+923214979172', sourceType: 'CLINICAL_TRIAL' });
    expect(p.fastLane).toBe(true);
  });

  it('keeps a printed phone even without an email; the researcher still looks for the email', async () => {
    const p = prospect({ phone: '+923214979172', raw: 'Hina Gul', sourceUrl: 'https://clinicaltrials.gov/study/NCT1', sourceType: 'CLINICAL_TRIAL' });
    expect(await harvestContacts([p], async () => true)).toBe(0);
    expect(p.phone?.value).toBe('+923214979172');
    expect(p.fastLane).toBeUndefined();
  });
});

describe('Source strategist', () => {
  it('reads page text and the same-site service links', () => {
    const html = `<html><head><title>Acme Editing</title><meta name="description" content="Editing for researchers"></head><body>
      <nav><a href="/services/editing">Editing services</a><a href="/login">Log in</a><a href="https://other.com/about">Other</a><a href="/blog/post">Blog</a></nav>
      <h1>We edit manuscripts</h1><p>Scientific editing for non-native English authors.</p><script>var x = 1</script></body></html>`;
    const { page, links } = readSitePage(html, 'https://acme.com/');
    expect(page.title).toBe('Acme Editing');
    expect(page.text).toContain('Editing for researchers');
    expect(page.text).toContain('## We edit manuscripts');
    expect(page.text).not.toContain('var x');
    expect(links).toEqual(['https://acme.com/services/editing']);
  });

  it('normalises a website address', () => {
    expect(normalizeWebsite('macwillpublishers.com/')).toBe('https://macwillpublishers.com');
    expect(() => normalizeWebsite('localhost')).toThrow();
  });

  it('cleans the model plan: subjects only, Gulf markets, every source judged, no scraping ideas', () => {
    const plan: StrategyPlan = {
      businessName: 'MacWill',
      summary: 's',
      offerings: [],
      idealCustomers: [],
      buyingSignals: [],
      topics: ['Public Health', 'manuscript', 'preprint', 'case report', '“oncology”', 'public health'],
      countries: ['sa', 'PK', 'AE'],
      engine: 'papers',
      engineReason: 'authors',
      queries: [],
      sources: [{ key: 'pubmed', use: true, priority: 1.4, reason: 'medical' }],
      ideas: [
        { name: 'ResearchGate', url: 'https://researchgate.net', why: '', leads: '' },
        { name: 'bioRxiv and medRxiv', url: 'https://www.biorxiv.org, https://www.medrxiv.org', why: 'preprints', leads: 'authors' },
        { name: 'Departments', url: 'https://www.google.com/search?q=x', why: '', leads: '' },
      ],
    };
    const clean = cleanPlan(plan);
    expect(clean.topics).toEqual(['public health', 'oncology']);
    expect(clean.countries).toEqual(['SA', 'AE']);
    expect(clean.sources).toHaveLength(5);
    expect(clean.sources[0]).toMatchObject({ key: 'pubmed', use: true, priority: 1 });
    expect(clean.ideas).toEqual([{ name: 'bioRxiv and medRxiv', url: 'https://www.biorxiv.org', why: 'preprints', leads: 'authors' }]);
  });
});

describe('rorNameFits', () => {
  it('rejects a ROR match that shares only the country or generic words', () => {
    expect(rorNameFits('Al Qassimi Hospital, United Arab Emirates', ['Intel (United Arab Emirates)'])).toBe(false);
    expect(rorNameFits('Medical Manager, Saudi Arabia', ['Acwa (Saudi Arabia)'])).toBe(false);
    expect(rorNameFits('Prince Sultan Military Medical City, Saudi Arabia', ['Prince Sultan Military Medical City'])).toBe(true);
    expect(rorNameFits('King Abdulaziz University, Saudi Arabia', ['KAU', 'King Abdulaziz University'])).toBe(true);
  });
});
