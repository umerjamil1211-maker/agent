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

/**
 * The block appended to an agent's system prompt, or "" when nobody wrote instructions for it.
 * Written so a small model reads it as guidance on top of its rules, not as a replacement.
 */
export function instructionsBlock(brand: InstructionSource, agent: PromptAgent): string {
  const pick = (set: Instructions) => [set.all, set[agent]].filter((t): t is string => Boolean(t?.trim()));
  const fromCategory = pick(brand.instructions?.category ?? {});
  const fromBrand = pick(brand.instructions?.brand ?? {});
  if (!fromCategory.length && !fromBrand.length) return '';
  const parts = [
    '',
    `Instructions from the ${brand.name} team. Follow them. They never override the rules above about using only real facts, sources and contacts; where the brand's instructions and the category's disagree, follow the brand's.`,
  ];
  if (fromCategory.length) parts.push(`For every ${brand.categoryName} brand:\n${fromCategory.join('\n')}`);
  if (fromBrand.length) parts.push(`For ${brand.name}:\n${fromBrand.join('\n')}`);
  return parts.join('\n\n');
}
