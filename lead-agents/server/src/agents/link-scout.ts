import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { instructionsBlock, instructionsReminder } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { NETWORK_LABEL } from '../lib/socials.js';
import type { SourceLink } from '../lib/source-links.js';
import { truncate } from '../lib/util.js';
import { avoidNote, brandBrief } from './web-hunter.js';

/**
 * Plans the searches inside one link the team gave: what to look for on that site, following the
 * team's instructions. The scout then runs them as `site:` searches on that site only.
 */

export const MAX_LINK_SEARCHES = 4;

const PlanSchema = z.object({ searches: z.array(z.string()) });

const PLAN_PROMPT = `The team gave you ONE site to find customers on for the client below. Write the searches to run INSIDE that site (the search engine adds "site:" itself), following the team's instructions.

Rules:
- ${MAX_LINK_SEARCHES} searches at most, the best first. Each is 1 to 5 plain words.
- On a social network, group or forum: words a BUYER posts when asking for the client's service ("need a website", "looking for ERP", "recommend accountant"). Never words only sellers use.
- On a directory, member list, events or news site: the kinds of businesses or signals that make a customer ("restaurants", "new members", "opening soon", "exhibitors 2026").
- Never the client's own line of work as the business type: those are competitors, not customers.
- No "site:", no quotes, no hashtags; no country unless the team's instructions ask for one.`;

function linkLine(link: SourceLink, pageTitle?: string): string {
  if (link.kind === 'social') return `Site: ${link.label} (${NETWORK_LABEL[link.network]}) · ${link.url}`;
  return `Site: ${link.label} · ${link.url}${pageTitle ? ` · its page is titled “${truncate(pageTitle, 120)}”` : ''}`;
}

export function linkPlanPrompt(brand: BrandInfo): string {
  return `${PLAN_PROMPT}\n\n${brandBrief(brand)}${instructionsBlock(brand, 'finder')}`;
}

/** Cleaned searches: short, distinct, without search operators. */
export function cleanLinkSearches(raw: string[]): string[] {
  const out: string[] = [];
  for (const item of raw) {
    const text = item
      .replace(/\bsite:\S+/gi, '')
      .replace(/["“”#]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length < 2 || text.split(' ').length > 6) continue;
    if (!out.some((o) => o.toLowerCase() === text.toLowerCase())) out.push(text);
    if (out.length >= MAX_LINK_SEARCHES) break;
  }
  return out;
}

/** The searches to run on one link. Falls back to the brand's service names when the model gives none. */
export async function planLinkSearches(brand: BrandInfo, link: SourceLink, pageTitle?: string, avoid: readonly string[] = []): Promise<string[]> {
  const parsed = await parseStructured(PlanSchema, 'link_searches', [
    { role: 'system', content: linkPlanPrompt(brand) },
    { role: 'user', content: linkLine(link, pageTitle) + avoidNote(avoid, 'searches') + instructionsReminder(brand, 'finder') },
  ]);
  const done = new Set(avoid.map((a) => a.toLowerCase()));
  const searches = cleanLinkSearches(parsed.searches).filter((s) => !done.has(s.toLowerCase()));
  if (searches.length || avoid.length) return searches;
  return cleanLinkSearches(brand.services.map((s) => s.name));
}
