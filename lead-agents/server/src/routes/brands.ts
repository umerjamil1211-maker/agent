import { normalizeNetworks } from '../lib/socials.js';
import { invalidSourceLinks, MAX_SOURCE_LINKS, normalizeSourceLinks, wantsLinksOnly } from '../lib/source-links.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { bus } from '../events/bus.js';
import { BrandNotFound, forgetAllBrands, forgetBrand, getBrand, parseServices, slugify } from '../lib/brands.js';
import { AGENT_LABELS, instructionsSchema, mergeInstructions, parseInstructions } from '../lib/instructions.js';
import { analystPrompt } from '../agents/analyst.js';
import { outreachPrompt } from '../agents/outreach.js';
import { researcherPrompt } from '../agents/researcher/enrich.js';
import { finderPrompt } from '../agents/web-hunter.js';
import { prisma } from '../lib/db.js';
import { errorMessage } from '../lib/util.js';
import { normalizeWebsite, startStrategy, strategistBusy, strategistPrompts } from '../agents/strategist.js';
import { runManager } from '../orchestrator/run-manager.js';
import { nextAutoRun } from '../orchestrator/autopilot.js';
import { config } from '../config.js';
import { DEFAULT_BRAND_ID } from '../lib/brand-context.js';
import { whatsappConfigured } from '../lib/whatsapp.js';
import { anyCountryName, normalizeCountryCodes } from '../lib/regions.js';

const COLORS = ['emerald', 'sky', 'violet', 'amber', 'rose', 'teal', 'indigo', 'orange'] as const;
const ICONS = ['book-open', 'code', 'plane', 'ship', 'briefcase', 'graduation-cap', 'building', 'heart-pulse', 'shopping-bag', 'megaphone', 'folder'] as const;

const categoryBody = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional(),
  icon: z.enum(ICONS).optional(),
  color: z.enum(COLORS).optional(),
  instructions: instructionsSchema.optional(),
});

const brandCreate = z.object({
  categoryId: z.string().min(1).max(60),
  name: z.string().trim().min(2).max(80),
  websiteUrl: z.string().trim().min(3).max(300),
  color: z.enum(COLORS).optional(),
  /** Countries (ISO2) to take leads from; empty = wherever the AI finds the brand's market. */
  countries: z.array(z.string().trim().length(2)).max(12).optional(),
  /** Social networks to find leads on (instagram, facebook, x, tiktok, linkedin, reddit). */
  socials: z.array(z.string().trim().max(20)).max(10).optional(),
  /** Off: leads only from the social networks above, nothing from the open web (default on). */
  webSearch: z.boolean().optional(),
  /** Sites to look for leads on first (a directory, a Facebook group ...); optional. */
  sourceLinks: z.array(z.string().trim().max(500)).max(MAX_SOURCE_LINKS).optional(),
  /** On: leads only from sourceLinks, no AI-planned web searches. */
  linksOnly: z.boolean().optional(),
  /** What every agent of this brand should follow (stored as the "All agents" instructions). */
  instructions: instructionsSchema.optional(),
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
  countries: z.array(z.string().trim().length(2)).max(12).optional(),
  socials: z.array(z.string().trim().max(20)).max(10).optional(),
  webSearch: z.boolean().optional(),
  sourceLinks: z.array(z.string().trim().max(500)).max(MAX_SOURCE_LINKS).optional(),
  /** On: leads only from sourceLinks, no AI-planned web searches. */
  linksOnly: z.boolean().optional(),
  senderName: z.string().trim().max(80).nullable().optional(),
  address: z.string().trim().max(200).nullable().optional(),
  logoUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || /^https?:\/\/\S+$/i.test(v), 'must be an http(s) link to an image')
    .nullable()
    .optional(),
  instructions: instructionsSchema.optional(),
  autoRun: z.boolean().optional(),
  autoRunDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  autoRunHour: z.number().int().min(0).max(23).optional(),
  autoRunLeads: z.number().int().min(1).max(100).optional(),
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
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [categories, leadCounts, qualified, drafts, strategies, mailboxes, whatsapp, newLeads, newQualified, sentDrafts] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], include: { brands: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] } } }),
    prisma.lead.groupBy({ by: ['brandId'], _count: { _all: true } }),
    prisma.lead.groupBy({ by: ['brandId'], where: { status: { in: ['QUALIFIED', 'CONTACTED'] } }, _count: { _all: true } }),
    prisma.draft.findMany({ where: { status: 'PENDING_REVIEW' }, select: { lead: { select: { brandId: true } } } }),
    prisma.sourceStrategy.findMany({ select: { id: true, status: true, applied: true, analyzedAt: true } }),
    prisma.smtpAccount.groupBy({ by: ['brandId'], where: { enabled: true }, _count: { _all: true } }),
    prisma.whatsAppSettings.findMany(),
    prisma.lead.groupBy({ by: ['brandId'], where: { createdAt: { gte: weekAgo } }, _count: { _all: true } }),
    prisma.lead.groupBy({ by: ['brandId'], where: { createdAt: { gte: weekAgo }, status: { in: ['QUALIFIED', 'CONTACTED'] } }, _count: { _all: true } }),
    prisma.draft.findMany({ where: { status: 'SENT', sentAt: { gte: weekAgo } }, select: { lead: { select: { brandId: true } } } }),
  ]);
  const sentBy = new Map<string, number>();
  for (const d of sentDrafts) if (d.lead.brandId) sentBy.set(d.lead.brandId, (sentBy.get(d.lead.brandId) ?? 0) + 1);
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
      instructions: parseInstructions(c.instructions),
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
          logoUrl: b.logoUrl,
          countries: normalizeCountryCodes(b.countries).map((code) => ({ code, name: anyCountryName(code) ?? code })),
          socials: normalizeNetworks(b.socials),
          webSearch: b.webSearch,
          linksOnly: b.linksOnly,
          /** In force for runs: the switch, or the instructions say "only on this link". */
          linksOnlyActive: wantsLinksOnly(normalizeSourceLinks(b.sourceLinks), b.linksOnly, [parseInstructions(b.instructions)]),
          sourceLinks: normalizeSourceLinks(b.sourceLinks),
          instructions: parseInstructions(b.instructions),
          channels: {
            mailboxes: mailboxes.find((m) => m.brandId === b.id)?._count._all ?? 0,
            envMailbox: b.id === DEFAULT_BRAND_ID && Boolean(config.SMTP_HOST && config.SMTP_FROM),
            whatsapp: (() => {
              const w = whatsapp.find((x) => x.id === b.id);
              return Boolean(w?.enabled && whatsappConfigured(w));
            })(),
          },
          autopilot: {
            on: b.autoRun,
            days: b.autoRunDays,
            hour: b.autoRunHour,
            leads: b.autoRunLeads,
            lastAt: b.lastAutoRunAt?.toISOString() ?? null,
            nextAt: nextAutoRun(b)?.toISOString() ?? null,
          },
          week: { leads: count(newLeads, b.id), qualified: count(newQualified, b.id), sent: sentBy.get(b.id) ?? 0 },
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
    /** Every brand together, the last 7 days. */
    week: {
      leads: newLeads.reduce((n, r) => n + r._count._all, 0),
      qualified: newQualified.reduce((n, r) => n + r._count._all, 0),
      sent: sentDrafts.length,
      pendingReview: drafts.length,
    },
    serverTime: new Date().toISOString(),
    serverOffsetMinutes: -new Date().getTimezoneOffset(),
  };
}

/** Tells every open dashboard to reload the categories and brands (counts, plans, channels). */
export function brandsChanged() {
  bus.publish({ kind: 'brands', payload: { at: new Date().toISOString() }, brandId: null });
}

export async function brandRoutes(app: FastifyInstance) {
  app.get('/api/workspaces', async () => workspaces());

  // ---------------------------------------------------------------- categories
  app.post('/api/categories', async (request, reply) => {
    try {
      const { instructions, ...body } = categoryBody.parse(request.body ?? {});
      const slug = await uniqueSlug(body.name, async (s) => (await prisma.category.count({ where: { slug: s } })) > 0);
      const position = await prisma.category.count();
      const category = await prisma.category.create({ data: { ...body, slug, position, instructions: parseInstructions(instructions) } });
      brandsChanged();
      return category;
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/categories/:id', async (request, reply) => {
    try {
      const { instructions, ...body } = categoryBody.partial().parse(request.body ?? {});
      const existing = await prisma.category.findUnique({ where: { id: request.params.id } });
      if (!existing) return reply.code(404).send({ error: 'Category not found' });
      const category = await prisma.category.update({
        where: { id: existing.id },
        data: { ...body, ...(instructions ? { instructions: mergeInstructions(existing.instructions, instructions) } : {}) },
      });
      forgetAllBrands();
      brandsChanged();
      return category;
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/categories/:id', async (request, reply) => {
    const brands = await prisma.brand.count({ where: { categoryId: request.params.id } });
    if (brands) return reply.code(409).send({ error: 'Move or delete this category’s brands first' });
    await prisma.category.delete({ where: { id: request.params.id } }).catch(() => undefined);
    brandsChanged();
    return { ok: true };
  });

  // ---------------------------------------------------------------- brands
  app.post('/api/brands', async (request, reply) => {
    try {
      const body = brandCreate.parse(request.body ?? {});
      const badLinks = invalidSourceLinks(body.sourceLinks ?? []);
      if (badLinks.length) return reply.code(400).send({ error: `Not a valid link: ${badLinks.join(', ')}. Paste the full address, e.g. https://www.example.com/page` });
      const websiteUrl = normalizeWebsite(body.websiteUrl);
      const category = await prisma.category.findUnique({ where: { id: body.categoryId } });
      if (!category) return reply.code(404).send({ error: 'Category not found' });
      const slug = await uniqueSlug(body.name, async (s) => (await prisma.brand.count({ where: { slug: s } })) > 0);
      const position = await prisma.brand.count({ where: { categoryId: category.id } });
      const brand = await prisma.brand.create({
        data: { categoryId: category.id, name: body.name, slug, websiteUrl, color: body.color ?? category.color, position, senderName: `The ${body.name} team`, countries: normalizeCountryCodes(body.countries), socials: normalizeNetworks(body.socials), webSearch: body.webSearch ?? true, sourceLinks: normalizeSourceLinks(body.sourceLinks), linksOnly: body.linksOnly ?? false, instructions: mergeInstructions({}, body.instructions ?? {}) },
      });
      await bus.event({ brandId: brand.id, agent: 'system', type: 'brand_created', level: 'success', message: `${brand.name} added to ${category.name}` });
      if (body.analyze) await startStrategy(brand.id, websiteUrl);
      brandsChanged();
      return brand;
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/brands/:id', async (request, reply) => {
    try {
      const body = brandUpdate.parse(request.body ?? {});
      const badLinks = invalidSourceLinks(body.sourceLinks ?? []);
      if (badLinks.length) return reply.code(400).send({ error: `Not a valid link: ${badLinks.join(', ')}. Paste the full address, e.g. https://www.example.com/page` });
      const existing = await prisma.brand.findUnique({ where: { id: request.params.id } });
      if (!existing) return reply.code(404).send({ error: 'Brand not found' });
      if (body.categoryId && !(await prisma.category.count({ where: { id: body.categoryId } }))) return reply.code(404).send({ error: 'Category not found' });
      const { services, websiteUrl, logoUrl, instructions, countries, socials, sourceLinks, ...rest } = body;
      const brand = await prisma.brand.update({
        where: { id: existing.id },
        data: {
          ...rest,
          ...(websiteUrl ? { websiteUrl: normalizeWebsite(websiteUrl) } : {}),
          ...(logoUrl !== undefined ? { logoUrl: logoUrl || null } : {}),
          ...(countries ? { countries: normalizeCountryCodes(countries) } : {}),
          ...(socials ? { socials: normalizeNetworks(socials) } : {}),
          ...(sourceLinks ? { sourceLinks: normalizeSourceLinks(sourceLinks) } : {}),
          ...(instructions ? { instructions: mergeInstructions(existing.instructions, instructions) } : {}),
          ...(services ? { services: parseServices(services) as unknown as object[] } : {}),
        },
      });
      forgetBrand(brand.id);
      // New instructions for the searches: the Source strategist plans again with them, so the next
      // run searches for what the team asked, not for what the old plan was written for.
      let replanning = false;
      if (instructions) {
        const before = parseInstructions(existing.instructions);
        const after = parseInstructions(brand.instructions);
        if ((before.all ?? '') !== (after.all ?? '') || (before.strategist ?? '') !== (after.strategist ?? '')) {
          if (!strategistBusy(brand.id) && (await prisma.sourceStrategy.count({ where: { id: brand.id } }))) {
            await startStrategy(brand.id, undefined, { reapply: true }).catch(() => undefined);
            replanning = true;
          }
        }
      }
      brandsChanged();
      return { ...brand, replanning };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Every agent's system prompt for this brand, exactly as the model gets it, with the team's instructions in place. */
  app.get<{ Params: { id: string } }>('/api/brands/:id/prompts', async (request, reply) => {
    try {
      forgetBrand(request.params.id);
      const brand = await getBrand(request.params.id);
      const leadType = brand.engine === 'papers' ? 'author' : 'business';
      const strategist = strategistPrompts(brand);
      return {
        brand: { id: brand.id, name: brand.name, engine: brand.engine },
        agents: [
          { key: 'strategist', label: AGENT_LABELS.strategist, prompt: `${strategist.profile}\n\n--- then, to plan where the leads are ---\n\n${strategist.plan}` },
          { key: 'finder', label: AGENT_LABELS.finder, prompt: brand.engine === 'web' ? finderPrompt(brand) : researcherPrompt(brand) },
          { key: 'analyst', label: AGENT_LABELS.analyst, prompt: analystPrompt(brand, leadType) },
          { key: 'writer', label: AGENT_LABELS.writer, prompt: outreachPrompt(brand, leadType) },
        ],
      };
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
    brandsChanged();
    return { ok: true };
  });
}
