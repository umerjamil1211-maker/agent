import { describe, expect, it } from 'vitest';
import { createResearcher, readFacultyEvidence } from '../src/providers/research.js';
import { ProviderHttp } from '../src/providers/http.js';

const author = { id: 'https://openalex.org/A1', display_name: 'Aisha Example', orcid: 'https://orcid.org/0000-0001-2345-6789', last_known_institutions: [{ display_name: 'Example University', country_code: 'AE' }] };
const work = { id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1234/abc', title: 'Solar energy', publication_year: 2025, authorships: [{ author, institutions: [{ country_code: 'AE' }] }] };

function researcher() {
  return createResearcher({ http: new ProviderHttp({ fetchImpl: async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.openalex.org' && url.pathname === '/works') return Response.json({ results: [work, work] });
    if (url.hostname === 'api.openalex.org' && url.pathname === '/authors/A1') return Response.json(author);
    if (url.hostname === 'api.crossref.org') return Response.json({ message: { DOI: '10.1234/abc', title: ['Solar energy verified'], published: { 'date-parts': [[2025]] } } });
    if (url.hostname === 'eutils.ncbi.nlm.nih.gov') return Response.json({ esearchresult: { idlist: ['12345'] } });
    throw new Error(`Unexpected provider request: ${url.host}${url.pathname}`);
  } }) });
}

describe('Lead Researcher', () => {
  it('deduplicates discovery authors and caps the requested pilot', async () => {
    const seeds = await researcher().discover({ requestId: 'pilot', countries: ['AE'], discipline: 'solar', limit: 1 });
    expect(seeds).toEqual([{ authorId: 'A1' }]);
  });
  it('requests only the work fields it parses, so a discovery page stays inside the provider budget', async () => {
    const queries: string[] = [];
    const bounded = createResearcher({ http: new ProviderHttp({ fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.openalex.org' && url.pathname === '/works') { queries.push(url.search); return Response.json({ results: [work] }); }
      throw new Error(`Unexpected provider request: ${url.host}${url.pathname}`);
    } }) });
    await bounded.discover({ requestId: 'pilot', countries: ['AE'], discipline: 'solar', limit: 1 });
    const select = (new URLSearchParams(queries[0] ?? '').get('select') ?? '').split(',');
    expect(select).toEqual(expect.arrayContaining(['id', 'title', 'doi', 'publication_year', 'authorships']));
    expect(select.join(',')).not.toContain('abstract');
  });
  it('skips unregistered co-authors instead of failing the whole discovery page', async () => {
    // OpenAlex reports author.id as null for co-authors with no OpenAlex record;
    // a 99-author consortium paper made every one of those entries null.
    const mixed = { ...work, authorships: [
      { author: { id: null, display_name: 'Unregistered Co-Author' }, institutions: [{ country_code: 'AE' }] },
      { author, institutions: [{ country_code: 'AE' }] },
    ] };
    const tolerant = createResearcher({ http: new ProviderHttp({ fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.openalex.org' && url.pathname === '/works') return Response.json({ results: [mixed] });
      throw new Error(`Unexpected provider request: ${url.host}${url.pathname}`);
    } }) });
    const seeds = await tolerant.discover({ requestId: 'pilot', countries: ['AE'], discipline: 'solar', limit: 3 });
    expect(seeds).toEqual([{ authorId: 'A1' }]);
  });
  it('still verifies a publication when a co-author has no OpenAlex identifier', async () => {
    const noisy = { ...work, authorships: [
      { author: { id: null, display_name: 'Unregistered Co-Author' }, institutions: [] },
      { author, institutions: [{ country_code: 'AE' }] },
    ] };
    const tolerant = createResearcher({ http: new ProviderHttp({ fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.openalex.org' && url.pathname === '/works') return Response.json({ results: [noisy] });
      if (url.hostname === 'api.openalex.org' && url.pathname === '/authors/A1') return Response.json(author);
      if (url.hostname === 'api.crossref.org') return Response.json({ message: { DOI: '10.1234/abc', title: ['Solar energy verified'], published: { 'date-parts': [[2025]] } } });
      if (url.hostname === 'eutils.ncbi.nlm.nih.gov') return Response.json({ esearchresult: { idlist: ['12345'] } });
      throw new Error(`Unexpected provider request: ${url.host}${url.pathname}`);
    } }) });
    const profile = await tolerant.research({ authorId: 'A1' });
    expect(profile.publications.map((p) => p.title)).toEqual(['Solar energy verified']);
  });
  it('keeps publication provenance and explicitly missing contacts', async () => {
    const profile = await researcher().research({ authorId: 'A1' });
    expect(profile.identityKey).toBe('openalex:A1');
    expect(profile.contacts).toEqual([]);
    expect(profile.language).toBeNull();
    expect(profile.missing).toContain('professional_email');
    expect(profile.publications[0]?.title).toBe('Solar energy verified');
    expect(profile.sources.map((s) => s.provider)).toEqual(expect.arrayContaining(['openalex', 'crossref', 'pubmed']));
  });
  it('never treats an unrelated faculty page as contact evidence', async () => {
    const profile = await researcher().research({ authorId: 'A1' });
    const enriched = readFacultyEvidence('<html lang="en"><h1>Another Person</h1><a href="mailto:other@example.edu">Email</a></html>', 'https://example.edu/other', profile);
    expect(enriched.contacts).toEqual([]);
    expect(enriched.identityUncertain).toBe(true);
  });
  it('accepts profile-bound professional contacts with retrieval provenance', async () => {
    const profile = await researcher().research({ authorId: 'A1' });
    const enriched = readFacultyEvidence('<html lang="ar"><h1>Aisha Example</h1><a href="https://orcid.org/0000-0001-2345-6789">ORCID</a><a href="mailto:aisha@example.edu">Email</a></html>', 'https://example.edu/aisha', profile);
    expect(enriched.contacts[0]?.source).toBe('https://example.edu/aisha');
    expect(enriched.contacts[0]?.value).toBe('aisha@example.edu');
    expect(enriched.language).toBe('ar');
  });
  it('keeps the OpenAlex publication when Crossref does not hold the DOI', async () => {
    // OpenAlex lists DataCite and DOAJ DOIs (10.5281/zenodo..., 10.6084/m9.figshare...,
    // 10.17605/osf.io...) that Crossref answers with 404. Treating that as fatal lost
    // three real Saudi candidates, whose tasks exhausted all five retries.
    const hosts: string[] = [];
    const tolerant = createResearcher({ http: new ProviderHttp({ fetchImpl: async (input) => {
      const url = new URL(String(input)); hosts.push(url.hostname);
      if (url.hostname === 'api.openalex.org' && url.pathname === '/works') return Response.json({ results: [work] });
      if (url.hostname === 'api.openalex.org' && url.pathname === '/authors/A1') return Response.json(author);
      if (url.hostname === 'api.crossref.org') return Response.json({ message: 'Resource not found.' }, { status: 404 });
      throw new Error(`Unexpected provider request: ${url.host}${url.pathname}`);
    } }) });
    const profile = await tolerant.research({ authorId: 'A1' });
    expect(profile.publications.map((p) => [p.title, p.source])).toEqual([['Solar energy', 'openalex']]);
    expect(hosts).not.toContain('eutils.ncbi.nlm.nih.gov');
  });
  it('still fails the task when Crossref is only temporarily unavailable', async () => {
    // A 503 is worth another attempt; a 404 never becomes one. The retry stays the answer.
    const busy = createResearcher({ http: new ProviderHttp({ sleep: async () => undefined, fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.openalex.org' && url.pathname === '/works') return Response.json({ results: [work] });
      if (url.hostname === 'api.openalex.org' && url.pathname === '/authors/A1') return Response.json(author);
      if (url.hostname === 'api.crossref.org') return Response.json({}, { status: 503 });
      throw new Error(`Unexpected provider request: ${url.host}${url.pathname}`);
    } }) });
    await expect(busy.research({ authorId: 'A1' })).rejects.toThrow(/503/);
  });
});

describe('bounded provider failures', () => {
  it('retries temporary failures but stops at its attempt limit', async () => {
    let calls = 0;
    const http = new ProviderHttp({ fetchImpl: async () => { calls++; return Response.json({}, { status: 429 }); }, sleep: async () => undefined });
    await expect(http.json('openalex', 'https://api.openalex.org/works')).rejects.toThrow(/429/);
    expect(calls).toBe(3);
  });
  it('does not repeatedly retry an invalid credential', async () => {
    let calls = 0;
    const http = new ProviderHttp({ fetchImpl: async () => { calls++; return Response.json({}, { status: 401 }); }, sleep: async () => undefined });
    await expect(http.json('openalex', 'https://api.openalex.org/works')).rejects.toThrow(/401/);
    expect(calls).toBe(1);
  });
});
