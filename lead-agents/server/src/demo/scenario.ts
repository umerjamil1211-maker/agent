import { randomInt, randomUUID } from 'node:crypto';
import type { ContactSourceType, Lead } from '@prisma/client';
import { checkDraft, draftFooter } from '../agents/draft-rules.js';
import { publishDraft } from '../agents/outreach.js';
import { config } from '../config.js';
import { updateAgent } from '../events/agents.js';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { SERVICES, type ServiceKey } from '../lib/services.js';
import { truncate } from '../lib/util.js';
import type { PipelineHandlers } from '../orchestrator/pipeline.js';
import { prospectLabel, type Analysis, type Prospect, type RunContext } from '../orchestrator/types.js';

/**
 * Demo mode: fictional authors at fictional institutions (reserved ".example" domains), replayed
 * through the real pipeline so every card, feed row, table and review action can be tried without
 * API keys. Qualification and dedupe run for real against the database; leads are marked isDemo
 * and "sending" a demo draft never sends an email.
 */

type Scenario = 'full' | 'obfuscated' | 'noPhone' | 'generic' | 'lowFit' | 'book' | 'rendered';

interface Institution {
  name: string;
  domain: string;
  country: string;
  phone: () => string; // printed form
  nonNative: boolean;
}

const INSTITUTIONS: Institution[] = [
  { name: 'Lahore Institute of Health Sciences', domain: 'lihs.example', country: 'PK', phone: () => `+92 42 3560 ${randomInt(1000, 9999)}`, nonNative: true },
  { name: 'Hanoi Institute of Applied Biology', domain: 'hiab-vn.example', country: 'VN', phone: () => `+84 24 3858 ${randomInt(1000, 9999)}`, nonNative: true },
  { name: 'University of Eastern Lagos', domain: 'uel-ng.example', country: 'NG', phone: () => `+234 803 ${randomInt(100, 999)} ${randomInt(1000, 9999)}`, nonNative: true },
  { name: 'Campinas Federal Research University', domain: 'cfru-br.example', country: 'BR', phone: () => `+55 19 3521 ${randomInt(1000, 9999)}`, nonNative: true },
  { name: 'Nile Delta Medical University', domain: 'ndmu-eg.example', country: 'EG', phone: () => `+20 2 2735 ${randomInt(1000, 9999)}`, nonNative: true },
  { name: 'Lakeshore State University', domain: 'lakeshore-state.example', country: 'US', phone: () => `+1 312 555 0${randomInt(100, 199)}`, nonNative: false },
  { name: 'Anatolian Technical University', domain: 'atu-tr.example', country: 'TR', phone: () => `+90 312 210 ${randomInt(1000, 9999)}`, nonNative: true },
  { name: 'Java Institute of Agriculture', domain: 'jia-id.example', country: 'ID', phone: () => `+62 21 786 ${randomInt(1000, 9999)}`, nonNative: true },
];

const GIVEN = ['Amara', 'Bilal', 'Thi Lan', 'Chidi', 'Larissa', 'Omar', 'Elif', 'Rizky', 'Farah', 'Mateus', 'Ngozi', 'Hoang', 'Selin', 'Ayesha', 'Dewi', 'Karim'];
const FAMILY = ['Okafor', 'Qureshi', 'Nguyen', 'Eze', 'Ferreira', 'Haddad', 'Yilmaz', 'Pratama', 'Siddiqui', 'Costa', 'Adeyemi', 'Tran', 'Demir', 'Malik', 'Santoso', 'Mansour'];
const JOURNALS = ['Journal of Applied Clinical Research', 'Environmental Systems Letters', 'International Review of Public Health', 'Agricultural Biotechnology Reports', 'Materials and Process Engineering'];
const TITLES = [
  'Community-level determinants of antibiotic resistance in peri-urban clinics',
  'Low-cost soil moisture sensing for smallholder irrigation planning',
  'Maternal nutrition programmes and early childhood growth outcomes',
  'Heat stress tolerance markers in tropical rice cultivars',
  'Machine-learning triage of diabetic retinopathy in primary care',
  'Biochar amendments and nitrogen retention in degraded farmland',
  'Air quality exposure and paediatric asthma admissions',
  'Recycled aggregate concrete under cyclic thermal loading',
];

const SCENARIOS: Scenario[] = ['full', 'obfuscated', 'noPhone', 'book', 'generic', 'lowFit', 'rendered'];

const demoAnalysis = new WeakMap<Prospect, Analysis>();
const demoScenario = new WeakMap<Prospect, Scenario>();
const demoPhone = new WeakMap<Prospect, string>();

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function orcid(): string {
  const block = () => String(randomInt(0, 10000)).padStart(4, '0');
  return `0000-000${randomInt(1, 4)}-${block()}-${block()}`;
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

function e164(printed: string): string {
  return `+${printed.replace(/\D/g, '')}`;
}

function makeProspects(count: number): Prospect[] {
  const given = shuffle(GIVEN);
  const family = shuffle(FAMILY);
  const titles = shuffle(TITLES);
  const institutions = shuffle(INSTITUTIONS.filter((i) => i.country !== 'US'));
  const us = INSTITUTIONS.find((i) => i.country === 'US')!;
  const out: Prospect[] = [];
  for (let i = 0; i < count; i++) {
    const scenario = SCENARIOS[i % SCENARIOS.length]!;
    const inst = scenario === 'lowFit' ? us : institutions[i % institutions.length]!;
    const name = `${given[i % given.length]} ${family[i % family.length]}`;
    const title = titles[i % titles.length]!;
    const doi = `10.5555/demo.${randomInt(100000, 999999)}`;
    const p: Prospect = {
      key: randomUUID(),
      author: {
        name,
        orcid: orcid(),
        openalexId: `A${randomInt(1_000_000_000, 9_999_999_999)}`,
        institution: inst.name,
        institutionDomain: inst.domain,
        country: inst.country,
        correspondingConfirmed: true,
      },
      paper: {
        title,
        doi,
        journal: JOURNALS[i % JOURNALS.length],
        publishedAt: scenario === 'lowFit' ? daysAgoIso(150) : daysAgoIso(randomInt(4, 40)),
        source: (['openalex', 'crossref', 'pubmed'] as const)[i % 3]!,
        topics: [],
        type: scenario === 'book' ? 'book' : 'article',
      },
      isBookAuthor: scenario === 'book',
      sources: [{ url: `https://openalex.org/works/W${randomInt(1_000_000, 9_999_999)}`, type: 'OPENALEX', title }],
      enrichAttempts: 1,
    };
    demoScenario.set(p, scenario);
    demoPhone.set(p, inst.phone());
    out.push(p);
  }
  return out;
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
}

function localPart(name: string): string {
  const parts = name.toLowerCase().replace(/[^a-z ]/g, '').split(' ').filter(Boolean);
  return `${parts[0]}.${parts[parts.length - 1]}`;
}

async function step(ctx: RunContext, min = 450, max = 1100): Promise<void> {
  await ctx.control.delay(randomInt(min, max));
}

async function setEmail(p: Prospect, ctx: RunContext, value: string, raw: string, sourceType: ContactSourceType, sourceUrl: string, method: 'mailto' | 'text' | 'obfuscated') {
  const generic = /^(info|office|admin)@/.test(value);
  p.email = { value, raw, sourceUrl, sourceType, method, isGeneric: generic, verified: true, domainMismatch: false };
  if (method === 'obfuscated') {
    await ctx.emit('researcher', 'obfuscated_decoded', `Decoded obfuscated email “${raw}” → ${value}`, { data: { raw, value, method, url: sourceUrl } });
    await step(ctx, 250, 500);
  }
  await ctx.emit('researcher', 'email_found', `Email found via ${sourceType}: ${value}${generic ? ' (generic)' : ''} · MX valid`, {
    level: generic ? 'warn' : 'success',
    data: { email: value, sourceUrl, sourceType, verified: true, isGeneric: generic, author: p.author.name },
  });
}

async function setPhone(p: Prospect, ctx: RunContext, sourceType: ContactSourceType, sourceUrl: string) {
  const raw = demoPhone.get(p) ?? '+92 42 3560 1234';
  p.phone = { value: e164(raw), raw, sourceUrl, sourceType, isGeneric: false };
  await ctx.emit('researcher', 'phone_found', `Phone found via ${sourceType}: ${e164(raw)}`, {
    level: 'success',
    data: { phone: e164(raw), raw, sourceUrl, sourceType, author: p.author.name },
  });
}

async function fetched(p: Prospect, ctx: RunContext, kind: string, url: string, type: string, counts: string) {
  if (!p.sources.some((s) => s.url === url)) p.sources.push({ url, type, title: `${p.author.name} · ${kind}` });
  await ctx.emit('researcher', 'page_fetched', `Fetched ${kind}: ${url.replace(/^https?:\/\//, '')} · ${counts}`, {
    data: { url, status: 200, fromCache: false, sourceType: type, author: p.author.name },
  });
}

async function search(p: Prospect, ctx: RunContext, what: string) {
  const domain = p.author.institutionDomain;
  await ctx.emit('researcher', 'web_search', `Web search: “${p.author.name} ${p.author.institution} ${what}” on ${domain}`, {
    data: { query: `${p.author.name} ${p.author.institution} ${what}`, domain },
  });
  await step(ctx, 300, 700);
}

async function demoEnrich(p: Prospect, ctx: RunContext): Promise<void> {
  const scenario = demoScenario.get(p) ?? 'full';
  const domain = p.author.institutionDomain!;
  const article = `https://doi.org/${p.paper.doi}`;
  const profile = `https://www.${domain}/people/${slug(p.author.name)}`;
  const directory = `https://www.${domain}/department/staff-directory`;
  const lab = `https://www.${domain}/labs/${slug(p.author.name.split(' ').pop() ?? 'lab')}-group`;
  const email = `${localPart(p.author.name)}@${domain}`;

  await step(ctx);
  if (!p.email) {
    if (scenario === 'obfuscated') {
      await fetched(p, ctx, 'article page', article, 'ARTICLE', '0 email(s), 0 phone(s)');
      await step(ctx);
      await search(p, ctx, 'faculty profile');
      await fetched(p, ctx, 'faculty profile', profile, 'FACULTY_PAGE', '1 email(s), 1 phone(s)');
      await step(ctx, 300, 600);
      await setEmail(p, ctx, email, `${localPart(p.author.name)} [at] ${domain.replace('.', ' [dot] ')}`, 'FACULTY_PAGE', profile, 'obfuscated');
    } else if (scenario === 'generic') {
      await fetched(p, ctx, 'article page', article, 'ARTICLE', '0 email(s), 0 phone(s)');
      await step(ctx);
      await search(p, ctx, 'department directory');
      await fetched(p, ctx, 'department directory', directory, 'DEPT_DIRECTORY', '1 email(s), 0 phone(s)');
      await step(ctx, 300, 600);
      await setEmail(p, ctx, `info@${domain}`, `info@${domain}`, 'DEPT_DIRECTORY', directory, 'mailto');
    } else {
      await fetched(p, ctx, 'article page', article, 'ARTICLE', '1 email(s), 0 phone(s)');
      await step(ctx, 300, 600);
      await setEmail(p, ctx, email, email, 'ARTICLE', article, 'text');
    }
  }

  if (!p.phone) {
    await step(ctx);
    if (scenario === 'noPhone' && p.enrichAttempts <= 1) {
      await ctx.emit('researcher', 'page_fetched', `Read PubMed affiliation · 0 phone(s)`, { data: { sourceType: 'PUBMED', author: p.author.name } });
      await step(ctx);
      await ctx.emit('researcher', 'page_fetched', `Read public ORCID record ${p.author.orcid} · no public phone`, { data: { sourceType: 'ORCID' } });
      await step(ctx);
      await search(p, ctx, 'faculty profile');
      await fetched(p, ctx, 'faculty profile', profile, 'FACULTY_PAGE', '1 email(s), 0 phone(s)');
      await step(ctx);
      await ctx.emit('researcher', 'page_blocked', `Skipped department directory: login-protected page`, {
        level: 'warn',
        data: { url: `https://intranet.${domain}/login`, reason: 'login-protected page' },
      });
    } else if (scenario === 'rendered') {
      await search(p, ctx, 'faculty profile');
      await fetched(p, ctx, 'faculty profile', profile, 'FACULTY_PAGE', '0 email(s), 0 phone(s)');
      await step(ctx);
      await ctx.emit('researcher', 'rendered_fetch', `Page is JavaScript-rendered: opening it in headless Chromium`, { data: { url: profile } });
      await step(ctx, 900, 1600);
      await fetched(p, ctx, 'faculty profile (rendered)', profile, 'FACULTY_PAGE', '1 email(s), 1 phone(s)');
      await setPhone(p, ctx, 'FACULTY_PAGE', profile);
    } else if (scenario === 'noPhone') {
      // re-enrich run: the lab page lists the number
      await search(p, ctx, 'lab group');
      await fetched(p, ctx, 'lab page', lab, 'LAB_PAGE', '1 email(s), 1 phone(s)');
      await setPhone(p, ctx, 'LAB_PAGE', lab);
    } else {
      if (scenario !== 'obfuscated') {
        await search(p, ctx, 'faculty profile');
        await fetched(p, ctx, 'faculty profile', profile, 'FACULTY_PAGE', '1 email(s), 1 phone(s)');
      }
      await step(ctx, 300, 600);
      await setPhone(p, ctx, 'FACULTY_PAGE', profile);
    }
  }

  if (scenario === 'generic' && p.enrichAttempts > 1 && p.email?.isGeneric) {
    await search(p, ctx, 'faculty profile');
    await fetched(p, ctx, 'faculty profile', profile, 'FACULTY_PAGE', '1 email(s), 0 phone(s)');
    p.email = undefined;
    await setEmail(p, ctx, email, email, 'FACULTY_PAGE', profile, 'mailto');
  }

  await ctx.emit(
    'researcher',
    'enrichment_done',
    `Enrichment finished for ${p.author.name}: email ${p.email ? `✓ ${p.email.sourceType}` : '✗'}, phone ${p.phone ? `✓ ${p.phone.sourceType}` : '✗'}`,
    { level: p.email && p.phone ? 'success' : 'info', data: { author: p.author.name } },
  );
}

function analysisFor(p: Prospect): Analysis {
  const preset = demoAnalysis.get(p);
  if (preset) return preset;
  const scenario = demoScenario.get(p) ?? 'full';
  const inst = INSTITUTIONS.find((i) => i.domain === p.author.institutionDomain);
  const article = `https://doi.org/${p.paper.doi}`;
  const record = p.sources[0]?.url ?? article;
  const services: ServiceKey[] = [];
  if (p.isBookAuthor) services.push('book_publishing');
  if (inst?.nonNative) services.push('scientific_editing');
  if (scenario !== 'lowFit') services.push('article_promotion');
  const evidence = [
    { claim: `Corresponding author of “${p.paper.title}” (${p.paper.journal}, ${p.paper.publishedAt})`, sourceUrl: record },
    { claim: `Affiliated with ${p.author.institution}, ${p.author.country}`, sourceUrl: p.sources.find((s) => s.type === 'FACULTY_PAGE')?.url ?? record },
  ];
  if (p.isBookAuthor) evidence.push({ claim: 'The publication is a book, not a journal article', sourceUrl: record });
  const fitScore = scenario === 'lowFit' ? randomInt(32, 52) : randomInt(68, 92);
  const reasoning =
    scenario === 'lowFit'
      ? 'Native-English institution and the paper is several months old; little sign of an immediate editing or promotion need.'
      : `${inst?.nonNative ? 'Author works in a non-native-English region, so language editing is relevant. ' : ''}The paper is recent, so promotion and post-publication support fit now.${p.isBookAuthor ? ' As a book author they may need book publishing support.' : ''}`;
  return { relevantServices: services.slice(0, 3), evidence, fitScore, reasoning };
}

function draftText(lead: Lead): { subject: string; body: string; services: ServiceKey[] } {
  const services = (lead.relevantServices.filter((s): s is ServiceKey => s in SERVICES).slice(0, 2) as ServiceKey[]);
  const surname = lead.name.split(' ').pop();
  const lines: Record<ServiceKey, string> = {
    scientific_editing: 'Our scientific editors can polish language and structure for your next manuscript while keeping your argument intact.',
    writing_editing: 'Our editors can help tighten the writing of your next manuscript before submission.',
    translation: 'We also offer academic translation if you publish in more than one language.',
    article_promotion: 'Because the paper is newly published, our article promotion service can help it reach researchers in your field.',
    post_publication_support: 'We also support authors after publication, from summaries to sharing results with practitioners.',
    book_publishing: 'If you are planning a further book, our book publishing team handles editing, design and distribution.',
    journal_selection: 'For your next study, our journal selection service shortlists journals that match its scope.',
    research_publishing: 'We support researchers through the full publishing process, from preparation to submission.',
  };
  const subject = `Your recent paper in ${lead.journal ?? 'your journal'}`;
  const body = [
    `Dear Dr ${surname},`,
    '',
    `Congratulations on “${lead.paperTitle}”${lead.journal ? ` in ${lead.journal}` : ''}.`,
    '',
    services.map((s) => lines[s]).join(' '),
    '',
    'Would a short overview of how this works be useful?',
    '',
    'The MacWill Publishers team',
    '',
    draftFooter(config.macwillAddress),
  ].join('\n');
  return { subject, body, services };
}

async function demoDraft(lead: Lead, ctx: RunContext): Promise<void> {
  const { subject, body, services } = draftText(lead);
  const created = await prisma.draft.create({ data: { leadId: lead.id, services, status: 'GENERATING' } });
  await publishDraft(created.id);
  await ctx.emit('outreach', 'draft_started', `Drafting email to ${lead.name}`, { leadId: lead.id, data: { draftId: created.id } });
  const text = `Subject: ${subject}\n\n${body}`;
  for (const token of text.split(/(\s+)/)) {
    if (!token) continue;
    await ctx.control.delay(token.trim() ? randomInt(25, 70) : 5);
    bus.publish({ kind: 'token', payload: { draftId: created.id, leadId: lead.id, token } });
  }
  const flags = checkDraft({ subject, body, paperTitle: lead.paperTitle, address: config.macwillAddress, bannedNames: config.bannedNames });
  await prisma.draft.update({ where: { id: created.id }, data: { subject, body, flags, status: 'PENDING_REVIEW' } });
  await publishDraft(created.id);
  ctx.stats.drafts += 1;
  await ctx.emit('outreach', 'draft_completed', `Draft for ${lead.name} ready for review`, {
    level: 'success',
    leadId: lead.id,
    data: { draftId: created.id, subject },
  });
}

/** Rebuild a demo prospect from a stored lead (re-enrich). */
export function demoSeedFromLead(lead: Lead, p: Prospect): Prospect {
  demoScenario.set(p, lead.missingFields.includes('personal_email') ? 'generic' : 'noPhone');
  const inst = INSTITUTIONS.find((i) => i.domain === lead.institutionDomain);
  demoPhone.set(p, inst?.phone() ?? '+92 42 3560 1234');
  demoAnalysis.set(p, {
    relevantServices: lead.relevantServices,
    evidence: (lead.evidence as Analysis['evidence']) ?? [],
    fitScore: lead.fitScore ?? 0,
    reasoning: lead.reasoning ?? '',
  });
  return p;
}

export function demoHandlers(maxLeads: number, seeds?: Prospect[]): PipelineHandlers {
  return {
    async research(ctx, handOff) {
      if (seeds) {
        for (const p of seeds) {
          await ctx.control.checkpoint();
          updateAgent('researcher', { status: 'running', currentTask: `Re-enriching ${p.author.name}`, active: { id: p.key, label: prospectLabel(p) } });
          await ctx.emit('researcher', 'reenrich_started', `Re-enriching ${p.author.name} (attempt ${p.enrichAttempts})`, { leadId: p.existingLeadId });
          await demoEnrich(p, ctx);
          ctx.stats.enriched += 1;
          handOff(p);
        }
        return;
      }
      const prospects = makeProspects(Math.max(1, Math.min(maxLeads, 12)));
      updateAgent('researcher', { status: 'running', currentTask: 'Searching OpenAlex, Crossref and PubMed for “public health”' });
      for (const [source, label] of [['openalex', 'OpenAlex'], ['crossref', 'Crossref'], ['pubmed', 'PubMed']] as const) {
        await ctx.emit('researcher', 'search_started', `Searching ${label} for “public health”`, { data: { source, topic: 'public health', sinceDays: 60 } });
        await step(ctx, 600, 1200);
        const mine = prospects.filter((p) => p.paper.source === source);
        await ctx.emit('researcher', 'search_results', `${label}: ${mine.length + randomInt(2, 6)} recent papers, ${mine.length} new authors`, {
          data: { source, papers: mine.map((p) => ({ title: p.paper.title, author: p.author.name, doi: p.paper.doi })) },
        });
      }
      ctx.stats.discovered += prospects.length;

      // One deliberate duplicate: the same author surfacing again through another paper.
      const original = prospects[0];
      for (const [i, p] of prospects.entries()) {
        await ctx.control.checkpoint();
        updateAgent('researcher', {
          status: 'running',
          currentTask: `Finding published contacts for ${p.author.name}`,
          active: { id: p.key, label: truncate(prospectLabel(p), 80) },
          queued: prospects.slice(i + 1).map((r) => ({ id: r.key, label: truncate(prospectLabel(r), 80) })),
        });
        await demoEnrich(p, ctx);
        ctx.stats.enriched += 1;
        if (p.email) ctx.stats.withEmail += 1;
        if (p.phone) ctx.stats.withPhone += 1;
        handOff(p);
        if (i === 2 && original) {
          const dup: Prospect = { ...original, key: randomUUID(), paper: { ...original.paper, doi: `10.5555/demo.${randomInt(100000, 999999)}`, title: TITLES[7]! }, sources: [...original.sources] };
          demoScenario.set(dup, 'full');
          demoPhone.set(dup, demoPhone.get(original) ?? '+92 42 3560 1234');
          await step(ctx);
          await ctx.emit('researcher', 'search_results', `PubMed: another recent paper by ${dup.author.name}`, { data: { source: 'pubmed', doi: dup.paper.doi } });
          await demoEnrich(dup, ctx);
          handOff(dup);
        }
      }
    },
    async analyze(p, ctx) {
      await step(ctx, 700, 1500);
      return analysisFor(p);
    },
    draft: demoDraft,
  };
}
