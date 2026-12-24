import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { instructionsBlock } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { truncate } from '../lib/util.js';
import { brandBrief } from './web-hunter.js';

/**
 * Competitor check: a business lead that sells what the brand sells must never get the brand's pitch.
 *
 * The check runs as a verification loop:
 * 1. Code reads the lead's own words (its website, the signal that surfaced it) for seller hints:
 *    the brand's own services named on the lead's site, "software house", "we develop", hiring for
 *    the work the brand does.
 * 2. Judge: the model answers one question only: does this organisation SELL the client's kind of
 *    service, or would it BUY it? It must quote the lead's own words.
 * 3. Critic: when the judge says "customer" but code found seller hints (or the judge was unsure),
 *    the model is shown the hints and its own answer and must argue against it. This repeats until
 *    two rounds agree or MAX_ROUNDS is reached.
 * 4. Verdict: majority of rounds; a tie goes to "competitor", so a doubtful lead is never emailed.
 */

export const MAX_ROUNDS = 3;
/** Below this confidence a "customer" verdict is always re-checked by the critic. */
const SURE = 75;

export type CompetitorRole = 'customer' | 'competitor' | 'not_a_buyer';

export interface CompetitorVerdict {
  role: CompetitorRole;
  confidence: number;
  /** What the lead itself sells, in one sentence. */
  theySell: string;
  reason: string;
  /** The lead's own words the verdict rests on. */
  quote: string;
}

export interface CompetitorCheck {
  /** Reject the lead: it competes with the brand, or is no buyer at all (job board, media, association). */
  reject: boolean;
  verdict: CompetitorVerdict;
  rounds: CompetitorVerdict[];
  hints: string[];
}

export interface CompetitorInput {
  organisation: string;
  website?: string | null;
  /** The signal that surfaced the lead (what the page said about it). */
  signal: string;
  /** The lead's own website: title and the start of its home page text. */
  siteAbout?: string | null;
  role?: string | null;
}

/** Words in a service name that say nothing about the field ("Custom ERP Systems" → "erp"). */
const FILLER = new Set([
  'custom', 'systems', 'system', 'solutions', 'solution', 'services', 'service', 'platforms', 'platform', 'management',
  'software', 'tools', 'tool', 'and', 'for', 'the', 'of', 'with', 'online', 'digital', 'smart', 'industry', 'business',
  'professional', 'support', 'our', 'your', 'apps', 'app',
]);

/**
 * Field words of the brand's services: whole service names, the name without filler words ("fleet
 * tracking"), and acronyms ("ERP", "CRM", "LMS"). Single plain words ("infrastructure", "compliance",
 * "fleet") are left out: buyers use them about their own business too.
 */
export function serviceTerms(brand: Pick<BrandInfo, 'services'>): string[] {
  const terms = new Set<string>();
  for (const s of brand.services) {
    const raw = s.name.replace(/[^A-Za-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    terms.add(raw.toLowerCase());
    const words = raw.split(' ').filter((w) => w.length >= 2 && !FILLER.has(w.toLowerCase()));
    for (const w of words) if (/^[A-Z]{2,5}s?$/.test(w)) terms.add(w.replace(/(?<=[A-Z])s$/, '').toLowerCase());
    if (words.length >= 2) terms.add(words.join(' ').toLowerCase());
  }
  return [...terms].filter((t) => t.length >= 2);
}

/** How a business that sells (rather than buys) such services describes itself. */
const SELLER =
  /\b(software house|software (development )?(company|firm|agency)|it (services|solutions|company|firm)|tech(nology)? (company|partner|firm)|(digital|creative|marketing|web|development|design) agency|web (design|development)|app(lication)? development|mobile apps?|saas|solutions? provider|implementation partner|system integrator|outsourc\w*|staff augmentation|we (build|develop|design|deliver|provide|offer|implement|specialize|specialise)|our (products|solutions|clients|portfolio|case studies)|hire (our )?(developers|engineers|team)|get a (free )?(quote|demo)|book a demo|request a demo|free trial|pricing plans?)\b/i;

/** Hiring for the work a software / IT seller does. */
const HIRING_BUILDERS = /\b(hiring|careers?|vacanc\w*|job openings?|we'?re looking for|join our team)\b[\s\S]{0,120}\b(developers?|engineers?|programmers?|sqa|devops|full[- ]?stack|front[- ]?end|back[- ]?end|ui\/?ux|consultants?)\b/i;

/** Pages that publish about a field without buying in it. */
const NOT_A_BUYER = /\b(job (board|portal)|salary (survey|guide|table|report)s?|news (site|portal)|tech news|magazine|rate guides?|developer rates)\b/i;

function hasTerm(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
}

/** Seller hints read from the lead's own words by code: shown to the critic, never a verdict on their own. */
export function sellerHints(input: CompetitorInput, brand: Pick<BrandInfo, 'services'>): string[] {
  const site = `${input.organisation}\n${input.siteAbout ?? ''}`;
  const all = `${site}\n${input.signal}\n${input.role ?? ''}`;
  const hints: string[] = [];
  const named = serviceTerms(brand).filter((t) => hasTerm(site, t));
  // The longest terms first: "fleet tracking" says more than "fleet".
  const shown = named.sort((a, b) => b.length - a.length).slice(0, 4);
  const seller = SELLER.exec(site)?.[0];
  if (shown.length && seller) hints.push(`Their own site names the client's services (${shown.join(', ')}) and describes them as a seller ("${seller}")`);
  else if (shown.length) hints.push(`Their own site names the client's services: ${shown.join(', ')}`);
  else if (seller) hints.push(`Their own site describes them as a seller: "${seller}"`);
  const hiring = HIRING_BUILDERS.exec(all)?.[0];
  if (hiring) hints.push(`They hire people who do the client's kind of work: "${truncate(hiring.replace(/\s+/g, ' '), 100)}"`);
  const publisher = NOT_A_BUYER.exec(all)?.[0];
  if (publisher) hints.push(`They publish about the field rather than buy in it: "${publisher}"`);
  return hints;
}

const VerdictSchema = z.object({
  theySell: z.string(),
  role: z.enum(['customer', 'competitor', 'not_a_buyer']),
  confidence: z.number(),
  quote: z.string(),
  reason: z.string(),
});

export function competitorPrompt(brand: BrandInfo): string {
  return `You are the competitor checker at ${brand.name}. Before ${brand.name} emails a lead, you answer ONE question: would this organisation BUY ${brand.name}'s services, or does it SELL the same kind of thing?

${brandBrief(brand)}

Decide from the lead's OWN words (its website text first, then the signal):
- theySell: in one sentence, what THIS organisation itself sells or does for its customers. Write it before you decide.
- role:
  - "competitor": it sells, builds, resells, implements or consults on the same or overlapping services as ${brand.name}, OR it works in ${brand.name}'s own line of work even with a different speciality (for a software / IT client: any software house, IT company, web or app agency, SaaS vendor, IT staffing or outsourcing firm, telematics or tracking provider; for a publishing client: other publishers, editing or translation services). Such companies build these things themselves: they never buy them.
  - "not_a_buyer": ONLY an organisation whose whole business is publishing or listing: job boards, salary surveys, news and media sites, blogs, directories, rankings, event organisers, or the association of ${brand.name}'s OWN industry. An organisation with members, staff, branches or services of its own to run is NOT this.
  - "customer": an organisation outside ${brand.name}'s line of work that would use the services in its own operations (a hospital, builder, school, retailer, factory, government office ...).
- Consultants, contractors and managers in ANOTHER field (ISO certification, construction or project management, engineering design, law, accounting, training) are customers, even when their site says "management systems", "solutions", "compliance" or "consulting": they do not sell ${brand.name}'s kind of product.
- Individual creators (authors, novelists, writers, researchers, poets, illustrators, podcasters) who write, publish or sell THEIR OWN books or works are CUSTOMERS of a client that offers services to creators (publishing, self-publishing, editing, cover design, ebook conversion, ghostwriting, book marketing), however successful they are. Writing a book and selling it on Amazon is not selling publishing services. Only a business that offers such services TO OTHER authors (a publisher, editing or design service, publishing agency) is a competitor.
- Government bodies, authorities, utilities, universities, and every chamber of commerce and association of OTHER industries are customers, never "not_a_buyer": they run members, staff and services and buy such systems, often through tenders. A regulator or authority that digitises a sector is a buyer, not a competitor.
- Hiring for the work ${brand.name} sells (developers, engineers, consultants in its field) means the organisation does that work itself: competitor, never customer.
- quote: the exact words from the lead's site or signal your answer rests on ("" if there are none).
- confidence: 0-100. Say "competitor" only when their own words show they SELL ${brand.name}'s kind of product or service; when they do, never let a buying signal talk you out of it, since emailing a competitor our pitch is far worse than missing one lead.
- reason: one sentence.${instructionsBlock(brand, 'analyst')}`;
}

function leadMessage(input: CompetitorInput): string {
  return JSON.stringify(
    {
      organisation: input.organisation,
      website: input.website ?? null,
      personRole: input.role ?? null,
      signal: input.signal,
      theirOwnWebsite: input.siteAbout ? truncate(input.siteAbout, 2500) : '(not read)',
    },
    null,
    2,
  );
}

function clean(v: z.infer<typeof VerdictSchema>): CompetitorVerdict {
  return {
    role: v.role,
    confidence: Math.max(0, Math.min(100, Math.round(v.confidence))),
    theySell: v.theySell.trim(),
    reason: v.reason.trim(),
    quote: v.quote.trim(),
  };
}

/** The critic's turn: the hints and the previous answer, and the order to argue against it. */
export function criticMessage(previous: CompetitorVerdict, hints: string[]): string {
  return `Check your answer again before ${previous.role === 'customer' ? 'we send this organisation our pitch' : 'we drop this lead'}.
${hints.length ? `Our code found these hints in the lead's own words:\n${hints.map((h) => `- ${h}`).join('\n')}\n` : ''}
Argue against your previous answer ("${previous.role}", confidence ${previous.confidence}): quote the exact words from their site that show what THEY sell. If they sell, build or resell any of the client's services, or work in the client's own line of work, they are a competitor. If they only write about the field, they are not a buyer. Then give your final answer in the same JSON format.`;
}

/** The final verdict: majority of rounds; a tie goes to the reject side (competitor, else not a buyer). */
export function settleVerdict(rounds: CompetitorVerdict[]): CompetitorVerdict {
  const count = (role: CompetitorRole) => rounds.filter((r) => r.role === role).length;
  const rejects = count('competitor') + count('not_a_buyer');
  const customers = count('customer');
  const last = (role: CompetitorRole) => [...rounds].reverse().find((r) => r.role === role)!;
  if (customers > rejects) return last('customer');
  return count('competitor') >= count('not_a_buyer') ? last('competitor') : last('not_a_buyer');
}

/** Does another round need to run? Only while the judge says "customer" and doubt remains. */
export function needsAnotherRound(rounds: CompetitorVerdict[], hints: string[]): boolean {
  if (rounds.length >= MAX_ROUNDS) return false;
  const last = rounds[rounds.length - 1]!;
  if (rounds.length >= 2 && rounds[rounds.length - 2]!.role === last.role) return false;
  if (rounds.length === 1) return last.role === 'customer' && (hints.length > 0 || last.confidence < SURE);
  // Two rounds disagree: a third settles it.
  return true;
}

/** Run the verification loop for one lead. */
export async function checkCompetitor(input: CompetitorInput, brand: BrandInfo): Promise<CompetitorCheck> {
  const hints = sellerHints(input, brand);
  const messages: Parameters<typeof parseStructured>[2] = [
    { role: 'system', content: competitorPrompt(brand) },
    { role: 'user', content: leadMessage(input) },
  ];
  const rounds: CompetitorVerdict[] = [];
  do {
    const verdict = clean(await parseStructured(VerdictSchema, 'competitor_check', messages));
    rounds.push(verdict);
    messages.push({ role: 'assistant', content: JSON.stringify(verdict) }, { role: 'user', content: criticMessage(verdict, hints) });
  } while (needsAnotherRound(rounds, hints));
  const verdict = settleVerdict(rounds);
  return { reject: verdict.role !== 'customer', verdict, rounds, hints };
}

/** The lead's status reason when the check rejects it. */
export function competitorReason(check: CompetitorCheck, brandName: string): string {
  const v = check.verdict;
  const what = v.theySell ? `: ${truncate(v.theySell, 140)}` : '';
  return v.role === 'competitor' ? `Competitor of ${brandName}${what}` : `Not a buyer (publishes about the field)${what}`;
}
