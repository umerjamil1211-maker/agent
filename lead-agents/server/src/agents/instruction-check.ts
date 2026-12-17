import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { teamRules } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { anyCountryName } from '../lib/regions.js';
import { normalizeText, truncate } from '../lib/util.js';
import type { Prospect } from '../orchestrator/types.js';

/**
 * The team's instructions, checked in a loop rather than only hoped for in the prompt:
 * - every lead is checked against the instructions about WHICH leads to take; a judge says whether
 *   a fact about the lead goes against one, a critic checks that verdict, and only a break both
 *   agree on (with the instruction quoted word for word) rejects the lead;
 * - every email draft is checked against the instructions about HOW to write; what it breaks goes
 *   back to the writer as feedback, like the code rules of a draft.
 */

export const INSTRUCTION_ROUNDS = 2;

const LeadVerdictSchema = z.object({ breaks: z.boolean(), rule: z.string(), fact: z.string(), reason: z.string() });
export type LeadVerdict = z.infer<typeof LeadVerdictSchema>;

const LEAD_PROMPT = `You check ONE lead against the team's instructions about WHICH leads to take.

Rules:
- Only instructions about who to include or leave out count: the kind of business or person, industry, size, country or city, how new it is, what it must or must not be. Ignore instructions about writing, tone, searching or timing.
- breaks: true only when a fact in the lead data clearly goes against such an instruction ("only restaurants" and the lead is a dental clinic; "skip hotel chains" and the lead is a hotel chain; "only UAE" and the lead is in Pakistan).
- When the data does not show the fact (unknown size, unknown country, nothing about the type), breaks is false: never guess.
- rule: the instruction it breaks, copied word for word; "" when it breaks none.
- fact: the fact from the lead data that breaks it, copied; "" when none.
- reason: one short sentence.`;

/** Instructions about which leads to take: the finder's and the analyst's (plus "all"). */
export function leadRules(brand: BrandInfo): string {
  return teamRules(brand, ['finder', 'analyst']);
}

export function leadCheckPrompt(brand: BrandInfo, rules: string): string {
  return `${LEAD_PROMPT}\n\nClient: ${brand.name} (${brand.websiteUrl})\n\nThe team's instructions:\n${rules}`;
}

/** What the checker sees of a lead: the facts the agents found, nothing more. */
export function leadFacts(p: Prospect): Record<string, unknown> {
  const country = p.author.country ? (anyCountryName(p.author.country) ?? p.author.country) : null;
  if (p.leadType === 'business') {
    return {
      organisation: p.author.institution ?? p.author.name,
      person: p.author.name !== p.author.institution ? p.author.name : null,
      role: p.jobTitle ?? null,
      website: p.website ?? null,
      country,
      whyFound: p.paper.title,
      foundOn: p.post ? `${p.post.network} post ${p.post.url}` : (p.sources[0]?.title ?? p.sources[0]?.url ?? null),
      theirOwnWebsite: p.siteAbout ? truncate(p.siteAbout, 1500) : null,
      linkedin: p.linkedin ? { headline: p.linkedin.headline ?? null, location: p.linkedin.location ?? null } : null,
    };
  }
  return { author: p.author.name, institution: p.author.institution ?? null, country, paper: p.paper.title, journal: p.paper.journal ?? null, topics: p.paper.topics };
}

/** Is the quoted instruction really one of the team's (word for word, or nearly)? */
export function quotesRule(rule: string, rules: string): boolean {
  const quote = normalizeText(rule);
  if (quote.length < 4) return false;
  const all = normalizeText(rules);
  if (all.includes(quote)) return true;
  const words = quote.split(' ').filter((w) => w.length >= 3);
  if (words.length < 2) return false;
  const have = new Set(all.split(' '));
  return words.filter((w) => have.has(w)).length / words.length >= 0.8;
}

export interface LeadInstructionResult {
  /** The instruction the lead breaks, when both rounds agree; undefined when it may be kept. */
  broken?: { rule: string; fact: string; reason: string };
  rounds: LeadVerdict[];
}

/** Checks one lead against the team's lead instructions: judge, then a critic on a break. */
export async function checkLeadInstructions(p: Prospect, brand: BrandInfo): Promise<LeadInstructionResult> {
  const rules = leadRules(brand);
  if (!rules) return { rounds: [] };
  const system = leadCheckPrompt(brand, rules);
  const facts = JSON.stringify(leadFacts(p), null, 2);
  const rounds: LeadVerdict[] = [];
  const first = await parseStructured(LeadVerdictSchema, 'instruction_check', [
    { role: 'system', content: system },
    { role: 'user', content: facts },
  ]);
  rounds.push(first);
  if (!first.breaks || !quotesRule(first.rule, rules)) return { rounds };
  // A rejection is final, so a second look checks it before the lead is dropped.
  const second = await parseStructured(LeadVerdictSchema, 'instruction_check', [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `${facts}\n\nAnother checker says this lead breaks “${first.rule}” because: ${first.fact || first.reason}. Check it yourself: is that fact really in the data above, and does it really go against that instruction? When the data does not clearly show it, breaks is false.`,
    },
  ]);
  rounds.push(second);
  if (second.breaks && quotesRule(second.rule || first.rule, rules)) {
    return { broken: { rule: (second.rule || first.rule).trim(), fact: (second.fact || first.fact).trim(), reason: (second.reason || first.reason).trim() }, rounds };
  }
  return { rounds };
}

/** The reason a lead is rejected for the team's instructions. */
export function instructionReason(broken: NonNullable<LeadInstructionResult['broken']>): string {
  return `Against the team's instruction “${truncate(broken.rule, 120)}”${broken.fact ? `: ${truncate(broken.fact, 120)}` : ''}`;
}

// ---------------------------------------------------------------- drafts

const DraftVerdictSchema = z.object({ broken: z.array(z.object({ rule: z.string(), problem: z.string() })) });

const DRAFT_PROMPT = `You check ONE outreach email against the team's instructions about HOW to write.

Rules:
- Only instructions about the email count: length, tone, language, what to mention or never mention, how to greet or sign off, offers, links. Ignore instructions about which leads to take or where to search.
- List each instruction the email clearly breaks: rule copied word for word, problem in one short sentence ("the email is 160 words, the team asked for under 80").
- An instruction the email follows, or that does not apply to this email, is not listed. When in doubt, do not list it.
- Return an empty list when the email follows them all.`;

/** Instructions about writing: the writer's (plus "all"). */
export function writingRules(brand: BrandInfo): string {
  return teamRules(brand, ['writer']);
}

/** What the email breaks of the team's writing instructions, as feedback lines for the writer. */
export async function checkDraftInstructions(draft: { subject: string; body: string }, brand: BrandInfo): Promise<string[]> {
  const rules = writingRules(brand);
  if (!rules) return [];
  const parsed = await parseStructured(DraftVerdictSchema, 'draft_instruction_check', [
    { role: 'system', content: `${DRAFT_PROMPT}\n\nThe ${brand.name} team's instructions:\n${rules}` },
    { role: 'user', content: `Subject: ${draft.subject}\n\n${draft.body}` },
  ]);
  return parsed.broken
    .filter((b) => quotesRule(b.rule, rules) && b.problem.trim())
    .slice(0, 4)
    .map((b) => `Team instruction “${truncate(b.rule.trim(), 100)}”: ${truncate(b.problem.trim(), 160)}`);
}
