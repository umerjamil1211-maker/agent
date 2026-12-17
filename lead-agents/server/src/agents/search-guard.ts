import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { teamRules } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { anyCountryName } from '../lib/regions.js';
import { cleanQueries } from './strategist.js';

/**
 * The search guard: before a web run searches, every planned search is held against the team's
 * instructions. A plan written before the instructions (or one the model wrote loosely) would
 * otherwise search for the wrong customers all run long: "only schools" and the plan searches
 * hospitals and builders. Searches that do not follow the instructions are dropped and replaced by
 * searches that do.
 */

const MAX_SEARCHES = 14;
const MIN_SEARCHES = 6;

const GuardSchema = z.object({
  verdicts: z.array(z.object({ index: z.number(), follows: z.boolean() })),
  replacements: z.array(z.object({ query: z.string(), why: z.string() })),
});

const GUARD_PROMPT = `You check the Google searches a lead hunter is about to run against the team's instructions, then write the searches that are missing.

1. verdicts: for EACH numbered search, follows = true only when it looks for exactly the kind of customer the instructions ask for. Example: the instructions say "only schools": "private school Lahore new campus 2026" follows; "hospital chain Pakistan" does not; "private university Pakistan" does not (a university is not a school) unless the instructions also name universities or colleges. When the instructions say nothing about which customers to search for, every search follows.
2. replacements: new searches that DO follow the instructions, enough that there are at least ${MIN_SEARCHES} good searches in all. Each finds customers with a buying signal or a public list of them: the customer type + the place + a signal (new campus, admissions open, new branch, expansion, tender, member list, directory), 3 to 10 words, in English, as a person types into Google, with the country or city when the client has markets.
   NEVER searches that find the client's competitors (companies selling the same service, e.g. "school ERP software company"), job posts, or how-to articles. Never linkedin.com, facebook.com or instagram.com.
   why: one sentence, which customers it finds.`;

export function guardRules(brand: BrandInfo): string {
  return teamRules(brand, ['strategist', 'finder']);
}

export interface GuardResult {
  queries: string[];
  dropped: string[];
  added: string[];
}

/** The model's verdicts applied: searches it kept, then its replacements (cleaned, no repeats). */
export function applyGuard(queries: string[], verdicts: { index: number; follows: boolean }[], replacements: { query: string; why: string }[], ownHost?: string): GuardResult {
  const failing = new Set(verdicts.filter((v) => !v.follows).map((v) => v.index - 1));
  const kept = queries.filter((_, i) => !failing.has(i));
  const dropped = queries.filter((_, i) => failing.has(i));
  const keptKeys = new Set(kept.map((q) => q.toLowerCase()));
  const added = cleanQueries(replacements, ownHost)
    .map((q) => q.query)
    .filter((q) => !keptKeys.has(q.toLowerCase()))
    .slice(0, Math.max(0, MAX_SEARCHES - kept.length));
  // Nothing better to search with: run the plan as it is rather than nothing.
  if (!kept.length && !added.length) return { queries, dropped: [], added: [] };
  return { queries: [...kept, ...added], dropped, added };
}

const cache = new Map<string, GuardResult>();

/** The planned searches, held to the team's instructions. Unchanged when the team wrote none. */
export async function alignSearches(brand: BrandInfo, queries: string[], countries: readonly string[] = []): Promise<GuardResult> {
  const rules = guardRules(brand);
  if (!rules || !queries.length) return { queries, dropped: [], added: [] };
  const key = createHash('sha1').update(JSON.stringify([brand.id, rules, queries, countries])).digest('hex');
  const hit = cache.get(key);
  if (hit) return hit;

  const places = countries.map((c) => anyCountryName(c) ?? c).join(', ');
  const parsed = await parseStructured(GuardSchema, 'search_guard', [
    {
      role: 'system',
      content: `${GUARD_PROMPT}\n\nClient: ${brand.name} (${brand.websiteUrl}) sells: ${brand.services.map((s) => s.name).join(', ')}${places ? `\nIts markets: ${places}` : ''}\n\nThe team's instructions (they decide which customers to search for):\n${rules}`,
    },
    { role: 'user', content: queries.map((q, i) => `${i + 1}. ${q}`).join('\n') },
  ]);
  let host: string | undefined;
  try {
    host = new URL(brand.websiteUrl).hostname;
  } catch {
    host = undefined;
  }
  const result = applyGuard(queries, parsed.verdicts, parsed.replacements, host);
  cache.set(key, result);
  return result;
}
