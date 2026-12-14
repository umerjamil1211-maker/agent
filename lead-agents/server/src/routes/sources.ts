import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { errorMessage } from '../lib/util.js';
import { SOURCE_KEYS, SOURCES } from '../agents/researcher/discovery.js';
import { getStrategy, normalizeWebsite, startStrategy, strategistBusy } from '../agents/strategist.js';

const analyzeBody = z.object({ website: z.string().trim().min(3).max(300) });
const applyBody = z.object({
  sources: z.array(z.enum(SOURCE_KEYS)).min(1, 'choose at least one source').max(SOURCE_KEYS.length),
  topics: z.array(z.string().trim().min(2).max(80)).min(1, 'add at least one topic').max(10),
});

/** The source catalogue as the dashboard shows it. */
export const SOURCE_CATALOG = SOURCES.map(({ key, label, description, bestFor, contacts }) => ({ key, label, description, bestFor, contacts }));

async function view() {
  const s = await getStrategy();
  return {
    catalog: SOURCE_CATALOG,
    busy: strategistBusy(),
    strategy: {
      websiteUrl: s.websiteUrl,
      status: s.status,
      profile: s.profile,
      topics: s.topics,
      countries: s.countries,
      sources: s.sources,
      ideas: s.ideas,
      pagesRead: s.pagesRead,
      applied: s.applied,
      appliedSources: s.appliedSources,
      appliedTopics: s.appliedTopics,
      error: s.error,
      startedAt: s.startedAt?.toISOString() ?? null,
      analyzedAt: s.analyzedAt?.toISOString() ?? null,
    },
  };
}

export async function sourceRoutes(app: FastifyInstance) {
  app.get('/api/sources', async () => view());

  /** The Source strategist reads the website and plans sources (in the background; poll GET). */
  app.post('/api/sources/analyze', async (request, reply) => {
    const parsed = analyzeBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Enter the client website address' });
    try {
      normalizeWebsite(parsed.data.website);
    } catch (error) {
      return reply.code(400).send({ error: errorMessage(error) });
    }
    try {
      await startStrategy(parsed.data.website);
    } catch (error) {
      return reply.code(409).send({ error: errorMessage(error) });
    }
    return view();
  });

  /** Use these sources and topics for the next runs. */
  app.put('/api/sources/apply', async (request, reply) => {
    const parsed = applyBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues.map((i) => i.message).join('; ') });
    await getStrategy();
    const topics = [...new Set(parsed.data.topics)];
    const sources = SOURCE_KEYS.filter((k) => parsed.data.sources.includes(k));
    await prisma.sourceStrategy.update({ where: { id: 'default' }, data: { applied: true, appliedSources: sources, appliedTopics: topics } });
    await bus.event({
      agent: 'system',
      type: 'strategy_applied',
      message: `Lead sources set for the next runs: ${sources.map((k) => SOURCES.find((s) => s.key === k)?.label ?? k).join(', ')} · ${topics.length} topics`,
      level: 'success',
      data: { strategist: true, sources, topics },
    });
    return view();
  });

  /** Back to the defaults: every source, the default topics. */
  app.delete('/api/sources/apply', async () => {
    await getStrategy();
    await prisma.sourceStrategy.update({ where: { id: 'default' }, data: { applied: false } });
    await bus.event({ agent: 'system', type: 'strategy_cleared', message: 'Lead sources reset: runs search every source with the default topics', data: { strategist: true } });
    return view();
  });
}
