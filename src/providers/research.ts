import { load } from 'cheerio';
import { z } from 'zod';
import { candidateSchema, discoverySchema, type Candidate, type DiscoveryRequest, type ResearchSeed } from '../agents/contracts.js';
import { ProviderHttp, ProviderError } from './http.js';

const institutionSchema = z.object({ display_name: z.string().optional(), country_code: z.string().nullable().optional() });
const authorSchema = z.object({ id: z.string(), display_name: z.string(), orcid: z.string().nullable().optional(), last_known_institutions: z.array(institutionSchema).default([]) });
const workSchema = z.object({ id: z.string(), title: z.string().nullable(), doi: z.string().nullable().optional(), publication_year: z.number().nullable(),
  // OpenAlex leaves author.id null when a co-author has no OpenAlex record.
  authorships: z.array(z.object({ author: z.object({ id: z.string().nullable().optional(), display_name: z.string().nullable().optional() }), institutions: z.array(institutionSchema) })).default([]),
});
const worksSchema = z.object({ results: z.array(workSchema) });
const crossrefMessage = z.object({ message: z.object({ DOI: z.string(), title: z.array(z.string()).default([]) }) });
const authorKey = (value: string) => value.replace('https://openalex.org/', '');

/**
 * Confirms a DOI with Crossref and returns its title, or null when Crossref does not
 * hold the record. OpenAlex also lists DataCite and DOAJ DOIs, which Crossref answers
 * with 404: that is an absent enrichment, not a reason to discard the whole candidate.
 * Any other failure still propagates, because the durable retry is the right answer.
 */
async function verifyDoi(http: ProviderHttp, doi: string): Promise<{ title: string | null } | null> {
  let payload: unknown;
  try {
    payload = await http.json('crossref', `https://api.crossref.org/works/${encodeURIComponent(doi)}`);
  } catch (error) {
    if (error instanceof ProviderError && error.status === 404) return null;
    throw error;
  }
  const parsed = crossrefMessage.safeParse(payload);
  // Metadata belonging to a different DOI is never attached to this publication.
  if (!parsed.success || parsed.data.message.DOI.toLowerCase() !== doi.toLowerCase()) return null;
  return { title: parsed.data.message.title[0] ?? null };
}

export function createResearcher(options: { http?: ProviderHttp; openAlexKey?: string } = {}) {
  const http = options.http ?? new ProviderHttp();
  function openAlex(path: string, params: Record<string, string> = {}): string {
    const url = new URL(`https://api.openalex.org/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (options.openAlexKey) url.searchParams.set('api_key', options.openAlexKey);
    return url.toString();
  }

  return {
    async discover(input: DiscoveryRequest): Promise<ResearchSeed[]> {
      const request = discoverySchema.parse(input);
      // OpenAlex returns full records by default; a 100-work page is 2.24 MB and
      // trips the 2 MB budget in ProviderHttp. Asking for only the parsed fields
      // holds the same page at 0.61 MB.
      const response = worksSchema.parse(await http.json('openalex', openAlex('works', {
        search: request.discipline, filter: `authorships.institutions.country_code:${request.countries.join('|')}`,
        'per-page': '100', sort: 'publication_date:desc', select: 'id,title,doi,publication_year,authorships',
      })));
      const ids = new Set<string>();
      for (const work of response.results) {
        for (const authorship of work.authorships) {
          if (!authorship.author.id) continue;
          if (authorship.institutions.some((i) => request.countries.includes(i.country_code as DiscoveryRequest['countries'][number]))) {
            const id = authorKey(authorship.author.id);
            if (/^A\d+$/.test(id)) ids.add(id);
          }
        }
      }
      return [...ids].slice(0, request.limit).map((authorId) => ({ authorId }));
    },

    async research(seed: ResearchSeed): Promise<Candidate> {
      let id = seed.authorId;
      if (!id && seed.name) {
        const response = z.object({ results: z.array(authorSchema) }).parse(await http.json('openalex', openAlex('authors', { search: seed.name, 'per-page': '20' })));
        const matches = response.results.filter((a) => a.display_name.toLowerCase() === seed.name!.toLowerCase() &&
          (!seed.country || a.last_known_institutions.some((i) => i.country_code === seed.country)));
        // A name alone does not establish identity, even when the search returns one hit.
        return candidateSchema.parse({ identityKey: `crm:${seed.leadId}`, name: seed.name, role: null,
          institution: null, country: /^[A-Z]{2}$/.test(seed.country ?? '') ? seed.country : null,
          profileUrl: null, authorIds: matches.map((a) => a.id), contacts: [], publications: [],
          sources: [{ url: 'https://openalex.org', provider: 'openalex', observedAt: new Date().toISOString() }],
          language: null, languageSource: null, identityUncertain: true, missing: ['verified_author_identity', 'professional_email', 'language'] });
      }
      id = authorKey(id ?? '');
      if (!/^A\d+$/.test(id)) throw new Error('A verified OpenAlex author identifier is required');
      const author = authorSchema.parse(await http.json('openalex', openAlex(`authors/${id}`)));
      if (authorKey(author.id) !== id) throw new Error('Research provider returned a different author');
      const works = worksSchema.parse(await http.json('openalex', openAlex('works', { filter: `author.id:${id}`, 'per-page': '10', sort: 'publication_date:desc' })));
      const institution = author.last_known_institutions[0];
      const observedAt = new Date().toISOString();
      const profile: Candidate = {
        identityKey: `openalex:${id}`, name: author.display_name, role: null,
        institution: institution?.display_name ?? null, country: institution?.country_code ?? null,
        profileUrl: author.id, authorIds: [author.id, ...(author.orcid ? [author.orcid] : [])],
        contacts: [], language: null, languageSource: null,
        identityUncertain: author.last_known_institutions.length > 1 && new Set(author.last_known_institutions.map((i) => i.country_code)).size > 1,
        publications: [], sources: [{ url: author.id, provider: 'openalex', observedAt }],
        missing: ['professional_email', 'phone', 'language', 'role'],
      };
      for (const work of works.results) {
        if (!work.title || !work.authorships.some((a) => a.author.id && authorKey(a.author.id) === id)) continue;
        const publication = { id: work.doi ?? work.id, title: work.title, year: work.publication_year, url: work.doi ?? work.id, source: 'openalex' as 'openalex' | 'crossref' | 'pubmed' };
        if (profile.publications.some((p) => p.id === publication.id)) continue;
        if (work.doi) {
          const doi = work.doi.replace(/^https?:\/\/doi.org\//i, '');
          const verified = await verifyDoi(http, doi);
          if (verified) {
            publication.title = verified.title ?? publication.title;
            publication.source = 'crossref';
            profile.sources.push({ url: `https://doi.org/${doi}`, provider: 'crossref', observedAt });
            const pubmedUrl = new URL('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi');
            pubmedUrl.search = new URLSearchParams({ db: 'pubmed', retmode: 'json', term: `${doi}[DOI]`, retmax: '1' }).toString();
            const pubmed = z.object({ esearchresult: z.object({ idlist: z.array(z.string()) }) }).parse(await http.json('pubmed', pubmedUrl.toString()));
            const pmid = pubmed.esearchresult.idlist[0];
            if (pmid && /^\d+$/.test(pmid)) profile.sources.push({ url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`, provider: 'pubmed', observedAt });
          }
        }
        profile.publications.push(publication);
      }
      if (!profile.publications.length) profile.missing.push('publications');
      return candidateSchema.parse(profile);
    },
  };
}

/** Only extracts contacts when both the name and a stable author identifier match. */
export function readFacultyEvidence(html: string, url: string, profile: Candidate): Candidate {
  const $ = load(html);
  $('script,style,nav,footer').remove();
  const body = $('body').text().replace(/\s+/g, ' ').toLowerCase();
  const links = $('a[href]').map((_i, el) => $(el).attr('href') ?? '').get();
  if (!body.includes(profile.name.toLowerCase()) || !profile.authorIds.some((id) => links.includes(id))) {
    return { ...profile, identityUncertain: true };
  }
  const contacts = [...profile.contacts];
  const observedAt = new Date().toISOString();
  for (const link of links) {
    const match = /^mailto:([^?]+)$/i.exec(link);
    if (match?.[1] && z.string().email().safeParse(match[1]).success && !contacts.some((c) => c.value === match[1])) {
      contacts.push({ kind: 'email', value: match[1], source: url, observedAt });
    }
  }
  const lang = ($('html').attr('lang') ?? '').split('-')[0];
  return candidateSchema.parse({ ...profile, contacts,
    language: lang === 'en' || lang === 'ar' ? lang : profile.language,
    languageSource: lang === 'en' || lang === 'ar' ? url : profile.languageSource,
    sources: [...profile.sources, { url, provider: 'faculty', observedAt }],
    missing: profile.missing.filter((m) => !(m === 'professional_email' && contacts.some((c) => c.kind === 'email')) && !(m === 'language' && (lang === 'en' || lang === 'ar'))),
  });
}
