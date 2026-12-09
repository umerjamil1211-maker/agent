import type { ContactSourceType } from '@prisma/client';
import type { FunctionTool, ResponseInputItem } from 'openai/resources/responses/responses';
import { z } from 'zod';
import { config } from '../../config.js';
import {
  classifyEmailDomain,
  emailMatchesAuthor,
  isGenericEmail,
  isGenericPhoneContext,
  normalizePhone,
  textMentionsAuthor,
  verifyMx,
} from '../../lib/contact.js';
import { extractContacts, type ExtractedEmail, type ExtractedPhone, type PageExtraction } from '../../lib/extract.js';
import { fetcher, type FetchedPage } from '../../lib/fetcher.js';
import { llm } from '../../lib/llm.js';
import { searchConfigured, searchWeb } from '../../lib/search.js';
import { errorMessage, normalizeText, surnameOf, truncate } from '../../lib/util.js';
import type { Prospect, RunContext } from '../../orchestrator/types.js';
import { countryCodeFromText, fetchPubmedArticles } from './discovery.js';

/** Everything the researcher has read, keyed by URL. record_contact may only cite these pages. */
interface LedgerPage {
  url: string;
  sourceType: ContactSourceType;
  title: string;
  emails: ExtractedEmail[];
  phones: ExtractedPhone[];
  mentionsAuthor: boolean;
  titleMentionsAuthor: boolean;
  /** ISO country of the page's own context (e.g. a trial site), used to read national-format numbers. */
  country?: string;
}

const PAGE_PURPOSES = ['FACULTY_PAGE', 'DEPT_DIRECTORY', 'LAB_PAGE', 'WEB_PAGE'] as const;
const PAGE_PURPOSE = z.enum(PAGE_PURPOSES);

const ARGS = {
  get_clinical_trials_contacts: z.object({ name: z.string().min(3).max(120) }),
  search_web: z.object({ query: z.string().min(2).max(200), domain: z.string().nullable() }),
  fetch_page: z.object({ url: z.string().url(), purpose: PAGE_PURPOSE }),
  fetch_page_rendered: z.object({ url: z.string().url(), purpose: PAGE_PURPOSE }),
  get_orcid_public: z.object({ orcid: z.string() }),
  get_pubmed_affiliation: z.object({ pmid: z.string().nullable(), doi: z.string().nullable() }),
  get_article_page: z.object({ doi: z.string() }),
  record_contact: z.object({ kind: z.enum(['email', 'phone']), value: z.string(), sourceUrl: z.string(), reason: z.string() }),
  finish: z.object({ summary: z.string() }),
} as const;

type ToolName = keyof typeof ARGS;

// Responses API function tools: reasoning models support tools here, not in Chat Completions.
function tool(name: ToolName, description: string, properties: Record<string, unknown>): FunctionTool {
  return {
    type: 'function',
    name,
    description,
    strict: true,
    parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  };
}

const purposeSchema = {
  type: 'string',
  enum: [...PAGE_PURPOSES],
  description: 'What kind of page this is: FACULTY_PAGE (the author’s own profile), DEPT_DIRECTORY, LAB_PAGE, or WEB_PAGE (any other page, e.g. a hospital doctor profile, CV PDF, conference page).',
};

const TOOLS: FunctionTool[] = [
  tool('get_article_page', 'Fetch the article landing page via its DOI (priority 1). Returns emails/phones printed on it and any "corresponding author" / "correspondence" lines.', {
    doi: { type: 'string' },
  }),
  tool('get_pubmed_affiliation', 'Read the PubMed affiliation text for the author (priority 2). Give the PMID, or null and the DOI to look it up.', {
    pmid: { type: ['string', 'null'] },
    doi: { type: ['string', 'null'] },
  }),
  tool('get_orcid_public', 'Read the public ORCID record (priority 3): only emails and links the person chose to make public.', {
    orcid: { type: 'string' },
  }),
  tool('get_clinical_trials_contacts', 'Look the author up on ClinicalTrials.gov (official registry API). Trial records list the investigator’s contact phone and email next to their name; very often the only public phone for clinicians.', {
    name: { type: 'string', description: 'The author’s name, e.g. "Elsayed Abdelkreem".' },
  }),
  tool('search_web', 'Web search. Set domain to the institution domain to find the faculty profile, or null to search the whole open web (hospital profiles, CVs, conference pages). Google Scholar and LinkedIn results are removed.', {
    query: { type: 'string' },
    domain: { type: ['string', 'null'], description: 'Restrict results to this domain, or null for the open web.' },
  }),
  tool('fetch_page', 'Fetch an HTML page (faculty/staff profile, department directory, lab/group page). Returns contacts found on the page and navigation links.', {
    url: { type: 'string' },
    purpose: purposeSchema,
  }),
  tool('fetch_page_rendered', 'Fetch a page with a headless browser. ONLY allowed for a URL that fetch_page returned with no contact data and jsHeavy=true.', {
    url: { type: 'string' },
    purpose: purposeSchema,
  }),
  tool('record_contact', 'Record the author’s email or phone. The value must be copied exactly as returned by a tool for that sourceUrl. Never construct or guess a value.', {
    kind: { type: 'string', enum: ['email', 'phone'] },
    value: { type: 'string', description: 'Email address, or the phone number exactly as printed (raw).' },
    sourceUrl: { type: 'string', description: 'The url field of the tool result the value came from.' },
    reason: { type: 'string', description: 'Why this contact belongs to this author.' },
  }),
  tool('finish', 'Stop: both contacts recorded, or no further reliable source remains.', { summary: { type: 'string' } }),
];

const SYSTEM_PROMPT = `You are the Lead researcher for MacWill Publishers. You find the PUBLISHED email address and phone number of one academic author.

Work through sources in this priority order and stop as soon as you have recorded both a personal email and a personal phone:
1. get_article_page (the DOI landing page): the "corresponding author" / "correspondence" line is the most reliable email source.
2. get_pubmed_affiliation: affiliation text often ends with "Electronic address: ...".
3. get_orcid_public: only fields the person made public.
4. search_web("<name> <institution> faculty profile", domain = institution domain), then fetch_page the author's own profile (purpose FACULTY_PAGE).
5. Department directory (DEPT_DIRECTORY) and lab/group page (LAB_PAGE). Use the links returned by fetch_page to navigate.
6. Phone still missing (it usually is after steps 1-3)? For anyone in medicine, health, nursing, pharmacy or life sciences, call get_clinical_trials_contacts(name) BEFORE spending searches: trial registrations print the investigator's phone.
7. Then search_web on the OPEN web (domain = null), e.g. "<name> <institution> phone" or "<name> <city> contact", and fetch_page promising results (purpose WEB_PAGE; PDFs such as CVs are fine).
At most 2 searches may be restricted to the institution domain; use the rest on the open web.
Use fetch_page_rendered only when fetch_page returned no contacts and jsHeavy=true.
If a site is reported unreachable, do not retry it; move to another source.

Hard rules:
- Record ONLY a value that a tool returned for that exact page URL. Never guess, never build first.last@domain, never use anything you remember.
- Search results and their snippets are NOT sources. If a snippet shows a contact, fetch_page that result URL first, then record the value from the fetched page.
- The contact must belong to THIS author (name in the address, or printed next to the author's name, or the author's own profile page). Co-authors' addresses are not acceptable.
- Prefer personal contacts over generic ones (info@, office@, admin@, department switchboards). Never record fax numbers.
- Never fetch Google Scholar, LinkedIn or login-protected pages.
- You have a strict budget of page fetches; do not waste them on pages unlikely to list contacts.
- When done, call finish.`;

export class EnrichmentSession {
  readonly ledger = new Map<string, LedgerPage>();
  private fetchesUsed = 0;
  private searches = 0;
  private domainSearches = 0;
  private jsHeavyNoContacts = new Set<string>();
  finished = false;

  constructor(
    private readonly p: Prospect,
    private readonly ctx: RunContext,
  ) {}

  get fetchesLeft(): number {
    return config.MAX_FETCHES_PER_AUTHOR - this.fetchesUsed;
  }

  complete(): boolean {
    return Boolean(this.p.email && !this.p.email.isGeneric && this.p.phone && !this.p.phone.isGeneric);
  }

  private emit(type: string, message: string, data?: Record<string, unknown>, level: 'info' | 'success' | 'warn' | 'error' = 'info') {
    return this.ctx.emit('researcher', type, message, { data: { author: this.p.author.name, ...data }, level });
  }

  private takeFetch(): string | null {
    if (this.fetchesUsed >= config.MAX_FETCHES_PER_AUTHOR) {
      return `Fetch budget exhausted (${config.MAX_FETCHES_PER_AUTHOR} per author). Call finish.`;
    }
    this.fetchesUsed += 1;
    return null;
  }

  private addSource(url: string, type: string, title?: string) {
    if (!this.p.sources.some((s) => s.url === url)) this.p.sources.push({ url, type, title });
  }

  private register(url: string, sourceType: ContactSourceType, extraction: Pick<PageExtraction, 'title' | 'emails' | 'phones' | 'text'>): LedgerPage {
    const entry: LedgerPage = {
      url,
      sourceType,
      title: extraction.title,
      emails: extraction.emails,
      phones: extraction.phones,
      mentionsAuthor: textMentionsAuthor(extraction.text, this.p.author.name),
      titleMentionsAuthor: textMentionsAuthor(extraction.title, this.p.author.name),
    };
    this.ledger.set(url, entry);
    this.addSource(url, sourceType, extraction.title);
    return entry;
  }

  private summarize(entry: LedgerPage, extraction: PageExtraction | null, extra: Record<string, unknown> = {}) {
    return {
      ok: true,
      url: entry.url,
      title: entry.title,
      sourceType: entry.sourceType,
      mentionsAuthor: entry.mentionsAuthor,
      emails: entry.emails.slice(0, 12).map((e) => ({ value: e.value, method: e.method, context: truncate(e.context, 220) })),
      phones: entry.phones.slice(0, 10).map((ph) => ({ raw: ph.raw, isFax: ph.isFax, context: truncate(ph.context, 160) })),
      correspondence: extraction?.correspondence.map((c) => truncate(c, 300)) ?? [],
      jsonLdPersons: extraction?.persons.slice(0, 5) ?? [],
      fetchesLeft: this.fetchesLeft,
      ...extra,
    };
  }

  private async pageEvent(kind: string, page: FetchedPage, sourceType: string, extraction: PageExtraction | null) {
    if (!page.ok) {
      await this.emit('page_blocked', `Skipped ${kind}: ${page.reason ?? `HTTP ${page.status}`}`, { url: page.url, reason: page.reason, sourceType }, 'warn');
      return;
    }
    const counts = extraction ? `${extraction.emails.length} email(s), ${extraction.phones.length} phone(s)` : '';
    await this.emit(
      page.fromCache ? 'page_cached' : 'page_fetched',
      `${page.fromCache ? 'Cached' : 'Fetched'} ${kind}: ${truncate(page.finalUrl.replace(/^https?:\/\//, ''), 90)}${counts ? ` · ${counts}` : ''}`,
      { url: page.finalUrl, status: page.status, fromCache: page.fromCache, sourceType, jsHeavy: extraction?.jsHeavy ?? false },
    );
  }

  async run(name: string, rawArgs: string): Promise<unknown> {
    await this.ctx.control.checkpoint();
    if (!(name in ARGS)) return { ok: false, error: `unknown tool ${name}` };
    const parsed = ARGS[name as ToolName].safeParse(safeJson(rawArgs));
    if (!parsed.success) return { ok: false, error: `invalid arguments: ${parsed.error.issues.map((i) => i.message).join('; ')}` };
    try {
      switch (name as ToolName) {
        case 'get_article_page':
          return await this.articlePage(parsed.data as z.infer<typeof ARGS.get_article_page>);
        case 'get_pubmed_affiliation':
          return await this.pubmed(parsed.data as z.infer<typeof ARGS.get_pubmed_affiliation>);
        case 'get_orcid_public':
          return await this.orcid(parsed.data as z.infer<typeof ARGS.get_orcid_public>);
        case 'get_clinical_trials_contacts':
          return await this.clinicalTrials(parsed.data as z.infer<typeof ARGS.get_clinical_trials_contacts>);
        case 'search_web':
          return await this.search(parsed.data as z.infer<typeof ARGS.search_web>);
        case 'fetch_page':
          return await this.fetchPage(parsed.data as z.infer<typeof ARGS.fetch_page>, false);
        case 'fetch_page_rendered':
          return await this.fetchPage(parsed.data as z.infer<typeof ARGS.fetch_page_rendered>, true);
        case 'record_contact':
          return await this.record(parsed.data as z.infer<typeof ARGS.record_contact>);
        case 'finish':
          this.finished = true;
          return { ok: true };
      }
    } catch (error) {
      await this.emit('tool_failed', `${name} failed: ${errorMessage(error)}`, { tool: name }, 'warn');
      return { ok: false, error: errorMessage(error) };
    }
  }

  // ------------------------------------------------------------ tools

  private async articlePage({ doi }: { doi: string }) {
    const budget = this.takeFetch();
    if (budget) return { ok: false, error: budget };
    const url = `https://doi.org/${doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')}`;
    const page = await fetcher.page(url);
    const extraction = page.ok ? extractContacts(page.body, page.finalUrl) : null;
    await this.pageEvent('article page', page, 'ARTICLE', extraction);
    if (!page.ok || !extraction) return { ok: false, url, error: page.reason ?? `HTTP ${page.status}`, fetchesLeft: this.fetchesLeft };
    const entry = this.register(page.finalUrl, 'ARTICLE', extraction);
    if (page.finalUrl !== url) this.ledger.set(url, entry);
    if (!extraction.emails.length && !extraction.phones.length && extraction.jsHeavy) this.jsHeavyNoContacts.add(page.finalUrl);
    return this.summarize(entry, extraction, { jsHeavy: extraction.jsHeavy });
  }

  private async pubmed({ pmid, doi }: { pmid: string | null; doi: string | null }) {
    const budget = this.takeFetch();
    if (budget) return { ok: false, error: budget };
    let id = pmid ?? this.p.paper.pmid ?? null;
    if (!id && (doi ?? this.p.paper.doi)) {
      const search = await fetcher.json<{ esearchresult?: { idlist?: string[] } }>(
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&term=${encodeURIComponent(`${doi ?? this.p.paper.doi}[doi]`)}`,
      );
      id = search.esearchresult?.idlist?.[0] ?? null;
    }
    if (!id) {
      await this.emit('page_blocked', 'PubMed: no record for this paper', { doi }, 'info');
      return { ok: false, error: 'paper not found in PubMed', fetchesLeft: this.fetchesLeft };
    }
    const [article] = await fetchPubmedArticles([id]);
    const url = `https://pubmed.ncbi.nlm.nih.gov/${id}/`;
    if (!article) return { ok: false, url, error: 'PubMed record could not be read', fetchesLeft: this.fetchesLeft };
    this.p.paper.pmid = id;
    const surname = surnameOf(this.p.author.name);
    const author = article.authors.find((a) => normalizeText(a.name).includes(surname)) ?? null;
    const affiliationText = (author?.affiliations ?? []).join('\n');
    const html = `<html><head><title>${escapeHtml(article.title)}</title></head><body>${(author?.affiliations ?? [])
      .map((a) => `<p>${escapeHtml(author?.name ?? '')}: ${escapeHtml(a)}</p>`)
      .join('')}</body></html>`;
    const extraction = extractContacts(html);
    const entry = this.register(url, 'PUBMED', extraction);
    await this.emit('page_fetched', `Read PubMed affiliation for PMID ${id} · ${extraction.emails.length} email(s)`, {
      url,
      sourceType: 'PUBMED',
      affiliation: truncate(affiliationText, 400),
    });
    return this.summarize(entry, extraction, { affiliation: truncate(affiliationText, 600), authorFound: Boolean(author) });
  }

  private async orcid({ orcid }: { orcid: string }) {
    const budget = this.takeFetch();
    if (budget) return { ok: false, error: budget };
    const id = orcid.match(/\d{4}-\d{4}-\d{4}-\d{3}[\dX]/i)?.[0];
    if (!id) return { ok: false, error: 'invalid ORCID iD' };
    const url = `https://orcid.org/${id}`;
    const person = await fetcher.json<{
      name?: { 'given-names'?: { value?: string }; 'family-name'?: { value?: string } };
      emails?: { email?: { email?: string; visibility?: string }[] };
      'researcher-urls'?: { 'researcher-url'?: { 'url-name'?: string; url?: { value?: string } }[] };
    }>(`https://pub.orcid.org/v3.0/${id}/person`, { accept: 'application/json' });
    const emails = (person.emails?.email ?? []).filter((e) => e.email && (e.visibility ?? 'public') === 'public').map((e) => e.email!);
    const links = (person['researcher-urls']?.['researcher-url'] ?? [])
      .map((u) => ({ text: u['url-name'] ?? '', href: u.url?.value ?? '' }))
      .filter((l) => l.href);
    const name = [person.name?.['given-names']?.value, person.name?.['family-name']?.value].filter(Boolean).join(' ');
    const html = `<html><head><title>ORCID ${escapeHtml(name)}</title></head><body><p>${escapeHtml(name)}</p>${emails
      .map((e) => `<p>${escapeHtml(name)} email: <a href="mailto:${escapeHtml(e)}">${escapeHtml(e)}</a></p>`)
      .join('')}</body></html>`;
    const extraction = extractContacts(html);
    const entry = this.register(url, 'ORCID', extraction);
    await this.emit('page_fetched', `Read public ORCID record ${id} · ${emails.length} public email(s), ${links.length} link(s)`, {
      url,
      sourceType: 'ORCID',
    });
    return this.summarize(entry, extraction, { links: links.slice(0, 10) });
  }

  private async search({ query, domain }: { query: string; domain: string | null }) {
    if (!searchConfigured()) return { ok: false, error: 'web search is not configured' };
    if (this.searches >= 4) return { ok: false, error: 'search limit reached for this author: record what you have or call finish' };
    // Only restrict when the agent asks to, and not forever: phones are often published off the institution's site.
    const restrict = domain?.trim() || undefined;
    if (restrict && this.domainSearches >= 2) {
      return { ok: false, error: 'Two site-restricted searches already done. Search the open web instead (domain = null), or call get_clinical_trials_contacts.' };
    }
    this.searches += 1;
    if (restrict) this.domainSearches += 1;
    await this.emit('web_search', `Web search: “${query}”${restrict ? ` on ${restrict}` : ''}`, { query, domain: restrict });
    const results = await searchWeb(query, { domain: restrict, max: 6 });
    await this.emit('web_search_results', `Search returned ${results.length} result(s)`, { query, results: results.map((r) => r.url) });
    return { ok: true, results, fetchesLeft: this.fetchesLeft };
  }

  /** ClinicalTrials.gov API v2: contacts printed next to this author's name in trial records. */
  private async clinicalTrials({ name }: { name: string }) {
    const budget = this.takeFetch();
    if (budget) return { ok: false, error: budget };
    const fields = 'protocolSection.identificationModule.nctId,protocolSection.identificationModule.briefTitle,protocolSection.contactsLocationsModule';
    const api = `https://clinicaltrials.gov/api/v2/studies?query.term=${encodeURIComponent(`"${name}"`)}&pageSize=20&fields=${encodeURIComponent(fields)}`;
    type Contact = { name?: string; role?: string; phone?: string; phoneExt?: string; email?: string };
    const data = await fetcher.json<{
      studies?: {
        protocolSection?: {
          identificationModule?: { nctId?: string; briefTitle?: string };
          contactsLocationsModule?: { centralContacts?: Contact[]; locations?: { facility?: string; country?: string; contacts?: Contact[] }[] };
        };
      }[];
    }>(api);
    const studies = [];
    for (const study of data.studies ?? []) {
      const id = study.protocolSection?.identificationModule;
      const module = study.protocolSection?.contactsLocationsModule;
      if (!id?.nctId || !module) continue;
      const contacts = [
        ...(module.centralContacts ?? []).map((c) => ({ ...c, where: 'central contact' })),
        ...(module.locations ?? []).flatMap((l) => (l.contacts ?? []).map((c) => ({ ...c, where: l.facility ?? 'site' }))),
      ].filter((c) => c.name && textMentionsAuthor(c.name, this.p.author.name) && (c.phone || c.email));
      if (!contacts.length) continue;
      const country = countryCodeFromText((module.locations ?? []).map((l) => l.country ?? '').join(' '));
      const url = `https://clinicaltrials.gov/study/${id.nctId}`;
      const html = `<html><head><title>${escapeHtml(`${id.nctId}: ${id.briefTitle ?? ''}`)}</title></head><body>${contacts
        .map(
          (c) =>
            `<p>${escapeHtml(c.name!)} (${escapeHtml(c.role ?? 'contact')}, ${escapeHtml(c.where)})` +
            (c.phone ? ` Phone: <a href="tel:${escapeHtml(c.phone)}">${escapeHtml(c.phone)}</a>${c.phoneExt ? ` ext ${escapeHtml(c.phoneExt)}` : ''}` : '') +
            (c.email ? ` Email: <a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : '') +
            `</p>`,
        )
        .join('')}</body></html>`;
      const extraction = extractContacts(html, url);
      const entry = this.register(url, 'CLINICAL_TRIAL', extraction);
      entry.country = country;
      studies.push({ url, title: id.briefTitle, country, emails: entry.emails.map((e) => e.value), phones: entry.phones.map((ph) => ({ raw: ph.raw, context: truncate(ph.context, 160) })) });
      if (studies.length >= 5) break;
    }
    await this.emit(
      'page_fetched',
      `ClinicalTrials.gov: ${studies.length} trial record(s) list contacts for ${name}`,
      { url: `https://clinicaltrials.gov/search?term=${encodeURIComponent(name)}`, sourceType: 'CLINICAL_TRIAL', studies: studies.map((s) => s.url) },
    );
    return { ok: true, studies, note: studies.length ? 'Record a value with sourceUrl = the study url.' : 'No trial record lists contacts for this name.', fetchesLeft: this.fetchesLeft };
  }

  private async fetchPage({ url, purpose }: { url: string; purpose: z.infer<typeof PAGE_PURPOSE> }, rendered: boolean) {
    if (rendered && !this.jsHeavyNoContacts.has(url)) {
      return { ok: false, error: 'fetch_page_rendered is only allowed after fetch_page returned no contacts for a JS-heavy page' };
    }
    const budget = this.takeFetch();
    if (budget) return { ok: false, error: budget };
    const page = rendered ? await fetcher.rendered(url) : await fetcher.page(url);
    const extraction = page.ok ? extractContacts(page.body, page.finalUrl) : null;
    const label = { FACULTY_PAGE: 'faculty profile', DEPT_DIRECTORY: 'department directory', LAB_PAGE: 'lab page', WEB_PAGE: 'web page' }[purpose];
    await this.pageEvent(rendered ? `${label} (rendered)` : label, page, purpose, extraction);
    if (!page.ok || !extraction) return { ok: false, url, error: page.reason ?? `HTTP ${page.status}`, fetchesLeft: this.fetchesLeft };
    const entry = this.register(page.finalUrl, purpose, extraction);
    if (page.finalUrl !== url) this.ledger.set(url, entry);
    if (!rendered && !extraction.emails.length && !extraction.phones.length && extraction.jsHeavy) {
      this.jsHeavyNoContacts.add(url);
      this.jsHeavyNoContacts.add(page.finalUrl);
    }
    return this.summarize(entry, extraction, { jsHeavy: extraction.jsHeavy, links: extraction.links.slice(0, 15) });
  }

  private async record({ kind, value, sourceUrl, reason }: z.infer<typeof ARGS.record_contact>) {
    const page = this.ledger.get(sourceUrl);
    const reject = async (why: string) => {
      await this.emit('contact_rejected', `Rejected ${kind} “${truncate(value, 60)}”: ${why}`, { kind, value, sourceUrl }, 'warn');
      return { ok: false, error: why };
    };
    if (!page) return reject('that URL was not fetched in this session (search snippets are not sources: fetch_page it first)');

    if (kind === 'email') {
      const found = page.emails.find((e) => e.value === value.trim().toLowerCase());
      if (!found) return reject('this exact address does not appear on that page');
      if (!emailMatchesAuthor(found.value, this.p.author.name, found.context) && !(page.sourceType === 'FACULTY_PAGE' && page.titleMentionsAuthor)) {
        return reject('the address does not appear to belong to this author');
      }
      const generic = isGenericEmail(found.value);
      if (this.p.email && !this.p.email.isGeneric) return { ok: true, note: 'a personal email is already recorded; kept the first one' };
      if (this.p.email && generic) return { ok: true, note: 'a generic email is already recorded; look for a personal one' };
      const domain = classifyEmailDomain(found.value, this.p.author.institutionDomain);
      const verified = await verifyMx(found.value);
      this.p.email = {
        value: found.value,
        raw: found.raw,
        method: found.method,
        sourceUrl: page.url,
        sourceType: page.sourceType,
        isGeneric: generic,
        verified,
        domainMismatch: domain.mismatch,
      };
      if (['obfuscated', 'reversed', 'script'].includes(found.method)) {
        await this.emit('obfuscated_decoded', `Decoded obfuscated email “${truncate(found.raw, 60)}” → ${found.value}`, {
          raw: found.raw,
          value: found.value,
          method: found.method,
          url: page.url,
        });
      }
      await this.emit(
        'email_found',
        `Email found via ${page.sourceType}: ${found.value}${generic ? ' (generic)' : ''}${verified ? ' · MX valid' : ' · no MX record'}${domain.mismatch ? ' · domain mismatch' : ''}`,
        { email: found.value, sourceUrl: page.url, sourceType: page.sourceType, verified, isGeneric: generic, domainMismatch: domain.mismatch, domainKind: domain.kind, reason },
        generic || !verified ? 'warn' : 'success',
      );
      return { ok: true, recorded: found.value, isGeneric: generic, verified, complete: this.complete() };
    }

    const digits = value.replace(/\D/g, '');
    const found = page.phones.find((ph) => ph.raw === value.trim()) ?? page.phones.find((ph) => ph.raw.replace(/\D/g, '') === digits);
    if (!found) return reject('this exact number does not appear on that page');
    if (found.isFax) return reject('that number is a fax line');
    const surname = surnameOf(this.p.author.name);
    const nearName = normalizeText(found.context).includes(surname);
    const ownPage = (page.sourceType === 'FACULTY_PAGE' || page.sourceType === 'LAB_PAGE') && page.titleMentionsAuthor;
    if (!nearName && !ownPage) return reject('the number is not printed next to the author’s name or on their own page');
    const country = this.p.author.country ?? page.country ?? undefined;
    const normalized = normalizePhone(found.raw, country);
    if (!normalized?.valid) return reject(`not a valid phone number${country ? ` for ${country}` : ''}`);
    const generic = isGenericPhoneContext(found.context);
    if (this.p.phone && !this.p.phone.isGeneric) return { ok: true, note: 'a personal phone is already recorded; kept the first one' };
    if (this.p.phone && generic) return { ok: true, note: 'a generic phone is already recorded; look for a personal one' };
    this.p.phone = { value: normalized.e164, raw: found.raw, sourceUrl: page.url, sourceType: page.sourceType, isGeneric: generic };
    await this.emit(
      'phone_found',
      `Phone found via ${page.sourceType}: ${normalized.e164}${generic ? ' (switchboard / generic)' : ''}`,
      { phone: normalized.e164, raw: found.raw, sourceUrl: page.url, sourceType: page.sourceType, isGeneric: generic, reason },
      generic ? 'warn' : 'success',
    );
    return { ok: true, recorded: normalized.e164, isGeneric: generic, complete: this.complete() };
  }

  usage() {
    return { fetchesUsed: this.fetchesUsed, searches: this.searches };
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Agent 1, step B: find the author's published email and phone. */
export async function enrichProspect(p: Prospect, ctx: RunContext): Promise<void> {
  const { client, model } = llm();
  const session = new EnrichmentSession(p, ctx);
  const brief = {
    author: p.author.name,
    institution: p.author.institution ?? null,
    institutionDomain: p.author.institutionDomain ?? null,
    country: p.author.country ?? null,
    orcid: p.author.orcid ?? null,
    correspondingAuthorConfirmed: p.author.correspondingConfirmed,
    paper: { title: p.paper.title, doi: p.paper.doi ?? null, pmid: p.paper.pmid ?? null, journal: p.paper.journal ?? null },
    alreadyRecorded: { email: p.email?.value ?? null, phone: p.phone?.value ?? null },
    fetchBudget: config.MAX_FETCHES_PER_AUTHOR,
    webSearchAvailable: searchConfigured(),
  };
  let input: string | ResponseInputItem[] = `Find the published contact details for this author:
${JSON.stringify(brief, null, 2)}`;
  let previousResponseId: string | undefined;

  for (let turn = 0; turn < 16; turn++) {
    await ctx.control.checkpoint();
    if (session.complete() || session.finished) break;
    const response = await client.responses.create({
      model,
      instructions: SYSTEM_PROMPT,
      input,
      tools: TOOLS,
      tool_choice: 'auto',
      parallel_tool_calls: false,
      ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
    });
    previousResponseId = response.id;
    const calls = response.output.filter((item) => item.type === 'function_call');
    if (!calls.length) break;
    const outputs: ResponseInputItem[] = [];
    for (const call of calls) {
      const result = await session.run(call.name, call.arguments);
      outputs.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result) });
    }
    input = outputs;
  }

  const usage = session.usage();
  await ctx.emit(
    'researcher',
    'enrichment_done',
    `Enrichment finished for ${p.author.name}: email ${p.email ? `✓ ${p.email.sourceType}` : '✗'}, phone ${p.phone ? `✓ ${p.phone.sourceType}` : '✗'} · ${usage.fetchesUsed}/${config.MAX_FETCHES_PER_AUTHOR} fetches`,
    {
      level: p.email && p.phone ? 'success' : 'info',
      data: { author: p.author.name, email: p.email?.value ?? null, phone: p.phone?.value ?? null, ...usage },
    },
  );
}
