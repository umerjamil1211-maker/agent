import { z } from 'zod';

/**
 * Instructions the team writes for the agents, per category and per brand, as part of each agent's
 * system prompt. "all" goes to every agent; the others to one agent each. A brand's instructions
 * come after its category's, so they win where the two disagree. The rules written in code (only
 * facts from fetched pages, contacts printed on the page, the email footer, the review queue) still
 * hold whatever the instructions say.
 */
export const AGENT_KEYS = ['all', 'strategist', 'finder', 'analyst', 'writer'] as const;
export type InstructionKey = (typeof AGENT_KEYS)[number];
export type PromptAgent = Exclude<InstructionKey, 'all'>;
export type Instructions = Partial<Record<InstructionKey, string>>;

export const MAX_INSTRUCTION_CHARS = 2000;

export const AGENT_LABELS: Record<InstructionKey, string> = {
  all: 'All agents',
  strategist: 'Source strategist',
  finder: 'Lead finder',
  analyst: 'Analyst',
  writer: 'Email writer',
};

export const instructionsSchema = z.object(
  Object.fromEntries(AGENT_KEYS.map((k) => [k, z.string().max(MAX_INSTRUCTION_CHARS).optional()])) as Record<InstructionKey, z.ZodOptional<z.ZodString>>,
);

/** Stored instructions, cleaned: only known agents, trimmed, empty ones dropped. */
export function parseInstructions(value: unknown): Instructions {
  const out: Instructions = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const key of AGENT_KEYS) {
    const text = (value as Record<string, unknown>)[key];
    if (typeof text === 'string' && text.trim()) out[key] = text.trim().slice(0, MAX_INSTRUCTION_CHARS);
  }
  return out;
}

/** Applies an edit: a key given as "" is removed, keys left out are kept. */
export function mergeInstructions(current: unknown, patch: Instructions): Instructions {
  const next: Record<string, string | undefined> = { ...parseInstructions(current) };
  for (const key of AGENT_KEYS) if (patch[key] !== undefined) next[key] = patch[key];
  return parseInstructions(next);
}

export interface InstructionSource {
  name: string;
  categoryName: string;
  instructions?: { category: Instructions; brand: Instructions };
}

/** The team's instructions an agent gets, the category's first, then the brand's (which win). */
export function instructionsFor(brand: InstructionSource, agent: PromptAgent): { category: string[]; brand: string[] } {
  const pick = (set: Instructions) => [set.all, set[agent]].filter((t): t is string => Boolean(t?.trim()));
  return { category: pick(brand.instructions?.category ?? {}), brand: pick(brand.instructions?.brand ?? {}) };
}

/** Every instruction for these agents as one text, or "" when the team wrote none. */
export function teamRules(brand: InstructionSource, agents: PromptAgent[]): string {
  const lines: string[] = [];
  for (const agent of agents) {
    const set = instructionsFor(brand, agent);
    for (const t of [...set.category, ...set.brand]) if (!lines.includes(t)) lines.push(t);
  }
  return lines.join('\n');
}

/**
 * The block appended to an agent's system prompt, or "" when nobody wrote instructions for it.
 * Binding: a small model follows what is written as an order, near the end of the prompt.
 */
export function instructionsBlock(brand: InstructionSource, agent: PromptAgent): string {
  const { category: fromCategory, brand: fromBrand } = instructionsFor(brand, agent);
  if (!fromCategory.length && !fromBrand.length) return '';
  const parts = [
    '',
    `=== TEAM INSTRUCTIONS: YOU MUST FOLLOW THESE ===
The ${brand.name} team wrote these orders for you. Apply every one that concerns your task, every time. Where one disagrees with the guidance above, the team's order wins (who to include or leave out, what to look for, how to write). Only the rules about using real facts, sources and contacts stay above them. Where the brand's orders and the category's disagree, follow the brand's.`,
  ];
  if (fromCategory.length) parts.push(`For every ${brand.categoryName} brand:\n${fromCategory.join('\n')}`);
  if (fromBrand.length) parts.push(`For ${brand.name}:\n${fromBrand.join('\n')}`);
  parts.push('=== END OF TEAM INSTRUCTIONS ===');
  return parts.join('\n\n');
}

/** A short reminder for the end of the user message, so the model has the orders fresh when it answers. */
export function instructionsReminder(brand: InstructionSource, agent: PromptAgent): string {
  const rules = teamRules(brand, [agent]);
  return rules ? `\n\nRemember the team's instructions and apply them to this answer:\n${rules}` : '';
}
