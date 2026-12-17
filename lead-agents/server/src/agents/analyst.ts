import { instructionsBlock, instructionsReminder } from '../lib/instructions.js';
import { checkLeadInstructions, instructionReason } from './instruction-check.js';
import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { parseStructured } from '../lib/llm.js';
import { NATIVE_ENGLISH_COUNTRIES } from '../lib/services.js';
import { checkCompetitor, competitorReason } from './competitor-check.js';
import type { Analysis, Prospect, RunContext } from '../orchestrator/types.js';

function analysisSchema(brand: BrandInfo) {
  const keys = brand.services.map((s) => s.key) as [string, ...string[]];
  return z.object({
    leadSells: z.string(),
    relevantServices: z.array(z.enum(keys)),
    evidence: z.array(z.object({ claim: z.string(), sourceUrl: z.string() })),
    fitScore: z.number(),
    reasoning: z.string(),
  });
}

/** Guidance for academic authors (paper-database brands such as a publishing house). */
const AUTHOR_GUIDANCE = `Guidance for academic authors:
- Institution in a non-native-English region -> editing, proofreading or translation services fit.
- Paper in a field new to the author or interdisciplinary -> journal selection fits.
- Freshly published (last ~90 days) -> promotion and post-publication services fit.
- Book or book chapter author -> book publishing fits.`;

const BUSINESS_GUIDANCE = `Guidance for businesses and people found on the web:
- The "signal" is what the page said about them (an opening, a launch, an expansion, a tender, a listing). Match the services that signal calls for.
- A plain directory listing with no signal is a weaker fit than a clear, recent need.
- First write leadSells: what THIS organisation itself sells, read from "theirOwnWebsite" and the signal.
- The competitor checker has already confirmed this organisation does not sell the client's kind of product: do not judge that again. Score how much it NEEDS the services; a consultant, contractor or authority in another field can need them as much as anyone.
- Hiring developers, engineers or consultants for the client's kind of work is NOT a buying signal: the company does that work itself.`;

export function analystPrompt(brand: BrandInfo, leadType: 'author' | 'business'): string {
  return `You are the analyst at ${brand.name} (${brand.websiteUrl}). You decide which of its services fit one ${leadType === 'author' ? 'academic author' : 'prospective customer'}, using ONLY the facts and source URLs given to you.
${brand.summary ? `\nAbout ${brand.name}: ${brand.summary}\n` : ''}
${brand.name} services (use these keys):
${brand.services.map((s) => `- ${s.key}: ${s.name}`).join('\n')}
${brand.idealCustomers.length ? `\nIts customers: ${brand.idealCustomers.join('; ')}` : ''}${brand.buyingSignals.length ? `\nSigns a customer needs it now: ${brand.buyingSignals.join('; ')}` : ''}

${leadType === 'author' ? AUTHOR_GUIDANCE : BUSINESS_GUIDANCE}
- Choose at most 3 services, the strongest first.

Evidence rules:
- Every evidence item is one factual claim plus the sourceUrl it came from. The sourceUrl MUST be one of the allowedSources URLs, copied exactly.
- Do not invent facts. If something is not in the input, do not claim it.

fitScore (0-100): how likely this lead needs ${brand.name}'s services now. 80+ = clear need with strong evidence; 60-79 = plausible fit; below 60 = weak fit.
reasoning: 2-4 sentences.${instructionsBlock(brand, 'analyst')}`;
}

/** Facts computed in code so the model does not have to infer them. */
function signals(p: Prospect) {
  const published = p.paper.publishedAt ? new Date(p.paper.publishedAt) : undefined;
  const daysSince = published && !Number.isNaN(published.getTime()) ? Math.round((Date.now() - published.getTime()) / 86_400_000) : null;
  return {
    country: p.author.country ?? null,
    nonNativeEnglishRegion: p.author.country ? !NATIVE_ENGLISH_COUNTRIES.has(p.author.country) : null,
    daysSincePublication: daysSince,
    isBookAuthor: p.isBookAuthor,
    paperType: p.paper.type ?? null,
  };
}

function leadInput(p: Prospect) {
  const allowedSources = p.sources.map((s) => ({ url: s.url, type: s.type, title: s.title ?? null }));
  if (p.leadType === 'business') {
    return {
      lead: {
        organisation: p.author.institution ?? p.author.name,
        person: p.author.name !== p.author.institution ? p.author.name : null,
        role: p.jobTitle ?? null,
        website: p.website ?? null,
        country: p.author.country ?? null,
      },
      signal: p.paper.title,
      theirOwnWebsite: p.siteAbout ? p.siteAbout.slice(0, 2500) : null,
      allowedSources,
    };
  }
  return {
    author: { name: p.author.name, institution: p.author.institution ?? null, country: p.author.country ?? null },
    paper: {
      title: p.paper.title,
      journal: p.paper.journal ?? null,
      publishedAt: p.paper.publishedAt ?? null,
      doi: p.paper.doi ?? null,
      topics: p.paper.topics,
      discoveredVia: p.paper.source,
    },
    signals: signals(p),
    allowedSources,
  };
}

/** Agent 2: validate evidence and match the brand's services. */
export async function analyzeProspect(p: Prospect, ctx: RunContext): Promise<Analysis> {
  const brand = ctx.brand;
  const allowed = p.sources.map((s) => s.url);
  if (p.paper.doi) allowed.push(`https://doi.org/${p.paper.doi}`);
  const allowedSet = new Set(allowed);
  const leadType = p.leadType ?? 'author';

  // A business that sells what the brand sells never reaches the writer: the competitor check runs first.
  if (leadType === 'business') {
    const check = await checkCompetitor(
      { organisation: p.author.institution ?? p.author.name, website: p.website, signal: p.paper.title, siteAbout: p.siteAbout, role: p.jobTitle },
      brand,
    );
    if (check.rounds.length > 1 || check.reject) {
      await ctx.emit('analyst', 'competitor_check', `${p.author.institution ?? p.author.name}: ${check.verdict.role} after ${check.rounds.length} round(s)`, {
        level: check.reject ? 'warn' : 'info',
        data: { author: p.author.name, rounds: check.rounds.map((r) => `${r.role} (${r.confidence})`), hints: check.hints, theySell: check.verdict.theySell },
      });
    }
    if (check.reject) {
      const reason = competitorReason(check, brand.name);
      const quoteSource = p.sources.find((s) => s.type === 'WEB_PAGE')?.url ?? p.sources[0]?.url;
      return {
        relevantServices: [],
        evidence: check.verdict.quote && quoteSource ? [{ claim: `They say: "${check.verdict.quote}"`, sourceUrl: quoteSource }] : [],
        fitScore: 0,
        reasoning: `${reason}. ${check.verdict.reason}`,
        competitor: reason,
      };
    }
  }

  // The team's instructions about which leads to take, checked by a judge and a critic: a lead that
  // breaks one is rejected with that instruction as the reason, whatever its fit.
  const rules = await checkLeadInstructions(p, brand);
  if (rules.broken) {
    const reason = instructionReason(rules.broken);
    await ctx.emit('analyst', 'instruction_rejected', `${p.author.institution ?? p.author.name}: ${reason}`, {
      level: 'warn',
      data: { author: p.author.name, rule: rules.broken.rule, fact: rules.broken.fact, rounds: rules.rounds.length },
    });
    return { relevantServices: [], evidence: [], fitScore: 0, reasoning: `${reason}. ${rules.broken.reason}`, instructionBreak: reason };
  }

  const parsed = await parseStructured(analysisSchema(brand), 'lead_analysis', [
    { role: 'system', content: analystPrompt(brand, leadType) },
    { role: 'user', content: JSON.stringify(leadInput(p), null, 2) + instructionsReminder(brand, 'analyst') },
  ]);

  // Enforce the citation rule in code: claims citing anything not fetched are dropped.
  const evidence = parsed.evidence.filter((e) => allowedSet.has(e.sourceUrl.trim()));
  const dropped = parsed.evidence.length - evidence.length;
  let fitScore = Math.max(0, Math.min(100, Math.round(parsed.fitScore)));
  let reasoning = parsed.reasoning;
  if (leadType === 'business' && parsed.leadSells.trim()) reasoning = `They sell: ${parsed.leadSells.trim()}. ${reasoning}`;
  if (!evidence.length) {
    fitScore = Math.min(fitScore, 30);
    reasoning += ' (No claim cited a fetched source, so the fit score was capped at 30.)';
  }
  if (dropped > 0) {
    await ctx.emit('analyst', 'evidence_dropped', `Dropped ${dropped} claim(s) that cited a URL that was never fetched`, {
      level: 'warn',
      data: { author: p.author.name, dropped: parsed.evidence.filter((e) => !allowedSet.has(e.sourceUrl.trim())) },
    });
  }

  return { relevantServices: [...new Set(parsed.relevantServices)].slice(0, 3), evidence, fitScore, reasoning };
}
