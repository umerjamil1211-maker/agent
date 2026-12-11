import { zodResponseFormat } from 'openai/helpers/zod';
import { z } from 'zod';
import { llm, localExtras } from '../lib/llm.js';
import { NATIVE_ENGLISH_COUNTRIES, SERVICE_KEYS, SERVICES } from '../lib/services.js';
import type { Analysis, Prospect, RunContext } from '../orchestrator/types.js';

const AnalysisSchema = z.object({
  relevantServices: z.array(z.enum(SERVICE_KEYS)),
  evidence: z.array(z.object({ claim: z.string(), sourceUrl: z.string() })),
  fitScore: z.number(),
  reasoning: z.string(),
});

const SYSTEM_PROMPT = `You are the Research analyst at MacWill Publishers. You decide which MacWill services fit one academic author, using ONLY the facts and source URLs given to you.

MacWill services (use these keys):
${Object.entries(SERVICES)
  .map(([k, v]) => `- ${k}: ${v}`)
  .join('\n')}
  
Guidance:
- Institution in a non-native-English region -> writing_editing, scientific_editing, translation.
- Paper in a field new to the author or interdisciplinary -> journal_selection.
- Freshly published (last ~90 days) -> article_promotion, post_publication_support.
- Book or book chapter author -> book_publishing.
- Choose at most 3 services, the strongest first.

Evidence rules:
- Every evidence item is one factual claim plus the sourceUrl it came from. The sourceUrl MUST be one of the allowedSources URLs, copied exactly.
- Do not invent facts. If something is not in the input, do not claim it.

fitScore (0-100): how likely this author needs MacWill's services now. 80+ = clear need with strong evidence; 60-79 = plausible fit; below 60 = weak fit.
reasoning: 2-4 sentences.`;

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

/** Agent 2: validate evidence and match services. */
export async function analyzeProspect(p: Prospect, ctx: RunContext): Promise<Analysis> {
  const { client, model } = llm();
  const allowed = p.sources.map((s) => s.url);
  if (p.paper.doi) allowed.push(`https://doi.org/${p.paper.doi}`);
  const allowedSet = new Set(allowed);

  const input = {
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
    allowedSources: p.sources.map((s) => ({ url: s.url, type: s.type, title: s.title ?? null })),
  };

  const completion = await client.chat.completions.parse({
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(input, null, 2) },
    ],
    response_format: zodResponseFormat(AnalysisSchema, 'author_analysis'),
    ...localExtras(),
  });

  const parsed = completion.choices[0]?.message.parsed;
  if (!parsed) throw new Error(completion.choices[0]?.message.refusal ?? 'analyst returned no structured output');

  // Enforce the citation rule in code: claims citing anything not fetched are dropped.
  const evidence = parsed.evidence.filter((e) => allowedSet.has(e.sourceUrl.trim()));
  const dropped = parsed.evidence.length - evidence.length;
  let fitScore = Math.max(0, Math.min(100, Math.round(parsed.fitScore)));
  let reasoning = parsed.reasoning;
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
