import type { Draft, Lead } from '@prisma/client';
import { config } from '../config.js';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { llm, localExtras, stripThinking } from '../lib/llm.js';
import { serializeDraft } from '../lib/serialize.js';
import { SERVICES, type ServiceKey } from '../lib/services.js';
import type { RunContext } from '../orchestrator/types.js';
import { checkDraft, draftFooter, MAX_BODY_WORDS, parseDraftOutput } from './draft-rules.js';

  const SYSTEM_PROMPT = `You are the Outreach agent at MacWill Publishers (macwillpublishers.com). You write ONE short, personal first email to an academic author.

Rules:
- Output format exactly:
Subject: <subject line>

<email body>
- Body max ${MAX_BODY_WORDS - 10} words. Plain text, no markdown, no placeholders like [Name].
- Open with the author's name and mention their paper by its exact title.
- Use ONLY the facts provided (paper, journal, date, analyst evidence). Do not invent achievements, citations or details.
- Offer 1-2 of the provided MacWill services and explain briefly why they fit this paper.
- Never claim partnership or affiliation with Wiley, Elsevier, Scopus, Springer, Taylor & Francis or any other publisher or index. Do not name any of them.
- Never promise acceptance or publication. Never name other MacWill authors.
- End with a simple, low-pressure question and sign off as "The MacWill Publishers team".
- Do NOT add an address or unsubscribe line: it is appended automatically.`;

function brief(lead: Lead, services: ServiceKey[]) {
  const evidence = Array.isArray(lead.evidence) ? (lead.evidence as { claim: string; sourceUrl: string }[]) : [];
  return {
    authorName: lead.name,
    institution: lead.institution,
    paper: { title: lead.paperTitle, journal: lead.journal, publishedAt: lead.publishedAt?.toISOString().slice(0, 10) ?? null },
    offer: services.map((s) => ({ key: s, name: SERVICES[s] })),
    analystEvidence: evidence.map((e) => e.claim),
    analystReasoning: lead.reasoning,
  };
}

async function publishDraft(draftId: string) {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: { lead: { select: { id: true, name: true, institution: true, email: true, paperTitle: true, isDemo: true } } },
  });
  if (draft) bus.publish({ kind: 'draft', payload: serializeDraft(draft) });
  return draft;
}

/** Agent 4: stream a draft for a QUALIFIED lead. The draft waits for human review. */
export async function writeDraft(lead: Lead, ctx: RunContext): Promise<Draft> {
  if (lead.status !== 'QUALIFIED') throw new Error('outreach only runs for QUALIFIED leads');
  const { client, model } = llm();
  const services = (lead.relevantServices.filter((s): s is ServiceKey => s in SERVICES).slice(0, 2) as ServiceKey[]);
  const footer = draftFooter(config.macwillAddress);

  const created = await prisma.draft.create({ data: { leadId: lead.id, services, status: 'GENERATING' } });
  await publishDraft(created.id);
  await ctx.emit('outreach', 'draft_started', `Drafting email to ${lead.name}`, { leadId: lead.id, data: { draftId: created.id } });

  let feedback = '';
  let subject = '';
  let body = '';
  let issues: string[] = [];

  for (let attempt = 0; attempt < 2; attempt++) {
    await ctx.control.checkpoint();
    if (attempt > 0) bus.publish({ kind: 'token', payload: { draftId: created.id, leadId: lead.id, token: '', reset: true } });
    const stream = await client.chat.completions.create({
      model,
      stream: true,
      ...localExtras(),
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(brief(lead, services), null, 2) + feedback },
      ],
    });
    let raw = '';
    for await (const chunk of stream) {
      const token = chunk.choices[0]?.delta?.content ?? '';
      if (!token) continue;
      raw += token;
      bus.publish({ kind: 'token', payload: { draftId: created.id, leadId: lead.id, token } });
      if (ctx.control.stopped) break;
    }
    const parsed = parseDraftOutput(stripThinking(raw));
    subject = parsed.subject;
    body = `${parsed.body}\n\n${footer}`;
    issues = checkDraft({ subject, body, paperTitle: lead.paperTitle, address: config.macwillAddress, bannedNames: config.bannedNames });
    if (!issues.length) break;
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
