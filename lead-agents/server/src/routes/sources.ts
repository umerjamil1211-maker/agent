import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { bus } from '../events/bus.js';
import { BrandNotFound, forgetBrand, getBrand, resolveBrandId } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { anyCountryName } from '../lib/regions.js';
import { errorMessage } from '../lib/util.js';
import { SOURCE_KEYS, SOURCES } from '../agents/researcher/discovery.js';
import { cleanQueries, freshYears, getStrategy, normalizeWebsite, startStrategy, strategistBusy } from '../agents/strategist.js';

const brandId = z.string().min(1).max(60).optional();
const analyzeBody = z.object({ brandId, website: z.string().trim().min(3).max(300).optional(), engine: z.enum(['papers', 'web']).optional() });
const applyBody = z.object({
  brandId,
  sources: z.array(z.enum(SOURCE_KEYS)).max(SOURCE_KEYS.length).default([]),
  topics: z.array(z.string().trim().min(2).max(80)).max(10).default([]),
  queries: z.array(z.string().trim().min(3).max(160)).max(20).default([]),
  countries: z.array(z.string().trim().length(2)).max(12).optional(),
});

/** The source catalogue as the dashboard shows it. */
export const SOURCE_CATALOG = SOURCES.map(({ key, label, description, bestFor, contacts }) => ({ key, label, description, bestFor, contacts }));

async function view(id: string) {
  const s = await getStrategy(id);
  const brand = await getBrand(id);
  const found = await prisma.lead.groupBy({ by: ['sourceQuery', 'status'], where: { brandId: id, sourceQuery: { not: null } }, _count: { _all: true } });
  return {
    catalog: SOURCE_CATALOG,
    busy: strategistBusy(id),
    brand: { id: brand.id, name: brand.name, websiteUrl: brand.websiteUrl, engine: brand.engine, services: brand.services },
    strategy: {
      websiteUrl: s.websiteUrl || brand.websiteUrl,
      status: s.status,
      engine: s.engine ?? brand.engine,
      profile: s.profile,
      topics: s.topics,
      // The team's own country list wins over the markets the AI read off the website.
      countries: (brand.countries.length ? brand.countries : s.countries).map((code) => ({ code, name: anyCountryName(code) ?? code })),
      countriesLocked: brand.countries.length > 0,
      sources: s.sources,
      queries: (s.queries as { query: string }[] | null)?.map((q) => ({ ...q, query: freshYears(q.query) })) ?? [],
      ideas: s.ideas,
      pagesRead: s.pagesRead,
      applied: s.applied,
      appliedSources: s.appliedSources,
      appliedTopics: s.appliedTopics,
      appliedQueries: [...new Set(s.appliedQueries.map((q) => freshYears(q)))],
      error: s.error,
      startedAt: s.startedAt?.toISOString() ?? null,
      analyzedAt: s.analyzedAt?.toISOString() ?? null,
    },
    searchScores: scoreSearches(found),
  };
}

/** What each web search has brought in so far: leads, qualified (or already emailed), emailed. */
export function scoreSearches(rows: { sourceQuery: string | null; status: string; _count: { _all: number } }[]) {
  const scores: Record<string, { leads: number; qualified: number; contacted: number }> = {};
  for (const row of rows) {
    if (!row.sourceQuery) continue;
    const key = freshYears(row.sourceQuery).toLowerCase();
    const score = (scores[key] ??= { leads: 0, qualified: 0, contacted: 0 });
    score.leads += row._count._all;
    if (row.status === 'QUALIFIED' || row.status === 'CONTACTED') score.qualified += row._count._all;
    if (row.status === 'CONTACTED') score.contacted += row._count._all;
  }
  return scores;
}

function fail(reply: FastifyReply, error: unknown, status = 400) {
  if (error instanceof BrandNotFound) return reply.code(404).send({ error: error.message });
  return reply.code(status).send({ error: errorMessage(error) });
}

export async function sourceRoutes(app: FastifyInstance) {
  app.get('/api/sources', async (request, reply) => {
    try {
      return await view(await resolveBrandId(z.object({ brandId }).parse(request.query).brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The Source strategist reads the brand's website and plans its sources (in the background; poll GET). */
  app.post('/api/sources/analyze', async (request, reply) => {
    const parsed = analyzeBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Enter the client website address' });
    let id: string;
    try {
      id = await resolveBrandId(parsed.data.brandId);
      if (parsed.data.website) normalizeWebsite(parsed.data.website);
    } catch (error) {
      return fail(reply, error);
    }
    try {
      if (parsed.data.engine) {
        await prisma.brand.update({ where: { id }, data: { engine: parsed.data.engine } });
        forgetBrand(id);
      }
      await startStrategy(id, parsed.data.website, { engine: parsed.data.engine });
    } catch (error) {
      return fail(reply, error, 409);
    }
    return view(id);
  });

  /** Use these sources, topics and searches for the brand's next runs. */
  app.put('/api/sources/apply', async (request, reply) => {
    const parsed = applyBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues.map((i) => i.message).join('; ') });
    let id: string;
    try {
      id = await resolveBrandId(parsed.data.brandId);
    } catch (error) {
      return fail(reply, error);
    }
    const brand = await getBrand(id);
    const topics = [...new Set(parsed.data.topics)];
    const sources = SOURCE_KEYS.filter((k) => parsed.data.sources.includes(k));
    const queries = cleanQueries(parsed.data.queries.map((query) => ({ query, why: '' }))).map((q) => q.query);
    if (brand.engine === 'papers' && (!sources.length || !topics.length)) return reply.code(400).send({ error: 'Choose at least one database and one topic' });
    if (brand.engine === 'web' && !queries.length) return reply.code(400).send({ error: 'Keep at least one web search' });
    await getStrategy(id);
    const countries = parsed.data.countries?.map((c) => c.toUpperCase()).filter((c) => anyCountryName(c));
    await prisma.sourceStrategy.update({
      where: { id },
      data: { applied: true, appliedSources: sources, appliedTopics: topics, appliedQueries: queries, ...(countries ? { countries } : {}) },
    });
    await bus.event({
      brandId: id,
      agent: 'system',
      type: 'strategy_applied',
      message:
        brand.engine === 'web'
          ? `${brand.name}: ${queries.length} web searches set for the next runs`
          : `${brand.name}: lead sources set for the next runs: ${sources.map((k) => SOURCES.find((s) => s.key === k)?.label ?? k).join(', ')} · ${topics.length} topics`,
      level: 'success',
      data: { strategist: true, sources, topics, queries },
    });
    return view(id);
  });

  /** Back to the defaults (papers brands: every source and the default topics). */
  app.delete('/api/sources/apply', async (request, reply) => {
    let id: string;
    try {
      id = await resolveBrandId(z.object({ brandId }).parse(request.query).brandId);
    } catch (error) {
      return fail(reply, error);
    }
    await getStrategy(id);
    await prisma.sourceStrategy.update({ where: { id }, data: { applied: false } });
    await bus.event({ brandId: id, agent: 'system', type: 'strategy_cleared', message: 'Lead plan cleared for the next runs', data: { strategist: true } });
    return view(id);
  });
}
