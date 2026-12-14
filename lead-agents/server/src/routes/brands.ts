import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { bus } from '../events/bus.js';
import { BrandNotFound, forgetBrand, parseServices, slugify } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { errorMessage } from '../lib/util.js';
import { normalizeWebsite, startStrategy, strategistBusy } from '../agents/strategist.js';
import { runManager } from '../orchestrator/run-manager.js';

const COLORS = ['emerald', 'sky', 'violet', 'amber', 'rose', 'teal', 'indigo', 'orange'] as const;
const ICONS = ['book-open', 'code', 'plane', 'ship', 'briefcase', 'graduation-cap', 'building', 'heart-pulse', 'shopping-bag', 'megaphone', 'folder'] as const;

const categoryBody = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional(),
  icon: z.enum(ICONS).optional(),
  color: z.enum(COLORS).optional(),
});

const brandCreate = z.object({
  categoryId: z.string().min(1).max(60),
  name: z.string().trim().min(2).max(80),
  websiteUrl: z.string().trim().min(3).max(300),
  color: z.enum(COLORS).optional(),
  /** Read the website with the Source strategist right away (default on). */
  analyze: z.boolean().default(true),
});

const brandUpdate = z.object({
  categoryId: z.string().min(1).max(60).optional(),
  name: z.string().trim().min(2).max(80).optional(),
  websiteUrl: z.string().trim().min(3).max(300).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  color: z.enum(COLORS).optional(),
  engine: z.enum(['papers', 'web']).optional(),
  services: z.array(z.string().trim().min(2).max(80)).max(12).optional(),
  senderName: z.string().trim().max(80).nullable().optional(),
  address: z.string().trim().max(200).nullable().optional(),
});

function fail(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (error instanceof BrandNotFound) return reply.code(404).send({ error: error.message });
  return reply.code(400).send({ error: errorMessage(error) });
}

async function uniqueSlug(base: string, taken: (slug: string) => Promise<boolean>): Promise<string> {
  const root = slugify(base);
  for (let i = 1; i < 100; i++) {
    const slug = i === 1 ? root : `${root}-${i}`;
    if (!(await taken(slug))) return slug;
  }
  return `${root}-${Date.now()}`;
}

/** Every category with its brands and each brand's live numbers, for the switcher and the workspace page. */
export async function workspaces() {
  const [categories, leadCounts, qualified, drafts, strategies] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], include: { brands: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] } } }),
    prisma.lead.groupBy({ by: ['brandId'], _count: { _all: true } }),
    prisma.lead.groupBy({ by: ['brandId'], where: { status: { in: ['QUALIFIED', 'CONTACTED'] } }, _count: { _all: true } }),
    prisma.draft.findMany({ where: { status: 'PENDING_REVIEW' }, select: { lead: { select: { brandId: true } } } }),
    prisma.sourceStrategy.findMany({ select: { id: true, status: true, applied: true, analyzedAt: true } }),
  ]);
  const count = (rows: { brandId: string | null; _count: { _all: number } }[], id: string) => rows.find((r) => r.brandId === id)?._count._all ?? 0;
  const pending = new Map<string, number>();
  for (const d of drafts) if (d.lead.brandId) pending.set(d.lead.brandId, (pending.get(d.lead.brandId) ?? 0) + 1);
  return {
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      description: c.description,
      icon: c.icon,
      color: c.color,
      brands: c.brands.map((b) => {
        const run = runManager.current(b.id);
        const strategy = strategies.find((s) => s.id === b.id);
        return {
          id: b.id,
          categoryId: b.categoryId,
          name: b.name,
          slug: b.slug,
          websiteUrl: b.websiteUrl,
          description: b.description,
          color: b.color,
          engine: b.engine,
          services: parseServices(b.services),
          senderName: b.senderName,
          address: b.address,
          leads: count(leadCounts, b.id),
          qualified: count(qualified, b.id),
          pendingReview: pending.get(b.id) ?? 0,
          plan: strategistBusy(b.id) ? 'analysing' : strategy?.applied ? 'applied' : strategy?.status === 'ready' ? 'ready' : strategy?.status === 'failed' ? 'failed' : 'none',
          run: run
            ? { id: run.id, status: run.status, paused: run.paused, stopping: run.stopping, qualified: run.stats.qualified, target: run.stats.target, startedAt: run.startedAt }
            : null,
        };
      }),
    })),
  };
}

function changed() {
  bus.publish({ kind: 'brands', payload: { at: new Date().toISOString() }, brandId: null });
}

export async function brandRoutes(app: FastifyInstance) {
  app.get('/api/workspaces', async () => workspaces());

  // ---------------------------------------------------------------- categories
  app.post('/api/categories', async (request, reply) => {
    try {
      const body = categoryBody.parse(request.body ?? {});
      const slug = await uniqueSlug(body.name, async (s) => (await prisma.category.count({ where: { slug: s } })) > 0);
      const position = await prisma.category.count();
      const category = await prisma.category.create({ data: { ...body, slug, position } });
      changed();
      return category;
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/categories/:id', async (request, reply) => {
    try {
      const body = categoryBody.partial().parse(request.body ?? {});
      const category = await prisma.category.update({ where: { id: request.params.id }, data: body });
      changed();
      return category;
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/categories/:id', async (request, reply) => {
    const brands = await prisma.brand.count({ where: { categoryId: request.params.id } });
    if (brands) return reply.code(409).send({ error: 'Move or delete this category’s brands first' });
    await prisma.category.delete({ where: { id: request.params.id } }).catch(() => undefined);
    changed();
    return { ok: true };
  });

  // ---------------------------------------------------------------- brands
  app.post('/api/brands', async (request, reply) => {
    try {
      const body = brandCreate.parse(request.body ?? {});
      const websiteUrl = normalizeWebsite(body.websiteUrl);
      const category = await prisma.category.findUnique({ where: { id: body.categoryId } });
      if (!category) return reply.code(404).send({ error: 'Category not found' });
      const slug = await uniqueSlug(body.name, async (s) => (await prisma.brand.count({ where: { slug: s } })) > 0);
      const position = await prisma.brand.count({ where: { categoryId: category.id } });
      const brand = await prisma.brand.create({
        data: { categoryId: category.id, name: body.name, slug, websiteUrl, color: body.color ?? category.color, position, senderName: `The ${body.name} team` },
      });
      await bus.event({ brandId: brand.id, agent: 'system', type: 'brand_created', level: 'success', message: `${brand.name} added to ${category.name}` });
      if (body.analyze) await startStrategy(brand.id, websiteUrl);
      changed();
      return brand;
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/brands/:id', async (request, reply) => {
    try {
      const body = brandUpdate.parse(request.body ?? {});
      const existing = await prisma.brand.findUnique({ where: { id: request.params.id } });
      if (!existing) return reply.code(404).send({ error: 'Brand not found' });
      if (body.categoryId && !(await prisma.category.count({ where: { id: body.categoryId } }))) return reply.code(404).send({ error: 'Category not found' });
      const { services, websiteUrl, ...rest } = body;
      const brand = await prisma.brand.update({
        where: { id: existing.id },
        data: {
          ...rest,
          ...(websiteUrl ? { websiteUrl: normalizeWebsite(websiteUrl) } : {}),
          ...(services ? { services: parseServices(services) as unknown as object[] } : {}),
        },
      });
      forgetBrand(brand.id);
      changed();
      return brand;
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/brands/:id', async (request, reply) => {
    const id = request.params.id;
    if (runManager.current(id)) return reply.code(409).send({ error: 'Stop this brand’s run first' });
    if (strategistBusy(id)) return reply.code(409).send({ error: 'Wait for the website analysis to finish' });
    if ((await prisma.brand.count()) <= 1) return reply.code(409).send({ error: 'Keep at least one brand' });
    // Its runs, leads (with their drafts) and events go with it.
    await prisma.$transaction([prisma.sourceStrategy.deleteMany({ where: { id } }), prisma.brand.delete({ where: { id } })]).catch(() => undefined);
    forgetBrand(id);
    changed();
    return { ok: true };
  });
}
