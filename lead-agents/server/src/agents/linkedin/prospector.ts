import { z } from 'zod';
import type { BrandInfo } from '../../lib/brands.js';
import { instructionsBlock, instructionsReminder } from '../../lib/instructions.js';
import { cleanPersonName, countryLabel, locationFromSnippet, normalizeProfileUrl, parseProfileTitle, type LinkedInMatch } from '../../lib/linkedin.js';
import { parseStructured } from '../../lib/llm.js';
import { anyCountryName } from '../../lib/regions.js';
import { searchLinkedInIndex, type SearchResult } from '../../lib/search.js';
import { normalizeName, normalizeText, truncate } from '../../lib/util.js';
import type { Prospect } from '../../orchestrator/types.js';
import { avoidNote, brandBrief, type WebCandidate } from '../web-hunter.js';

/**
 * LinkedIn agent for service brands (engine "web": IT, visa, trade, marketing ...).
 *
 * 1. Plan: the model reads what the Source strategist learned from the brand's website (what it
 *    sells, who buys it, buying signals) and writes LinkedIn searches for the people who BUY that
 *    service: the decision maker's titles plus the customer's niche, in the brand's markets.
 * 2. Search: each search runs on the search engine's index of public LinkedIn profiles. Only the
 *    result itself (URL, title, snippet) is used; linkedin.com is never fetched or logged into.
 * 3. Judge: the model scores every profile against the brand. Competitors, job seekers, students,
 *    people without buying power and profiles that name no company are dropped; the company it
 *    names must be printed in the search result itself, never guessed.
 * 4. The researchers then find the company's own website and the email / phone it publishes.
 */

export interface LinkedInSearchPlan {
  /** The customer niche as people write it on LinkedIn ("dental clinic", "freight forwarding"). */
  niche: string;
  /** Decision-maker titles that buy the service, best first. */
  roles: string[];
  why: string;
}

export interface BusinessProfile {
  url: string;
  name: string;
  headline?: string;
  location?: string;
  snippet: string;
  title: string;
  query: string;
  country?: string;
}

export interface JudgedProfile extends BusinessProfile {
  fit: number;
  company: string;
  role?: string;
  reason: string;
}

/** Profiles below this fit score are not worth an email. */
export const MIN_FIT = 65;

const PlanSchema = z.object({
  searches: z.array(z.object({ niche: z.string(), roles: z.array(z.string()), why: z.string() })),
});

const PLAN_PROMPT = `You plan LinkedIn searches that find the BUYERS of a client's service: the people who decide to purchase it.

Rules:
- 6 to 10 searches, the most likely buyers first. Each has:
  - niche: the customer's industry or business type, 1 to 4 words, as people write it in a LinkedIn headline (e.g. "real estate brokerage", "dental clinic", "logistics", "e-commerce brand", "private school"). Concrete, never generic ("business", "companies", "SMEs").
  - roles: 2 to 4 job titles of the person who buys this service in that business (e.g. "founder", "owner", "CEO", "managing director", "marketing manager", "head of IT", "operations manager", "procurement manager"). Choose the titles that really sign off on THIS service.
  - why: one sentence: why this niche needs the client now.
- Use the client's ideal customers and buying signals below; spread the searches over different niches.
- NEVER target the client's competitors (people selling the same service), job seekers, students, recruiters or freelancers in the client's own field.
- Do not add a country or city: the team adds the markets itself.`;

/** The model's LinkedIn search plan for one brand. Operator niches, when given, come first. */
export async function planLinkedInSearches(brand: BrandInfo, hints: string[] = [], avoid: string[] = []): Promise<LinkedInSearchPlan[]> {
  const parsed = await parseStructured(PlanSchema, 'linkedin_plan', [
    { role: 'system', content: `${PLAN_PROMPT}${instructionsBlock(brand, 'finder')}` },
    {
      role: 'user',
      content: `${brandBrief(brand)}${hints.length ? `\n\nThe team wants these niches searched first: ${hints.join('; ')}` : ''}${avoidNote(avoid, 'niches')}`,
    },
  ]);
  return cleanPlan(parsed.searches, hints);
}

export function cleanPlan(searches: { niche: string; roles: string[]; why: string }[], hints: string[] = []): LinkedInSearchPlan[] {
  const out: LinkedInSearchPlan[] = [];
  const seen = new Set<string>();
  const generic = /^(business(es)?|compan(y|ies)|smes?|organi[sz]ations?|firms?|industry|clients?)$/i;
  for (const s of searches) {
    const niche = s.niche.replace(/["()]/g, '').replace(/\s+/g, ' ').trim();
    const key = normalizeText(niche);
    if (!niche || niche.length > 60 || generic.test(niche) || seen.has(key)) continue;
    const roles = [...new Set(s.roles.map((r) => r.replace(/["()]/g, '').trim()).filter((r) => r.length >= 2 && r.length <= 40))].slice(0, 4);
    if (!roles.length) continue;
    seen.add(key);
    out.push({ niche, roles, why: truncate(s.why.trim(), 200) });
  }
  // A niche the operator typed that the model left out is still searched, with owner-level titles.
  for (const hint of hints) {
    const key = normalizeText(hint);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.unshift({ niche: hint.trim(), roles: ['founder', 'owner', 'CEO', 'managing director'], why: 'Niche chosen by the team' });
  }
  return out.slice(0, 12);
}

/**
 * One search-engine query for a plan on a result page. Later pages rotate the roles so each round
 * reaches different people rather than the next page of the same ones.
 */
export function linkedinQuery(plan: LinkedInSearchPlan, country: string | undefined, round: number): string {
  const roles = plan.roles.length > 2 && round % 2 === 0 ? [...plan.roles.slice(2), ...plan.roles.slice(0, 2)] : plan.roles;
  const where = country ? ` ${countryLabel(country) ?? anyCountryName(country) ?? country}` : '';
  return `(${roles.map((r) => `"${r}"`).join(' OR ')}) "${plan.niche}"${where}`;
}

/** Search results that are personal profiles with a plausible person's name. */
export function businessProfilesFromResults(results: SearchResult[], query: string, country?: string): BusinessProfile[] {
  const out: BusinessProfile[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    const url = normalizeProfileUrl(r.url);
    if (!url || seen.has(url)) continue;
    const { name, headline } = parseProfileTitle(r.title);
    const tokens = normalizeName(name).split(' ').filter(Boolean);
    if (tokens.length < 2 || tokens.length > 6 || /\d/.test(name)) continue;
    // "Open to work", students and job hunters do not buy services.
    if (/\b(open to work|seeking|looking for (a )?(job|opportunit)|student|intern|graduate|fresher)\b/i.test(`${headline ?? ''} ${r.snippet}`)) continue;
    seen.add(url);
    out.push({ url, name: cleanPersonName(name), headline, location: locationFromSnippet(r.snippet), snippet: r.snippet, title: r.title, query, country });
  }
  return out;
}

/** One page of profiles for a plan in a market country. */
export async function searchBusinessProfiles(plan: LinkedInSearchPlan, country: string | undefined, round: number): Promise<{ query: string; profiles: BusinessProfile[] }> {
  const query = linkedinQuery(plan, country, round);
  const results = await searchLinkedInIndex(query, 10, Math.ceil(round / 2));
  return { query, profiles: businessProfilesFromResults(results, query, country) };
}

const JudgeSchema = z.object({
  profiles: z.array(
    z.object({
      index: z.number(),
      fit: z.number(),
      company: z.string(),
      role: z.string(),
      country: z.string(),
      reason: z.string(),
    }),
  ),
});

const JUDGE_PROMPT = `You qualify LinkedIn search results as sales leads for the client described below. For EACH numbered profile return:
- index: its number.
- fit: 0 to 100, how likely this person is to BUY the client's service for their own business soon.
  80+: decision maker (founder, owner, C-level, director, head of the relevant function) at a business that is clearly one of the client's ideal customers.
  60-79: relevant business, but the role buys it only sometimes, or the fit is likely but not certain.
  below 40: competitor (sells the same service as the client), agency or freelancer in the client's own field, job seeker, student, recruiter, employee without buying power, retired, or the business is not a customer type.
- company: the company they work at, copied EXACTLY as the title or snippet prints it, else "". Never guess a company.
- role: their job title as printed, else "".
- country: ISO-2 code if the location makes it clear, else "".
- reason: one short sentence a salesperson can act on: who they are and why they need the client's service (no flattery, no invented facts).
Judge only from what the result shows.`;

/** Score a batch of profiles (at most ~10) against the brand. Only good fits with a printed company are kept. */
export async function judgeProfiles(profiles: BusinessProfile[], brand: BrandInfo): Promise<JudgedProfile[]> {
  if (!profiles.length) return [];
  const list = profiles
    .map((p, i) => `${i + 1}. ${p.title}\n   ${truncate(p.snippet.replace(/\s+/g, ' '), 320)}${p.location ? `\n   Location: ${p.location}` : ''}`)
    .join('\n');
  const parsed = await parseStructured(JudgeSchema, 'linkedin_judge', [
    { role: 'system', content: `${JUDGE_PROMPT}\n\n${brandBrief(brand)}${instructionsBlock(brand, 'finder')}` },
    { role: 'user', content: list + instructionsReminder(brand, 'finder') },
  ]);
  return keepGoodFits(parsed.profiles, profiles, brand);
}

/** The model's verdicts, checked: a company must be printed in the result and must not be the brand itself. */
export function keepGoodFits(verdicts: z.infer<typeof JudgeSchema>['profiles'], profiles: BusinessProfile[], brand: BrandInfo): JudgedProfile[] {
  const out: JudgedProfile[] = [];
  const brandName = normalizeText(brand.name);
  const used = new Set<number>();
  for (const v of verdicts) {
    const profile = profiles[v.index - 1];
    if (!profile || used.has(v.index)) continue;
    used.add(v.index);
    const fit = Math.max(0, Math.min(100, Math.round(v.fit)));
    const company = v.company.replace(/\s+/g, ' ').trim();
    if (fit < MIN_FIT || company.length < 2 || company.length > 120) continue;
    const printed = normalizeText(`${profile.title} ${profile.snippet}`);
    const companyText = normalizeText(company);
    if (!companyText || !printed.includes(companyText)) continue; // invented by the model
    if (companyText === brandName || /^(self[- ]?employed|freelance|confidential|stealth)/i.test(company)) continue;
    const country = anyCountryName(v.country) ? v.country.trim().toUpperCase() : profile.country;
    out.push({ ...profile, fit, company, role: v.role.trim() || undefined, reason: truncate(v.reason.trim() || 'Decision maker at a likely customer', 280), country });
  }
  return out.sort((a, b) => b.fit - a.fit);
}

/** The judged profile as a business candidate for the researchers. */
export function candidateFromProfile(p: JudgedProfile): WebCandidate {
  return {
    company: p.company,
    person: p.name,
    role: p.role,
    country: p.country,
    signal: p.reason,
    sourceUrl: p.url,
    sourceTitle: `${p.name}${p.headline ? ` · ${p.headline}` : ''} (LinkedIn search result)`,
  };
}

/** Attach the LinkedIn profile to a prospect built from its candidate. */
export function attachProfile(prospect: Prospect, p: JudgedProfile): void {
  const match: LinkedInMatch = {
    url: p.url,
    name: p.name,
    headline: p.headline,
    location: p.location,
    confidence: p.fit >= 80 ? 'high' : 'medium',
    reasons: [`fit ${p.fit}/100: ${p.reason}`, `found by LinkedIn search ${p.query}`],
    query: p.query,
  };
  prospect.linkedin = match;
  prospect.linkedinChecked = true;
  prospect.discoveredVia = 'linkedin';
  const first = prospect.sources[0];
  if (first && first.url === p.url) first.type = 'LINKEDIN';
}
