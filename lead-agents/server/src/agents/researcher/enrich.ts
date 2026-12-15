import { instructionsBlock, type InstructionSource } from '../../lib/instructions.js';
import type { ContactSourceType } from '@prisma/client';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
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
import { isLocalLlm, llm, localExtras, stripThinking } from '../../lib/llm.js';
import { searchConfigured, searchWeb } from '../../lib/search.js';
import { errorMessage, normalizeText, surnameOf, truncate } from '../../lib/util.js';
import { MAX_CONTACTS_PER_KIND, type EmailFinding, type PhoneFinding, type Prospect, type RunContext } from '../../orchestrator/types.js';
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
  /** "Corresponding author" / "correspondence" lines: a number inside one that names the author is theirs. */
  correspondence: string[];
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

// Chat Completions function tools: understood by OpenAI and by OpenAI-compatible local servers (Ollama, vLLM, LM Studio).
function tool(name: ToolName, description: string, properties: Record<string, unknown>): ChatCompletionTool {
  return {
    type: 'function',
    function: {
      name,
      description,
      strict: true,
      parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
    },
  };
}

const purposeSchema = {
  type: 'string',
  enum: [...PAGE_PURPOSES],
  description: 'What kind of page this is: FACULTY_PAGE (the author’s own profile), DEPT_DIRECTORY, LAB_PAGE, or WEB_PAGE (any other page, e.g. a hospital doctor profile, CV PDF, conference page).',
};

const TOOLS: ChatCompletionTool[] = [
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
  tool('record_contact', 'Record ONE email or phone of the author. Call it once per distinct value: every number of the author (office, direct, mobile, extension, clinic) and every personal email, up to 3 of each. The value must be copied exactly as returned by a tool for that sourceUrl. Never construct or guess a value.', {
    kind: { type: 'string', enum: ['email', 'phone'] },
    value: { type: 'string', description: 'Email address, or the phone number exactly as printed (raw).' },
    sourceUrl: { type: 'string', description: 'The url field of the tool result the value came from.' },
    reason: { type: 'string', description: 'Why this contact belongs to this author.' },
  }),
  tool('finish', 'Stop: personal email and phone recorded (plus any other numbers already seen), or no further reliable source remains. Refused once while the phone is missing and phone sources are untried.', {
    summary: { type: 'string' },
  }),
];

/** The Phone hunter works only with phone sources: no article page, PubMed or ORCID (they never list phones). */
const PHONE_TOOL_NAMES = new Set<ToolName>(['get_clinical_trials_contacts', 'search_web', 'fetch_page', 'fetch_page_rendered', 'record_contact', 'finish']);
const PHONE_TOOLS = TOOLS.filter((t) => t.type === 'function' && PHONE_TOOL_NAMES.has(t.function.name as ToolName));

/**
 * contact: the researcher finds the email (and any phone on the same pages), then hands the author to the
 *          Phone hunter, so it can start on the next author sooner.
 * phone:   the Phone hunter: a dedicated phone search for an author who has an email but no phone.
 * full:    one agent does both (when the Phone hunter is turned off).
 */
export type EnrichMode = 'contact' | 'phone' | 'full';

const HARD_RULES = `Hard rules:
- Record ONLY a value that a tool returned for that exact page URL. Never guess, never build first.last@domain, never use anything you remember.
- Search results and their snippets are NOT sources. If a snippet shows a contact, fetch_page that result URL first, then record the value from the fetched page.
- The contact must belong to THIS author (name in the address, printed next to the author's name, in the author's correspondence line, or on the author's own profile page). Co-authors' contacts are not acceptable.
- Never record fax numbers.
- When done, call finish.`;

const CONTACT_PROMPT = `You are a Lead researcher sub-agent for MacWill Publishers. Several researchers work in parallel, one author each, and a separate Phone hunter agent takes over every author you hand on. Your job: find this author's published EMAIL fast, and record every phone number you see on the way.

Plan:
1. get_article_page (the DOI landing page): the "corresponding author" / "correspondence" line, often with the email and sometimes a Tel.
2. get_pubmed_affiliation: affiliation text often ends with "Electronic address: ...".
3. get_orcid_public: ONLY while no email is recorded yet.
4. Still no email: search_web for the author's faculty profile (domain = institution domain), fetch_page it.
Record EVERY phone printed for the author on any page you read (record_contact kind=phone): a number is never left behind.
As soon as a personal email is recorded, call finish: the Phone hunter searches the phone next.
If NO email can be found at all, the phone is the only way this author becomes a lead, so you MUST hunt it yourself before finishing: get_clinical_trials_contacts(name) for medicine / health / life sciences, then search_web on the open web (domain = null) for "<name> <institution> phone", "<name> CV pdf", "Dr <name> clinic", and fetch the best results.
At most 2 searches may be restricted to the institution domain. Use fetch_page_rendered only when fetch_page returned no contacts and jsHeavy=true. If a site is unreachable, do not retry it.

${HARD_RULES}`;

const PHONE_PROMPT = `You are a Phone hunter sub-agent for MacWill Publishers. The researcher already found this author's email; your ONLY job is the author's PHONE NUMBER. Searching for it is mandatory: you may not finish before you have really tried the sources below. If after that no number is published anywhere, that is fine: say so in finish.

Collect every number printed for THIS author: office, direct line, mobile, extension, clinic / hospital line, up to 3 (record_contact kind=phone, one call per number). A switchboard or department number printed next to the author's name is worth recording (it is flagged generic), but keep looking for a personal one.

Search in this order:
1. get_clinical_trials_contacts(name): trial records print investigators' phones (very often the only public phone of a clinician or health researcher). Always try it.
2. The author's own profile: search_web("<name> <institution> profile", domain = institution domain), fetch_page the profile (FACULTY_PAGE). Gulf university profiles often list phone and extension.
3. The open web (domain = null): "<name> <institution> phone", "<name> <city> doctor", "Dr <name> clinic contact", "<name> CV pdf", "<name> conference speaker". Fetch hospital / clinic doctor profiles, CVs, speaker pages (WEB_PAGE).
4. Department directory (DEPT_DIRECTORY) or lab page (LAB_PAGE) from the links a fetched page returned.
At most 2 searches may be restricted to the institution domain; use the rest on the open web. Use fetch_page_rendered only when fetch_page returned no contacts and jsHeavy=true. If a site is unreachable, do not retry it. Pages listed in alreadyRead were read by the researcher: skip them.

${HARD_RULES}`;

const SYSTEM_PROMPT = `You are the Lead researcher for MacWill Publishers. You find EVERY published contact of one academic author: their phone numbers (most important, they are usually missing) and their email addresses.

What to collect:
- PHONES: every number printed for THIS author: office, direct line, mobile, extension, clinic / hospital line. Record each distinct number with its own record_contact call, up to 3. A switchboard or department number printed next to the author's name is still worth recording (it is flagged as generic), but keep looking for a personal one.
- EMAILS: the personal address (prefer it over info@ / office@), plus any other personal address of the author, up to 3.
- When a page lists several numbers for the author (e.g. "Tel ... / Mobile ... / Ext ..."), record ALL of them, not just the first.
- Searching for the phone is MANDATORY for every author. If no number is published anywhere, that is fine, but you must have tried the phone sources below first.

Plan (an email is usually found in steps 1-3; the phone almost never is, so budget for it):
1. get_article_page (the DOI landing page): the "corresponding author" / "correspondence" line; it sometimes carries a Tel.
2. get_pubmed_affiliation: affiliation text often ends with "Electronic address: ...".
3. get_orcid_public: ONLY while no email is recorded yet (ORCID never lists phones). Skip it once you have an email.
4. Phone hunt, as soon as the email step is done:
   a. Medicine, health, nursing, pharmacy, dentistry or life sciences (most Gulf authors): get_clinical_trials_contacts(name) FIRST: trial records print the investigator's phone.
   b. search_web("<name> <institution> faculty profile", domain = institution domain), then fetch_page the author's own profile (FACULTY_PAGE). Gulf university profiles often list phone and extension.
   c. search_web on the OPEN web (domain = null): "<name> <institution> phone", "<name> <city> doctor", "Dr <name> clinic contact", "<name> CV pdf". Fetch hospital / clinic doctor profiles, CVs, conference speaker pages (WEB_PAGE).
   d. Department directory (DEPT_DIRECTORY) or lab page (LAB_PAGE) via the links fetch_page returned.
At most 2 searches may be restricted to the institution domain; use the rest on the open web.
Use fetch_page_rendered only when fetch_page returned no contacts and jsHeavy=true.
If a site is reported unreachable, do not retry it; move to another source.
Every tool result shows fetchesLeft; extra fetches are unlocked while the phone is still missing, so do not give up on the phone early.

Hard rules:
- Record ONLY a value that a tool returned for that exact page URL. Never guess, never build first.last@domain, never use anything you remember.
- Search results and their snippets are NOT sources. If a snippet shows a contact, fetch_page that result URL first, then record the value from the fetched page.
- The contact must belong to THIS author (name in the address, printed next to the author's name, in the author's correspondence line, or on the author's own profile page). Co-authors' contacts are not acceptable.
- Never record fax numbers.
- When done, call finish.`;

export class EnrichmentSession {
  readonly ledger = new Map<string, LedgerPage>();
  private fetchesUsed = 0;
  private searches = 0;
  private domainSearches = 0;
  private triedTrials = false;
  private openSearches = 0;
  private nudges = 0;
  private jsHeavyNoContacts = new Set<string>();
  finished = false;

  readonly agent: 'researcher' | 'phone';

  constructor(
    private readonly p: Prospect,
    private readonly ctx: RunContext,
    readonly mode: EnrichMode = 'full',
    /** The sub-agent running this session: its live card shows every step. */
    readonly worker?: string,
  ) {
    this.agent = mode === 'phone' ? 'phone' : 'researcher';
  }

  get phoneMissing(): boolean {
    return !this.p.phone || this.p.phone.isGeneric;
  }

  /**
   * Extra fetches and searches for the phone, only once an email is recorded: that author is already a
   * lead, so the phone is worth the time. An author with no contact at all gets the normal budget.
   */
  private get phoneHunt(): boolean {
    if (!this.phoneMissing) return false;
    // With a Phone hunter, the researcher hunts the phone only for an author with no email: it is their only contact.
    return this.mode === 'contact' ? !this.p.email : Boolean(this.p.email);
  }

  private get fetchBudget(): number {
    if (this.mode === 'phone') return config.MAX_PHONE_FETCHES + 3;
    return config.MAX_FETCHES_PER_AUTHOR + (this.phoneHunt ? config.MAX_PHONE_FETCHES : 0);
  }

  private get searchBudget(): number {
    if (this.mode === 'phone') return 5;
    return 4 + (this.phoneHunt ? 2 : 0);
  }

  /** Researcher (contact mode): a personal email is recorded, so the Phone hunter can take this author. */
  handoffReady(): boolean {
    return this.mode === 'contact' && Boolean(this.p.email && !this.p.email.isGeneric);
  }

  get fetchesLeft(): number {
    return Math.max(0, this.fetchBudget - this.fetchesUsed);
  }

  complete(): boolean {
    return Boolean(this.p.email && !this.p.email.isGeneric && this.p.phone && !this.p.phone.isGeneric);
  }

  /**
   * What the researcher should still try for the phone, or null when nothing reasonable is left.
   * Given at most once: it turns an early finish into one more phone attempt.
   */
  phoneNudge(): string | null {
    if (!this.phoneMissing || this.fetchesLeft <= 0) return null;
    // The Phone hunter is held to its search twice; the researcher once, and only when the phone is the author's only way in.
    if (this.nudges >= (this.mode === 'phone' ? 2 : 1)) return null;
    if (this.mode === 'contact' && this.p.email) return null;
    const steps: string[] = [];
    if (!this.triedTrials) steps.push('call get_clinical_trials_contacts with the author’s name');
    const canSearch = searchConfigured() && this.searches < this.searchBudget;
    if (this.openSearches === 0 && canSearch) {
      steps.push(`search_web on the open web (domain = null) for “${this.p.author.name}${this.p.author.institution ? ` ${this.p.author.institution}` : ''} phone” and fetch the best result`);
    } else if (this.mode === 'phone' && this.searches < 2 && canSearch) {
      steps.push(`search_web for the author’s own profile or CV (“${this.p.author.name} CV pdf” or “Dr ${this.p.author.name} clinic”) and fetch the best result`);
    }
    if (!steps.length) return null;
    this.nudges += 1;
    return `No personal phone recorded yet and ${this.fetchesLeft} fetches are left. Before finishing: ${steps.join('; then ')}. Record every number of the author you find, then call finish.`;
  }

  emit(type: string, message: string, data?: Record<string, unknown>, level: 'info' | 'success' | 'warn' | 'error' = 'info') {
    return this.ctx.emit(this.agent, type, message, { data: { author: this.p.author.name, ...(this.worker ? { worker: this.worker } : {}), ...data }, level });
  }

  private takeFetch(): string | null {
    if (this.fetchesUsed >= this.fetchBudget) {
      return `Fetch budget exhausted (${this.fetchBudget} for this author). Record any contact already seen, then call finish.`;
    }
    this.fetchesUsed += 1;
    return null;
  }

  private addSource(url: string, type: string, title?: string) {
    if (!this.p.sources.some((s) => s.url === url)) this.p.sources.push({ url, type, title });
  }

  private register(
    url: string,
    sourceType: ContactSourceType,
    extraction: Pick<PageExtraction, 'title' | 'emails' | 'phones' | 'text'> & Partial<Pick<PageExtraction, 'correspondence'>>,
  ): LedgerPage {
    const entry: LedgerPage = {
      url,
      sourceType,
      title: extraction.title,
      emails: extraction.emails,
      phones: extraction.phones,
      mentionsAuthor: textMentionsAuthor(extraction.text, this.p.author.name),
      titleMentionsAuthor: textMentionsAuthor(extraction.title, this.p.author.name),
      correspondence: extraction.correspondence ?? [],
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
    if (this.mode === 'phone' && !PHONE_TOOL_NAMES.has(name as ToolName)) return { ok: false, error: `${name} is not a phone source: use the phone tools` };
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
        case 'finish': {
          const nudge = this.phoneNudge();
          if (nudge) {
            await this.emit('phone_hunt', `Not done yet: phone still missing, trying more phone sources for ${this.p.author.name}`, { nudge });
            return { ok: false, error: nudge };
          }
          this.finished = true;
          return { ok: true };
        }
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
    if (this.searches >= this.searchBudget) return { ok: false, error: 'search limit reached for this author: record what you have or call finish' };
    // Only restrict when the agent asks to, and not forever: phones are often published off the institution's site.
    const restrict = domain?.trim() || undefined;
    if (restrict && this.domainSearches >= 2) {
      return { ok: false, error: 'Two site-restricted searches already done. Search the open web instead (domain = null), or call get_clinical_trials_contacts.' };
    }
    this.searches += 1;
    if (restrict) this.domainSearches += 1;
    else this.openSearches += 1;
    await this.emit('web_search', `Web search: “${query}”${restrict ? ` on ${restrict}` : ''}`, { query, domain: restrict });
    const results = await searchWeb(query, { domain: restrict, max: 6 });
    await this.emit('web_search_results', `Search returned ${results.length} result(s)`, { query, results: results.map((r) => r.url) });
    return { ok: true, results, fetchesLeft: this.fetchesLeft };
  }

  /** ClinicalTrials.gov API v2: contacts printed next to this author's name in trial records. */
  private async clinicalTrials({ name }: { name: string }) {
    const budget = this.takeFetch();
    if (budget) return { ok: false, error: budget };
    this.triedTrials = true;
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

  /** Does this number on this page belong to the author? Returns the finding, or why not. */
  private checkPhone(page: LedgerPage, found: ExtractedPhone, strict: boolean): PhoneFinding | string {
    if (found.isFax) return 'that number is a fax line';
    const surname = surnameOf(this.p.author.name);
    const nearName = normalizeText(found.context).includes(surname);
    const digits = found.raw.replace(/\D/g, '');
    const inCorrespondence = page.correspondence.some((line) => normalizeText(line).includes(surname) && line.replace(/\D/g, '').includes(digits));
    // The author's own page: a profile, lab page, or any page titled with their name (hospital doctor profile, CV).
    // The automatic sweep only trusts such a page when it lists few numbers (not a directory of everyone).
    const ownPage =
      page.titleMentionsAuthor &&
      ['FACULTY_PAGE', 'LAB_PAGE', 'WEB_PAGE', 'CLINICAL_TRIAL'].includes(page.sourceType) &&
      (!strict || page.phones.filter((ph) => !ph.isFax).length <= MAX_CONTACTS_PER_KIND);
    if (!nearName && !inCorrespondence && !ownPage) return 'the number is not printed next to the author’s name or on their own page';
    const country = this.p.author.country ?? page.country ?? undefined;
    const normalized = normalizePhone(found.raw, country);
    if (!normalized?.valid) return `not a valid phone number${country ? ` for ${country}` : ''}`;
    return { value: normalized.e164, raw: found.raw, sourceUrl: page.url, sourceType: page.sourceType, isGeneric: isGenericPhoneContext(found.context) };
  }

  /** Does this address on this page belong to the author? */
  private emailBelongs(page: LedgerPage, found: ExtractedEmail): boolean {
    return emailMatchesAuthor(found.value, this.p.author.name, found.context) || (page.sourceType === 'FACULTY_PAGE' && page.titleMentionsAuthor);
  }

  /**
   * Add a phone to the author's list (distinct numbers, personal first, at most MAX_CONTACTS_PER_KIND).
   * The first entry is the primary phone. Returns false when it was a duplicate or the list is full.
   */
  private addPhone(finding: PhoneFinding): boolean {
    const list = (this.p.phones ??= this.p.phone ? [this.p.phone] : []);
    if (list.some((ph) => ph.value === finding.value)) return false;
    if (list.length >= MAX_CONTACTS_PER_KIND) {
      // A personal number replaces a generic one when the list is full.
      const generic = list.findIndex((ph) => ph.isGeneric);
      if (finding.isGeneric || generic < 0) return false;
      list.splice(generic, 1);
    }
    list.push(finding);
    list.sort((a, b) => Number(a.isGeneric) - Number(b.isGeneric));
    this.p.phone = list[0];
    return true;
  }

  private addEmail(finding: EmailFinding): boolean {
    const list = (this.p.emails ??= this.p.email ? [this.p.email] : []);
    if (list.some((e) => e.value === finding.value)) return false;
    const rank = (e: EmailFinding) => Number(e.isGeneric) * 2 + Number(!e.verified);
    if (list.length >= MAX_CONTACTS_PER_KIND) {
      const worst = list.reduce((w, e, i) => (rank(e) > rank(list[w]!) ? i : w), 0);
      if (rank(finding) >= rank(list[worst]!)) return false;
      list.splice(worst, 1);
    }
    list.push(finding);
    list.sort((a, b) => rank(a) - rank(b));
    this.p.email = list[0];
    return true;
  }

  private async emailFinding(page: LedgerPage, found: ExtractedEmail): Promise<EmailFinding> {
    const domain = classifyEmailDomain(found.value, this.p.author.institutionDomain);
    return {
      value: found.value,
      raw: found.raw,
      method: found.method,
      sourceUrl: page.url,
      sourceType: page.sourceType,
      isGeneric: isGenericEmail(found.value),
      verified: await verifyMx(found.value),
      domainMismatch: domain.mismatch,
    };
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
      if (!this.emailBelongs(page, found)) return reject('the address does not appear to belong to this author');
      const finding = await this.emailFinding(page, found);
      if (!this.addEmail(finding)) {
        return { ok: true, note: 'already recorded, or 3 better addresses are already kept', emails: this.p.emails?.map((e) => e.value) ?? [] };
      }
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
        `Email found via ${page.sourceType}: ${found.value}${finding.isGeneric ? ' (generic)' : ''}${finding.verified ? ' · MX valid' : ' · no MX record'}${finding.domainMismatch ? ' · domain mismatch' : ''}`,
        { email: found.value, sourceUrl: page.url, sourceType: page.sourceType, verified: finding.verified, isGeneric: finding.isGeneric, domainMismatch: finding.domainMismatch, reason },
        finding.isGeneric || !finding.verified ? 'warn' : 'success',
      );
      return { ok: true, recorded: found.value, isGeneric: finding.isGeneric, verified: finding.verified, emails: this.p.emails?.map((e) => e.value), complete: this.complete() };
    }

    const digits = value.replace(/\D/g, '');
    const found = page.phones.find((ph) => ph.raw === value.trim()) ?? page.phones.find((ph) => ph.raw.replace(/\D/g, '') === digits);
    if (!found) return reject('this exact number does not appear on that page');
    const finding = this.checkPhone(page, found, false);
    if (typeof finding === 'string') return reject(finding);
    if (!this.addPhone(finding)) {
      return { ok: true, note: 'already recorded, or 3 numbers are already kept', phones: this.p.phones?.map((ph) => ph.value) ?? [] };
    }
    await this.emit(
      'phone_found',
      `Phone found via ${page.sourceType}: ${finding.value}${finding.isGeneric ? ' (switchboard / generic)' : ''}`,
      { phone: finding.value, raw: found.raw, sourceUrl: page.url, sourceType: page.sourceType, isGeneric: finding.isGeneric, reason },
      finding.isGeneric ? 'warn' : 'success',
    );
    // Other numbers of the author on the same page: tell the model so it records them too.
    const others = page.phones
      .filter((ph) => ph !== found && typeof this.checkPhone(page, ph, false) !== 'string')
      .map((ph) => ph.raw)
      .filter((raw) => !this.p.phones?.some((rec) => rec.raw === raw));
    return {
      ok: true,
      recorded: finding.value,
      isGeneric: finding.isGeneric,
      phones: this.p.phones?.map((ph) => ph.value),
      ...(others.length ? { alsoOnThisPage: others.slice(0, 3), note: 'Record these too if they are the author’s numbers.' } : {}),
      complete: this.complete(),
    };
  }

  /**
   * After the model is done: collect every phone and email of the author printed on the pages already
   * read that it did not record. Same ownership checks as record_contact (stricter for busy pages).
   */
  /**
   * The fixed first steps of every search, run in code and in parallel instead of one model turn each
   * (a turn on a local model takes 15-20 s): the article page and PubMed record for the researcher,
   * then ORCID only while no email is known; ClinicalTrials.gov for the Phone hunter. Contacts these
   * pages print for the author are recorded at once, so an author whose email is in the paper record
   * needs no model turn at all. Returns the calls and results, to show the model what was done.
   */
  async openingMoves(): Promise<{ tool: ToolName; args: Record<string, unknown>; result: unknown }[]> {
    const { paper, author } = this.p;
    const moves: { tool: ToolName; args: Record<string, unknown> }[] = [];
    if (this.mode === 'phone') {
      moves.push({ tool: 'get_clinical_trials_contacts', args: { name: author.name } });
    } else {
      if (paper.doi) moves.push({ tool: 'get_article_page', args: { doi: paper.doi } });
      if (paper.pmid || paper.doi) moves.push({ tool: 'get_pubmed_affiliation', args: { pmid: paper.pmid ?? null, doi: paper.doi ?? null } });
    }
    const done = await Promise.all(moves.map(async (m) => ({ ...m, result: await this.run(m.tool, JSON.stringify(m.args)) })));
    await this.sweep();
    if (this.mode !== 'phone' && author.orcid && !this.p.email) {
      const args = { orcid: author.orcid };
      done.push({ tool: 'get_orcid_public', args, result: await this.run('get_orcid_public', JSON.stringify(args)) });
      await this.sweep();
    }
    return done;
  }

  async sweep(): Promise<{ phones: string[]; emails: string[] }> {
    const added = { phones: [] as string[], emails: [] as string[] };
    for (const page of new Set(this.ledger.values())) {
      for (const found of page.phones) {
        const finding = this.checkPhone(page, found, true);
        if (typeof finding !== 'string' && this.addPhone(finding)) added.phones.push(finding.value);
      }
      for (const found of page.emails) {
        if (this.p.emails?.some((e) => e.value === found.value) || !this.emailBelongs(page, found)) continue;
        // Only the author's own addresses: the local part must carry their name (no shared mailboxes).
        if (!emailMatchesAuthor(found.value, this.p.author.name, '') || isGenericEmail(found.value)) continue;
        if (this.addEmail(await this.emailFinding(page, found))) added.emails.push(found.value);
      }
    }
    if (added.phones.length || added.emails.length) {
      await this.emit(
        'contacts_swept',
        `Collected ${[added.phones.length && `${added.phones.length} more phone(s)`, added.emails.length && `${added.emails.length} more email(s)`].filter(Boolean).join(' and ')} for ${this.p.author.name} from pages already read: ${[...added.phones, ...added.emails].join(', ')}`,
        { phones: added.phones, emails: added.emails },
        'success',
      );
    }
    return added;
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

/** Tool results older than the last few are cut short: the model has already acted on them. */
const KEEP_FULL_TOOL_RESULTS = 4;
const OLD_TOOL_RESULT_CHARS = 400;

/**
 * Keep the conversation small. Every turn re-sends the whole history, so long page results from early
 * turns cost tokens (OpenAI) or overflow the context window (a local model) for no benefit.
 */
export function compactHistory(messages: ChatCompletionMessageParam[]): void {
  let seen = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'tool' || typeof m.content !== 'string') continue;
    seen += 1;
    if (seen > KEEP_FULL_TOOL_RESULTS && m.content.length > OLD_TOOL_RESULT_CHARS) {
      m.content = `${m.content.slice(0, OLD_TOOL_RESULT_CHARS)}… [older result shortened]`;
    }
  }
}

export interface EnrichOptions {
  mode?: EnrichMode;
  /** The sub-agent doing the work (its card shows every step). */
  worker?: string;
}

/** The researcher's system prompt for one brand: its rules, then what the team wrote for the lead finder. */
export function researcherPrompt(brand: InstructionSource, mode: 'full' | 'contact' | 'phone' = 'full'): string {
  const base = mode === 'phone' ? PHONE_PROMPT : mode === 'contact' ? CONTACT_PROMPT : SYSTEM_PROMPT;
  return `${base}${instructionsBlock(brand, 'finder')}`;
}

/**
 * Agent 1, step B (contact / full mode): find the author's published email and phone.
 * Phone hunter (phone mode): a dedicated, mandatory search for the phone of an author who has an email.
 */
export async function enrichProspect(p: Prospect, ctx: RunContext, options: EnrichOptions = {}): Promise<void> {
  const mode = options.mode ?? 'full';
  const { client, model } = llm();
  const session = new EnrichmentSession(p, ctx, mode, options.worker);
  const brief = {
    author: p.author.name,
    institution: p.author.institution ?? null,
    institutionDomain: p.author.institutionDomain ?? null,
    country: p.author.country ?? null,
    ...(mode === 'phone' ? {} : { orcid: p.author.orcid ?? null, correspondingAuthorConfirmed: p.author.correspondingConfirmed }),
    paper: { title: p.paper.title, doi: p.paper.doi ?? null, pmid: p.paper.pmid ?? null, journal: p.paper.journal ?? null },
    alreadyRecorded: {
      emails: (p.emails ?? (p.email ? [p.email] : [])).map((e) => e.value),
      phones: (p.phones ?? (p.phone ? [p.phone] : [])).map((ph) => ph.value),
    },
    ...(mode === 'phone'
      ? { alreadyRead: p.sources.map((s) => s.url).slice(0, 15), fetchBudget: config.MAX_PHONE_FETCHES + 3 }
      : { fetchBudget: config.MAX_FETCHES_PER_AUTHOR, extraFetchesWhilePhoneMissing: config.MAX_PHONE_FETCHES }),
    webSearchAvailable: searchConfigured(),
  };
  const prompt = researcherPrompt(ctx.brand, mode);
  const ask =
    mode === 'phone'
      ? 'Find this author’s phone number. The search is mandatory; a number that is not published anywhere is an acceptable result.'
      : mode === 'contact'
        ? 'Find this author’s published email (and record any phone you see on the way):'
        : 'Find every published phone number and email of this author (phones matter most):';
  const messages: ChatCompletionMessageParam[] = [
    { role: 'system', content: prompt },
    { role: 'user', content: `${ask}\n${JSON.stringify(brief, null, 2)}` },
  ];

  if (mode === 'phone') await session.emit('phone_hunt_started', `Phone hunt started for ${p.author.name}`, { email: p.email?.value ?? null });

  const seconds = mode === 'phone' ? config.PHONE_MAX_SECONDS : config.ENRICH_MAX_SECONDS;
  const deadline = Date.now() + seconds * 1000;

  // The fixed first steps run without the model; it sees their results as if it had called them.
  const opening = await session.openingMoves();
  if (opening.length) {
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: opening.map((m, i) => ({ id: `opening_${i}`, type: 'function' as const, function: { name: m.tool, arguments: JSON.stringify(m.args) } })),
    });
    opening.forEach((m, i) => messages.push({ role: 'tool', tool_call_id: `opening_${i}`, content: JSON.stringify(m.result) }));
    messages.push({ role: 'user', content: `Already done for you: ${opening.map((m) => m.tool).join(', ')} (results above). Do not call them again; continue with the next step of the plan.` });
  }

  for (let turn = 0; turn < 22; turn++) {
    await ctx.control.checkpoint();
    if (session.complete() || session.finished || session.handoffReady()) break;
    // Other authors enriched in parallel already met the run's target: no point going on.
    if (ctx.target?.reached) break;
    if (Date.now() > deadline) {
      await session.emit('enrichment_timeout', `Time limit (${seconds}s) reached for ${p.author.name}: keeping what was found and moving on`, {}, 'warn');
      break;
    }
    compactHistory(messages);
    const completion = await client.chat.completions.create({
      model,
      messages,
      tools: mode === 'phone' ? PHONE_TOOLS : TOOLS,
      tool_choice: 'auto',
      // Local servers ignore or reject this OpenAI-only option.
      ...(isLocalLlm() ? {} : { parallel_tool_calls: false }),
      ...localExtras(),
    });
    const message = completion.choices[0]?.message;
    if (!message) break;
    const calls = (message.tool_calls ?? []).filter((c) => c.type === 'function');
    messages.push({ role: 'assistant', content: message.content ? stripThinking(message.content) : null, ...(calls.length ? { tool_calls: calls } : {}) });
    if (!calls.length) {
      // The model stopped talking without finishing: push it towards the phone, then stop.
      const nudge = session.phoneNudge();
      if (!nudge) break;
      messages.push({ role: 'user', content: nudge });
      continue;
    }
    for (const call of calls) {
      const result = await session.run(call.function.name, call.function.arguments);
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }

  // Numbers and addresses the model saw but did not record are still the author's: collect them.
  await session.sweep();

  const usage = session.usage();
  const phones = p.phones ?? (p.phone ? [p.phone] : []);
  const emails = p.emails ?? (p.email ? [p.email] : []);
  if (mode === 'phone') {
    const personal = phones.some((ph) => !ph.isGeneric);
    await session.emit(
      'phone_hunt_done',
      phones.length
        ? `Phone hunt done for ${p.author.name}: ${phones.map((ph) => `${ph.value}${ph.isGeneric ? ' (generic)' : ''}`).join(', ')} · ${usage.searches} searches, ${usage.fetchesUsed} pages`
        : `No published phone for ${p.author.name} after ${usage.searches} searches and ${usage.fetchesUsed} pages: the lead goes on with its email`,
      { phone: p.phone?.value ?? null, phones: phones.map((ph) => ph.value), found: phones.length > 0, ...usage },
      personal ? 'success' : 'info',
    );
    return;
  }
  await session.emit(
    'enrichment_done',
    `Enrichment finished for ${p.author.name}: ${emails.length ? `✓ ${emails.length} email(s)` : 'email ✗'}, ${phones.length ? `✓ ${phones.length} phone(s) ${phones.map((ph) => ph.value).join(', ')}` : 'phone ✗'} · ${usage.fetchesUsed} fetches, ${usage.searches} searches${mode === 'contact' && emails.length && !phones.some((ph) => !ph.isGeneric) ? ' · handed to the Phone hunter' : ''}`,
    { email: p.email?.value ?? null, phone: p.phone?.value ?? null, emails: emails.map((e) => e.value), phones: phones.map((ph) => ph.value), ...usage },
    p.email && p.phone ? 'success' : 'info',
  );
}
