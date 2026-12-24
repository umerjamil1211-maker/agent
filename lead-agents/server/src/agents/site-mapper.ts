import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { instructionsBlock, instructionsReminder } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { truncate } from '../lib/util.js';
import { brandBrief } from './web-hunter.js';

/**
 * The site mapper: for any link the team gives, the model looks at the site's sections (from its
 * sitemap and its own links) and says which of them name the brand's possible customers. While the
 * scout reads, every section keeps its yield (pages read, customers found), so a section that gives
 * nothing sinks and one that gives leads rises. No site needs its own rules.
 */

/** The section a page belongs to: "/authors/*", "/directory/restaurants/*", "/" for the home page. */
export function sectionOf(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return '/';
  }
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return '/';
  const literal: string[] = [];
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    // Ids, dates and page numbers are never part of the section; a slug at the end is the page itself.
    if (last || /\d/.test(part) || literal.length >= 2) break;
    literal.push(part);
  }
  if (!literal.length) return parts.length === 1 ? `/${parts[0]}` : '/*';
  return `/${literal.join('/')}/*`;
}

export interface SiteSection {
  section: string;
  pages: number;
  samples: string[];
}

/** The site's sections with their page counts and a few sample addresses, biggest first. */
export function summarizeSections(urls: Iterable<string>, max = 60): SiteSection[] {
  const by = new Map<string, SiteSection>();
  for (const url of urls) {
    const section = sectionOf(url);
    const s = by.get(section) ?? { section, pages: 0, samples: [] };
    s.pages += 1;
    if (s.samples.length < 3) s.samples.push(url);
    by.set(section, s);
  }
  return [...by.values()].sort((a, b) => b.pages - a.pages).slice(0, max);
}

const MapSchema = z.object({
  sections: z.array(
    z.object({
      section: z.string(),
      priority: z.number(),
      why: z.string(),
    }),
  ),
  summary: z.string(),
});

export interface SitePlan {
  /** Section -> 0 (no customers there) .. 10 (the best place for customers). */
  priority: Map<string, number>;
  /** One line on where the customers are on this site, shown to the team. */
  summary: string;
}

const MAP_PROMPT = `The team gave you ONE website to find CUSTOMERS on for the client below. You see the site's sections (groups of pages with their page counts and sample addresses).

Score every section 0 to 10: how likely its pages NAME people or organisations that could BUY the client's services.
- 8-10: pages that are or list the kind of customer the client wants (author pages for a publishing-services client, member or company listings for a B2B client, exhibitor or speaker lists, directory entries).
- 4-7: pages that often mention such customers (news, articles, events, books or products by them).
- 1-3: pages that rarely name a customer.
- 0: the site's own corporate pages (about, careers, legal, help, shop checkout, promotions), and anything only the client's competitors would be on.
Follow the team's instructions over these rules when they say where to look.
summary: one short sentence on where the customers are on this site.`;

export function sitePlanPrompt(brand: BrandInfo): string {
  return `${MAP_PROMPT}\n\n${brandBrief(brand)}${instructionsBlock(brand, 'finder')}`;
}

/** Yield so far, for a second plan: what the sections gave once the scout had read them. */
export function yieldNote(yields: SectionYield): string {
  const rows = yields.rows().filter((r) => r.read > 0);
  if (!rows.length) return '';
  return `\n\nWhat the sections gave so far (pages read → customers found): ${rows
    .slice(0, 30)
    .map((r) => `${r.section}: ${r.read} → ${r.leads}`)
    .join('; ')}. Lower the sections that gave nothing; raise the unread sections that look like the ones that worked.`;
}

/** The model's map of where the customers are on a site. */
export async function planSite(
  brand: BrandInfo,
  site: { url: string; title?: string },
  sections: SiteSection[],
  yields?: SectionYield,
): Promise<SitePlan> {
  const list = sections.map((s) => `- ${s.section} (${s.pages} pages) e.g. ${s.samples.map((u) => truncate(u, 110)).join(' , ')}`).join('\n');
  const parsed = await parseStructured(MapSchema, 'site_map', [
    { role: 'system', content: sitePlanPrompt(brand) },
    {
      role: 'user',
      content: `Site: ${site.url}${site.title ? ` · “${truncate(site.title, 120)}”` : ''}\n\nSections:\n${list}${yields ? yieldNote(yields) : ''}${instructionsReminder(brand, 'finder')}`,
    },
  ]);
  const known = new Set(sections.map((s) => s.section));
  const priority = new Map<string, number>();
  for (const s of parsed.sections) {
    if (!known.has(s.section)) continue;
    priority.set(s.section, Math.max(0, Math.min(10, Math.round(s.priority))));
  }
  return { priority, summary: truncate(parsed.summary, 300) };
}

/** Pages read and customers found per section of one site. */
export class SectionYield {
  private readonly by = new Map<string, { read: number; leads: number }>();

  record(url: string, leads: number): void {
    const section = sectionOf(url);
    const row = this.by.get(section) ?? { read: 0, leads: 0 };
    row.read += 1;
    row.leads += leads;
    this.by.set(section, row);
  }

  /** Score change from what the section gave: one that gave nothing in 5 pages sinks, one that gives rises. */
  adjust(url: string): number {
    const row = this.by.get(sectionOf(url));
    if (!row || row.read < 2) return 0;
    if (row.leads === 0) return row.read >= 5 ? -12 : -3;
    return Math.min(8, (row.leads / row.read) * 6);
  }

  rows(): { section: string; read: number; leads: number }[] {
    return [...this.by.entries()].map(([section, r]) => ({ section, ...r })).sort((a, b) => b.leads - a.leads || b.read - a.read);
  }
}
