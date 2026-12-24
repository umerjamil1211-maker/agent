import { instructionsBlock, instructionsReminder } from '../lib/instructions.js';
import { checkDraftInstructions } from './instruction-check.js';
import { isFatalError } from '../orchestrator/types.js';
import type { Draft, Lead } from '@prisma/client';
import { config } from '../config.js';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { llm, localExtras, stripThinking } from '../lib/llm.js';
import { DRAFT_LEAD_SELECT, serializeDraft } from '../lib/serialize.js';
import type { BrandInfo, BrandService } from '../lib/brands.js';
import { DEFAULT_BRAND_ID } from '../lib/brand-context.js';
import type { RunContext } from '../orchestrator/types.js';
import { checkDraft, draftFooter, MAX_BODY_WORDS, parseDraftOutput } from './draft-rules.js';
import { errorMessage, sleep } from '../lib/util.js';

const AUTHOR_RULES = `- Open with the author's name and mention their paper by its exact title.
- Use ONLY the facts provided (paper, journal, date, analyst evidence). Do not invent achievements, citations or details.
- Offer 1-2 of the provided services and explain briefly why they fit this paper.
- Never claim partnership or affiliation with Wiley, Elsevier, Scopus, Springer, Taylor & Francis or any other publisher or index. Do not name any of them.
- Never promise acceptance or publication. Never name other clients or authors.`;

const BUSINESS_RULES = `- Greet the person by name if one is given, else the organisation's team ("Dear <organisation> team").
- Mention, in your own words, the signal that surfaced them (what the page said about them) so it is clear why you are writing.
- Use ONLY the facts provided (signal, analyst evidence). Do not invent details, numbers or past work.
- Offer 1-2 of the provided services and explain briefly how they help with that signal.
- Never promise results or guarantees. Never name other clients.`;

/** The outreach agent's instructions for one brand and kind of lead. */
export function outreachPrompt(brand: BrandInfo, leadType: 'author' | 'business'): string {
  return `You are the Outreach agent at ${brand.name} (${brand.websiteUrl}). You write ONE short, personal first email to ${leadType === 'author' ? 'an academic author' : 'a prospective customer'}.
${brand.summary ? `
About ${brand.name}: ${brand.summary}
` : ''}
Rules:
- Output format exactly:
Subject: <subject line>

<email body>
- Body max ${MAX_BODY_WORDS - 10} words. Plain text, no markdown, no placeholders like [Name].
${leadType === 'author' ? AUTHOR_RULES : BUSINESS_RULES}
- End with a simple, low-pressure question and sign off as "${brand.senderName}".
- Do NOT add an address or unsubscribe line: it is appended automatically.${instructionsBlock(brand, 'writer')}`;
}

function brief(lead: Lead, services: BrandService[]) {
  const evidence = Array.isArray(lead.evidence) ? (lead.evidence as { claim: string; sourceUrl: string }[]) : [];
  if (lead.leadType === 'business') {
    return {
      organisation: lead.institution ?? lead.name,
      person: lead.name !== lead.institution ? lead.name : null,
      role: lead.jobTitle,
      website: lead.website,
      signal: lead.paperTitle,
      offer: services.map((s) => ({ key: s.key, name: s.name })),
      analystEvidence: evidence.map((e) => e.claim),
      analystReasoning: lead.reasoning,
    };
  }
  return {
    authorName: lead.name,
    institution: lead.institution,
    paper: { title: lead.paperTitle, journal: lead.journal, publishedAt: lead.publishedAt?.toISOString().slice(0, 10) ?? null },
    offer: services.map((s) => ({ key: s.key, name: s.name })),
    analystEvidence: evidence.map((e) => e.claim),
    analystReasoning: lead.reasoning,
  };
}

/** The postal address under a brand's emails ('' when the brand has none yet: the draft is then flagged). */
export function brandAddress(brand: BrandInfo): string {
  return brand.address ?? (brand.id === DEFAULT_BRAND_ID ? config.macwillAddress : '');
}

/** The flag a draft gets when the brand has no postal address yet. */
export function noAddressIssue(brand: BrandInfo): string {
  return `${brand.name} has no postal address for the email footer: add it under Categories and brands → Edit brand, then edit this draft`;
}

/** Tries a dropped model stream may take before the draft fails. */
const MAX_STREAM_TRIES = 3;

/** A network hiccup that a second try usually gets past. */
export function isTransientError(error: unknown): boolean {
  const e = error as { status?: unknown; message?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
  if (typeof e?.status === 'number' && (e.status >= 500 || e.status === 408 || e.status === 429)) return true;
  const text = `${String(e?.message ?? '')} ${String(e?.code ?? '')} ${String(e?.cause?.code ?? '')}`;
  return /terminated|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|socket|timed? ?out|fetch failed|other side closed|network|premature close|aborted/i.test(text);
}

/** The rule check of a draft for this brand and lead. */
export function checkBrandDraft(brand: BrandInfo, lead: Pick<Lead, 'paperTitle' | 'leadType'>, draft: { subject: string; body: string }): string[] {
  if (!brandAddress(brand)) {
    return [
      noAddressIssue(brand),
      ...checkDraft({ ...draft, paperTitle: lead.leadType === 'business' ? '' : lead.paperTitle, address: draft.body, bannedNames: config.bannedNames, publishingRules: brand.engine === 'papers' }),
    ];
  }
  return checkDraft({
    ...draft,
    paperTitle: lead.leadType === 'business' ? '' : lead.paperTitle,
    address: brandAddress(brand),
    bannedNames: config.bannedNames,
    publishingRules: brand.engine === 'papers',
  });
}

async function publishDraft(draftId: string) {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: { lead: { select: DRAFT_LEAD_SELECT } },
  });
  if (!draft) return null;
  const payload = serializeDraft(draft);
  bus.publish({ kind: 'draft', payload });
  return payload;
}

/** Agent 4: stream a draft for a QUALIFIED lead. The draft waits for human review. */
export async function writeDraft(lead: Lead, ctx: RunContext): Promise<Draft> {
  if (lead.status !== 'QUALIFIED') throw new Error('outreach only runs for QUALIFIED leads');
  const { client, model } = llm();
  const brand = ctx.brand;
  const services = lead.relevantServices.map((key) => brand.services.find((s) => s.key === key)).filter((s): s is BrandService => Boolean(s)).slice(0, 2);
  const footer = draftFooter(brandAddress(brand), brand);
  const leadType = lead.leadType === 'business' ? 'business' : 'author';

  const created = await prisma.draft.create({ data: { leadId: lead.id, services: services.map((s) => s.key), status: 'GENERATING' } });
  await publishDraft(created.id);
  await ctx.emit('outreach', 'draft_started', `Drafting email to ${lead.name}`, { leadId: lead.id, data: { draftId: created.id } });

  let feedback = '';
  let subject = '';
  let body = '';
  let issues: string[] = [];

  // Code rules first; then the team's writing instructions, checked by a model. A third try is only
  // for drafts that keep the code rules but break an instruction.
  for (let attempt = 0; attempt < 3; attempt++) {
    await ctx.control.checkpoint();
    if (attempt > 0) bus.publish({ kind: 'token', payload: { draftId: created.id, leadId: lead.id, token: '', reset: true } });
    let raw = '';
    // A dropped connection ("terminated", a reset or a timeout) is tried again, not left as an error.
    for (let tryNo = 1; ; tryNo++) {
      raw = '';
      try {
        const stream = await client.chat.completions.create({
          model,
          stream: true,
          ...localExtras(),
          messages: [
            { role: 'system', content: outreachPrompt(brand, leadType) },
            { role: 'user', content: JSON.stringify(brief(lead, services), null, 2) + instructionsReminder(brand, 'writer') + feedback },
          ],
        });
        for await (const chunk of stream) {
          const token = chunk.choices[0]?.delta?.content ?? '';
          if (!token) continue;
          raw += token;
          bus.publish({ kind: 'token', payload: { draftId: created.id, leadId: lead.id, token } });
          if (ctx.control.stopped) break;
        }
        break;
      } catch (error) {
        if (isFatalError(error) || !isTransientError(error) || tryNo >= MAX_STREAM_TRIES) {
          // The empty draft row would wait forever as "generating": remove it, the lead keeps its status.
          await prisma.draft.delete({ where: { id: created.id } }).catch(() => undefined);
          throw error;
        }
        await ctx.emit('outreach', 'draft_reconnect', `Connection to the model dropped while drafting for ${lead.name} (${errorMessage(error)}): trying again`, {
          level: 'warn',
          leadId: lead.id,
          data: { draftId: created.id, try: tryNo + 1 },
        });
        bus.publish({ kind: 'token', payload: { draftId: created.id, leadId: lead.id, token: '', reset: true } });
        await sleep(1500 * tryNo);
      }
    }
    const parsed = parseDraftOutput(stripThinking(raw));
    subject = parsed.subject;
    body = `${parsed.body}\n\n${footer}`;
    const all = checkBrandDraft(brand, lead, { subject, body });
    // A missing postal address is the team's to add: rewriting the email cannot fix it.
    const missing = all.filter((i) => i === noAddressIssue(brand));
    issues = all.filter((i) => i !== noAddressIssue(brand));
    if (!issues.length && !ctx.control.stopped) {
      try {
        issues = await checkDraftInstructions({ subject, body: parsed.body }, brand);
      } catch (error) {
        if (isFatalError(error)) throw error;
        issues = []; // the check could not run: the draft still waits for review
      }
      if (issues.length && attempt === 2) {
        issues = [...missing, ...issues];
        break; // shown on the draft for the reviewer
      }
    } else if (attempt === 2) {
      issues = [...missing, ...issues];
      break;
    }
    if (!issues.length) {
      issues = missing;
      break;
    }
    feedback = `\n\nYour previous draft broke these rules, fix them all:\n- ${issues.join('\n- ')}`;
    await ctx.emit('outreach', 'draft_retry', `Draft for ${lead.name} broke ${issues.length} rule(s); rewriting`, {
      level: 'warn',
      leadId: lead.id,
      data: { draftId: created.id, issues },
    });
  }

  const draft = await prisma.draft.update({
    where: { id: created.id },
    data: { subject, body, flags: issues, status: 'PENDING_REVIEW' },
  });
  await publishDraft(draft.id);
  ctx.stats.drafts += 1;
  await ctx.emit(
    'outreach',
    issues.length ? 'draft_flagged' : 'draft_completed',
    issues.length ? `Draft for ${lead.name} needs edits before sending: ${issues.join('; ')}` : `Draft for ${lead.name} ready for review`,
    { level: issues.length ? 'warn' : 'success', leadId: lead.id, data: { draftId: draft.id, subject, issues } },
  );
  return draft;
}

export { publishDraft };
