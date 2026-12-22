import type { MarketingAd, MarketingCampaign, MarketingPost, MetaAdsSettings } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { adviseOnResults, contentPlan, moreAds, planCampaign, POST_PLATFORMS } from '../agents/marketer.js';
import { deleteLinkedInPost, getLinkedInSettings, LinkedInError, publishLinkedInPost } from '../lib/linkedin-api.js';
import { accountFor, accountPlatform, AccountBlocked, assertAllowed, blockedReason, linkedinAs, metaPageOf, recordAction, reportFailure } from '../lib/social-accounts.js';
import { bus } from '../events/bus.js';
import { BrandNotFound, getBrand, resolveBrandId } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import {
  campaignInsights,
  checkConnection,
  connectionOf,
  createPausedCampaign,
  CTA_TYPES,
  deletePublishedPost,
  getMetaSettings,
  GOALS,
  MetaError,
  metaConfigured,
  publishPost,
  setCampaignStatus,
  type Goal,
} from '../lib/meta.js';
import { adAccountsOf, completeMetaConnection, metaAppConfigured, metaAuthorizeUrl, metaScopes, pagesOf, verifyMetaState } from '../lib/meta-oauth.js';
import { encryptSecret } from '../lib/secret.js';
import { config } from '../config.js';
import { dashboardUrl } from './social.js';
import { errorMessage, truncate } from '../lib/util.js';

/**
 * AI marketing for one brand: the Meta connection, campaigns with their ad variants, and the organic
 * content calendar. The AI drafts; every step that publishes or spends is a separate operator action.
 */

const url = z.string().trim().url().max(2000);
const optionalUrl = z.union([url, z.literal(''), z.null()]).optional();

const settingsBody = z.object({
  adAccountId: z.string().trim().regex(/^(act_)?\d{5,30}$/, 'the numeric ad account ID (act_ is optional)').optional().nullable().or(z.literal('')),
  pageId: z.string().trim().regex(/^\d{5,30}$/, 'the numeric Facebook Page ID').optional().nullable().or(z.literal('')),
  accessToken: z.string().trim().max(2000).optional().nullable(),
  apiVersion: z.string().trim().regex(/^v\d{1,2}\.\d$/, 'looks like v21.0').optional(),
});

const goalKey = z.enum(Object.keys(GOALS) as [Goal, ...Goal[]]);
const countries = z.array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)).max(25);

const newCampaignBody = z.object({
  goal: goalKey,
  dailyBudget: z.number().int().min(1).max(1_000_000),
  days: z.number().int().min(1).max(90).default(7),
  countries: countries.default([]),
  landingUrl: url,
  brief: z.string().trim().max(2000).default(''),
});

const campaignPatch = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  dailyBudget: z.number().int().min(1).max(1_000_000).optional(),
  days: z.number().int().min(1).max(90).optional(),
  countries: countries.optional(),
  ageMin: z.number().int().min(18).max(65).optional(),
  ageMax: z.number().int().min(18).max(65).optional(),
  interests: z.array(z.string().trim().min(2).max(60)).max(10).optional(),
  landingUrl: url.optional(),
});

const adPatch = z.object({
  headline: z.string().trim().min(2).max(60).optional(),
  primaryText: z.string().trim().min(2).max(1000).optional(),
  description: z.string().trim().max(60).optional(),
  cta: z.enum(CTA_TYPES).optional(),
  imageBrief: z.string().trim().max(600).optional(),
  imageUrl: optionalUrl,
  status: z.enum(['DRAFT', 'APPROVED', 'REJECTED']).optional(),
});

const postsBody = z.object({
  days: z.number().int().min(1).max(14).default(7),
  focus: z.string().trim().max(1000).default(''),
  platforms: z.array(z.enum(POST_PLATFORMS)).min(1).max(POST_PLATFORMS.length).default(['facebook', 'instagram']),
});

const postPatch = z.object({
  text: z.string().trim().min(2).max(3000).optional(),
  imageBrief: z.string().trim().max(600).optional(),
  imageUrl: optionalUrl,
  link: optionalUrl,
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
  status: z.enum(['DRAFT', 'APPROVED']).optional(),
  /** The page / account it goes out from; null = the brand's default for the platform. */
  accountId: z.string().trim().min(1).max(60).nullable().optional(),
});

class Refused extends Error {}

async function brandOf(request: FastifyRequest): Promise<string> {
  const query = (request.query ?? {}) as { brandId?: unknown };
  const body = (request.body ?? {}) as { brandId?: unknown };
  const requested = typeof query.brandId === 'string' ? query.brandId : typeof body.brandId === 'string' ? body.brandId : undefined;
  return resolveBrandId(requested);
}

function fail(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (error instanceof Refused || error instanceof AccountBlocked) return reply.code(409).send({ error: error.message });
  if (error instanceof MetaError || error instanceof LinkedInError) return reply.code(502).send({ error: error.message });
  if (error instanceof BrandNotFound) return reply.code(404).send({ error: error.message });
  return reply.code(500).send({ error: errorMessage(error) });
}

function serializeSettings(s: MetaAdsSettings) {
  return {
    adAccountId: s.adAccountId,
    pageId: s.pageId,
    hasToken: Boolean(s.accessTokenEnc),
    apiVersion: s.apiVersion,
    configured: metaConfigured(s),
    connected: Boolean(s.lastTestedAt && !s.lastError),
    accountName: s.accountName,
    currency: s.currency,
    pageName: s.pageName,
    instagramUserId: s.instagramUserId,
    instagramUsername: s.instagramUsername,
    lastTestedAt: s.lastTestedAt?.toISOString() ?? null,
    lastError: s.lastError,
    // Continue with Facebook
    appConfigured: metaAppConfigured(),
    redirectUrl: config.META_REDIRECT_URL,
    scopesWanted: metaScopes(),
    connectedVia: (s.connectedVia as 'oauth' | 'manual' | null) ?? (s.accessTokenEnc ? 'manual' : null),
    connectedName: s.connectedName,
    connectedAt: s.connectedAt?.toISOString() ?? null,
    tokenExpiresAt: s.tokenExpiresAt?.toISOString() ?? null,
    pages: pagesOf(s),
    adAccounts: adAccountsOf(s),
  };
}

function serializeAd(a: MarketingAd) {
  return {
    id: a.id,
    headline: a.headline,
    primaryText: a.primaryText,
    description: a.description,
    cta: a.cta,
    imageBrief: a.imageBrief,
    imageUrl: a.imageUrl,
    status: a.status,
    metaAdId: a.metaAdId,
    error: a.error,
  };
}

function serializeCampaign(c: MarketingCampaign & { ads: MarketingAd[] }) {
  return {
    id: c.id,
    name: c.name,
    goal: c.goal,
    brief: c.brief,
    status: c.status,
    dailyBudget: c.dailyBudget,
    days: c.days,
    countries: c.countries,
    ageMin: c.ageMin,
    ageMax: c.ageMax,
    interests: (Array.isArray(c.interests) ? c.interests : []) as { name: string; id?: string }[],
    landingUrl: c.landingUrl,
    strategy: c.strategy as Record<string, unknown>,
    metaCampaignId: c.metaCampaignId,
    insights: c.insights,
    insightsAt: c.insightsAt?.toISOString() ?? null,
    advice: c.advice,
    error: c.error,
    launchedAt: c.launchedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
    ads: c.ads.sort((a, b) => a.position - b.position).map(serializeAd),
  };
}

function serializePost(p: MarketingPost) {
  return {
    id: p.id,
    platform: p.platform,
    accountId: p.accountId,
    text: p.text,
    imageBrief: p.imageBrief,
    imageUrl: p.imageUrl,
    link: p.link,
    scheduledFor: p.scheduledFor?.toISOString() ?? null,
    status: p.status,
    externalId: p.externalId,
    error: p.error,
    publishedAt: p.publishedAt?.toISOString() ?? null,
  };
}

async function loadCampaign(id: string, brandId: string) {
  const campaign = await prisma.marketingCampaign.findFirst({ where: { id, brandId }, include: { ads: true } });
  if (!campaign) throw new Refused('Campaign not found');
  return campaign;
}

async function note(brandId: string, type: string, message: string, level: 'info' | 'success' | 'warn' | 'error' = 'info') {
  await bus.event({ brandId, agent: 'system', type, message, level }).catch(() => undefined);
}

export async function marketingRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------ Meta connection
  app.get('/api/marketing/meta', async (request, reply) => {
    try {
      return serializeSettings(await getMetaSettings(await brandOf(request)));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.put('/api/marketing/meta', async (request, reply) => {
    try {
      const body = settingsBody.parse(request.body ?? {});
      const brandId = await brandOf(request);
      await getMetaSettings(brandId);
      const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
      const saved = await prisma.metaAdsSettings.update({
        where: { id: brandId },
        data: {
          ...(body.adAccountId !== undefined ? { adAccountId: blank(body.adAccountId)?.replace(/^act_/i, '') ?? null } : {}),
          ...(body.pageId !== undefined ? { pageId: blank(body.pageId) } : {}),
          ...(body.apiVersion ? { apiVersion: body.apiVersion } : {}),
          // An empty token field keeps the saved one.
          // A pasted token: a System User token does not expire, and the sign-in's lists no longer apply.
          ...(body.accessToken
            ? { accessTokenEnc: encryptSecret(body.accessToken), connectedVia: 'manual', connectedName: null, connectedAt: new Date(), tokenExpiresAt: null, pages: [], adAccounts: [] }
            : {}),
          // A changed connection must be tested again.
          lastTestedAt: null,
          lastError: null,
        },
      });
      return serializeSettings(saved);
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Facebook's sign-in page to send the browser to ("Continue with Facebook"). */
  app.post('/api/marketing/meta/connect', async (request, reply) => {
    try {
      return { url: metaAuthorizeUrl(await brandOf(request)) };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /**
   * Facebook sends the browser back here. Public (the signed state names the brand and proves this
   * server started the sign-in); it always ends on the dashboard with the outcome in the URL.
   */
  app.get<{ Querystring: { code?: string; state?: string; error?: string; error_description?: string; error_reason?: string } }>('/api/marketing/meta/callback', async (request, reply) => {
    const back = (outcome: string, message?: string) =>
      reply.redirect(`${dashboardUrl()}/?meta=${outcome}${message ? `&message=${encodeURIComponent(message.slice(0, 300))}` : ''}#marketing`);
    const { code, state, error, error_description, error_reason } = request.query;
    const brandId = state ? verifyMetaState(state) : null;
    if (!brandId) return back('error', 'The sign-in link expired or was not started here: press Continue with Facebook again');
    if (error_reason === 'user_denied') return back('error', 'Facebook sign-in was cancelled');
    if (error || !code) return back('error', error_description ?? error ?? 'Facebook did not send a code');
    try {
      const saved = await completeMetaConnection(brandId, code);
      const brand = await getBrand(brandId);
      const what = [saved.pageName ? `Page ${saved.pageName}` : null, saved.instagramUsername ? `Instagram @${saved.instagramUsername}` : null, saved.adAccountId ? `ad account ${saved.accountName ?? saved.adAccountId}` : null]
        .filter(Boolean)
        .join(', ');
      await note(brandId, 'meta_connected', `${brand.name}: Facebook connected as ${saved.connectedName ?? 'the account owner'}${what ? ` (${what})` : ''}`, 'success');
      return back(saved.lastError ? 'warning' : 'connected', saved.lastError ?? undefined);
    } catch (e) {
      logger.warn({ err: errorMessage(e) }, 'meta connection failed');
      await prisma.metaAdsSettings.update({ where: { id: brandId }, data: { lastError: errorMessage(e).slice(0, 500) } }).catch(() => undefined);
      return back('error', errorMessage(e));
    }
  });

  app.delete('/api/marketing/meta', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      await getMetaSettings(brandId);
      const cleared = await prisma.metaAdsSettings.update({
        where: { id: brandId },
        data: {
          accessTokenEnc: null,
          connectedVia: null,
          connectedName: null,
          connectedAt: null,
          tokenExpiresAt: null,
          pages: [],
          adAccounts: [],
          pageId: null,
          adAccountId: null,
          instagramUserId: null,
          instagramUsername: null,
          pageName: null,
          accountName: null,
          lastTestedAt: null,
          lastError: null,
        },
      });
      return serializeSettings(cleared);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/marketing/meta/test', async (request, reply) => {
    let settings: MetaAdsSettings;
    try {
      settings = await getMetaSettings(await brandOf(request));
    } catch (error) {
      return fail(reply, error);
    }
    try {
      const info = await checkConnection(settings);
      const saved = await prisma.metaAdsSettings.update({
        where: { id: settings.id },
        data: {
          accountName: info.accountName,
          currency: info.currency,
          pageName: info.pageName,
          instagramUserId: info.instagramUserId,
          instagramUsername: info.instagramUsername,
          lastTestedAt: new Date(),
          lastError: info.accountActive ? null : 'The ad account is not active (disabled, unsettled or closed): check it in Meta Ads Manager',
        },
      });
      const parts = [`Ad account “${info.accountName}” (${info.currency})`, `Page “${info.pageName}”`, info.instagramUsername ? `Instagram @${info.instagramUsername}` : 'no Instagram account linked to the Page'];
      return { ok: info.accountActive, message: parts.join(' · '), settings: serializeSettings(saved) };
    } catch (error) {
      const message = errorMessage(error).slice(0, 500);
      const saved = await prisma.metaAdsSettings.update({ where: { id: settings.id }, data: { lastError: message, lastTestedAt: new Date() } });
      return { ok: false, message, settings: serializeSettings(saved) };
    }
  });

  // ------------------------------------------------------------ campaigns
  app.get('/api/marketing/campaigns', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const rows = await prisma.marketingCampaign.findMany({ where: { brandId }, include: { ads: true }, orderBy: { createdAt: 'desc' }, take: 100 });
      return { campaigns: rows.map(serializeCampaign), goals: Object.entries(GOALS).map(([key, g]) => ({ key, label: g.label, hint: g.hint })), ctaTypes: CTA_TYPES };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The AI plans a new campaign and writes its ads. Saved as a draft: nothing goes to Meta. */
  app.post('/api/marketing/campaigns', async (request, reply) => {
    try {
      const body = newCampaignBody.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const brand = await getBrand(brandId);
      const settings = await getMetaSettings(brandId);
      const draft = await planCampaign(brand, { ...body, currency: settings.currency ?? 'USD' });
      const campaign = await prisma.marketingCampaign.create({
        data: {
          brandId,
          name: draft.name,
          goal: body.goal,
          brief: body.brief,
          dailyBudget: body.dailyBudget,
          days: body.days,
          countries: body.countries,
          ageMin: draft.ageMin,
          ageMax: draft.ageMax,
          interests: draft.interests,
          landingUrl: body.landingUrl,
          strategy: draft.strategy,
          ads: { create: draft.ads.map((a, i) => ({ ...a, position: i })) },
        },
        include: { ads: true },
      });
      await note(brandId, 'campaign_planned', `${brand.name}: AI planned campaign “${campaign.name}” with ${campaign.ads.length} ads, waiting for your approval`, 'success');
      return serializeCampaign(campaign);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/marketing/campaigns/:id', async (request, reply) => {
    try {
      const body = campaignPatch.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const campaign = await loadCampaign(request.params.id, brandId);
      if (campaign.metaCampaignId) throw new Refused('This campaign is already on Meta: change it in Ads Manager, or duplicate it here');
      const { interests, ...rest } = body;
      const updated = await prisma.marketingCampaign.update({
        where: { id: campaign.id },
        data: { ...rest, ...(interests ? { interests: interests.map((name) => ({ name })) } : {}) },
        include: { ads: true },
      });
      if (updated.ageMax < updated.ageMin) throw new Refused('The age range is upside down');
      return serializeCampaign(updated);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/marketing/campaigns/:id', async (request, reply) => {
    try {
      const campaign = await loadCampaign(request.params.id, await brandOf(request));
      if (campaign.status === 'ACTIVE') throw new Refused('Pause the campaign before deleting it');
      await prisma.marketingCampaign.delete({ where: { id: campaign.id } });
      return { ok: true };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** More AI ad variants for a draft campaign. */
  app.post<{ Params: { id: string } }>('/api/marketing/campaigns/:id/ads', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const campaign = await loadCampaign(request.params.id, brandId);
      if (campaign.metaCampaignId) throw new Refused('This campaign is already on Meta');
      const ads = await moreAds(await getBrand(brandId), campaign, campaign.ads);
      const start = campaign.ads.reduce((max, a) => Math.max(max, a.position + 1), 0);
      await prisma.marketingAd.createMany({ data: ads.map((a, i) => ({ ...a, campaignId: campaign.id, position: start + i })) });
      return serializeCampaign(await loadCampaign(campaign.id, brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/marketing/ads/:id', async (request, reply) => {
    try {
      const body = adPatch.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const ad = await prisma.marketingAd.findFirst({ where: { id: request.params.id, campaign: { brandId } }, include: { campaign: true } });
      if (!ad) throw new Refused('Ad not found');
      if (ad.metaAdId) throw new Refused('This ad is already on Meta');
      const next = { ...ad, ...body, imageUrl: body.imageUrl === undefined ? ad.imageUrl : body.imageUrl || null };
      if (body.status === 'APPROVED' && !next.imageUrl) throw new Refused('Add an image URL before approving: Meta ads need an image');
      await prisma.marketingAd.update({
        where: { id: ad.id },
        data: { ...body, imageUrl: next.imageUrl, error: null },
      });
      return serializeCampaign(await loadCampaign(ad.campaignId, brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Step 1 of going live: create the campaign and its approved ads on Meta, all PAUSED. No money is spent. */
  app.post<{ Params: { id: string } }>('/api/marketing/campaigns/:id/create-on-meta', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const campaign = await loadCampaign(request.params.id, brandId);
      if (campaign.metaCampaignId) throw new Refused('This campaign is already on Meta');
      const approved = campaign.ads.filter((a) => a.status === 'APPROVED');
      if (!approved.length) throw new Refused('Approve at least one ad (with an image) first');
      const conn = connectionOf(await getMetaSettings(brandId));
      let result;
      try {
        result = await createPausedCampaign(conn, campaign, approved);
      } catch (error) {
        await prisma.marketingCampaign.update({ where: { id: campaign.id }, data: { status: 'FAILED', error: errorMessage(error).slice(0, 1000) } });
        throw error;
      }
      for (const r of result.ads) {
        await prisma.marketingAd.update({
          where: { id: r.id },
          data: r.adId ? { metaAdId: r.adId, metaCreativeId: r.creativeId, status: 'LIVE', error: null } : { status: 'FAILED', error: r.error?.slice(0, 1000) ?? 'Failed' },
        });
      }
      const okAds = result.ads.filter((r) => r.adId).length;
      await prisma.marketingCampaign.update({
        where: { id: campaign.id },
        data: {
          metaCampaignId: result.campaignId,
          metaAdSetId: result.adSetId,
          status: okAds ? 'CREATED' : 'FAILED',
          error: okAds ? null : 'No ad could be created: see each ad’s error',
        },
      });
      const brand = await getBrand(brandId);
      await note(brandId, 'campaign_created', `${brand.name}: “${campaign.name}” created on Meta, paused, with ${okAds}/${approved.length} ads. Press Go live to start spending.`, okAds ? 'success' : 'error');
      return serializeCampaign(await loadCampaign(campaign.id, brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Step 2: the operator starts (or pauses) spending. */
  const switchCampaign = (live: boolean) => async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    try {
      const brandId = await brandOf(request);
      const campaign = await loadCampaign(request.params.id, brandId);
      if (!campaign.metaCampaignId) throw new Refused('Create the campaign on Meta first');
      const conn = connectionOf(await getMetaSettings(brandId));
      await setCampaignStatus(conn, campaign, campaign.ads.filter((a) => a.metaAdId), live ? 'ACTIVE' : 'PAUSED');
      await prisma.marketingCampaign.update({ where: { id: campaign.id }, data: { status: live ? 'ACTIVE' : 'PAUSED', error: null, ...(live && !campaign.launchedAt ? { launchedAt: new Date() } : {}) } });
      const brand = await getBrand(brandId);
      await note(brandId, live ? 'campaign_live' : 'campaign_paused', `${brand.name}: “${campaign.name}” ${live ? `is live at ${campaign.dailyBudget} ${conn.currency}/day` : 'paused'}`, live ? 'success' : 'warn');
      return serializeCampaign(await loadCampaign(campaign.id, brandId));
    } catch (error) {
      return fail(reply, error);
    }
  };
  app.post<{ Params: { id: string } }>('/api/marketing/campaigns/:id/go-live', switchCampaign(true));
  app.post<{ Params: { id: string } }>('/api/marketing/campaigns/:id/pause', switchCampaign(false));

  /** Fetch results from Meta and let the AI say what to do next. */
  app.post<{ Params: { id: string } }>('/api/marketing/campaigns/:id/insights', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const campaign = await loadCampaign(request.params.id, brandId);
      if (!campaign.metaCampaignId) throw new Refused('The campaign is not on Meta yet');
      const settings = await getMetaSettings(brandId);
      const conn = connectionOf(settings);
      const insights = await campaignInsights(conn, campaign.metaCampaignId);
      let advice: string | null = campaign.advice;
      try {
        advice = await adviseOnResults(await getBrand(brandId), campaign, insights, conn.currency);
      } catch (error) {
        logger.warn({ err: errorMessage(error) }, 'campaign advice failed');
      }
      await prisma.marketingCampaign.update({ where: { id: campaign.id }, data: { insights: { ...insights }, insightsAt: new Date(), advice } });
      return serializeCampaign(await loadCampaign(campaign.id, brandId));
    } catch (error) {
      return fail(reply, error);
    }
  });

  // ------------------------------------------------------------ content calendar
  app.get('/api/marketing/posts', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const posts = await prisma.marketingPost.findMany({ where: { brandId }, orderBy: [{ scheduledFor: 'asc' }, { createdAt: 'asc' }], take: 200 });
      return { posts: posts.map(serializePost) };
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/marketing/posts/generate', async (request, reply) => {
    try {
      const body = postsBody.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const brand = await getBrand(brandId);
      const drafts = await contentPlan(brand, body.days, body.focus, body.platforms);
      await prisma.marketingPost.createMany({ data: drafts.map((d) => ({ ...d, brandId, link: brand.websiteUrl })) });
      await note(brandId, 'posts_planned', `${brand.name}: AI wrote ${drafts.length} posts for the next ${body.days} days, waiting for your approval`, 'success');
      const posts = await prisma.marketingPost.findMany({ where: { brandId }, orderBy: [{ scheduledFor: 'asc' }, { createdAt: 'asc' }], take: 200 });
      return { posts: posts.map(serializePost) };
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/marketing/posts/:id', async (request, reply) => {
    try {
      const body = postPatch.parse(request.body ?? {});
      const brandId = await brandOf(request);
      const post = await prisma.marketingPost.findFirst({ where: { id: request.params.id, brandId } });
      if (!post) throw new Refused('Post not found');
      if (post.status === 'PUBLISHED') throw new Refused('This post is already published');
      const imageUrl = body.imageUrl === undefined ? post.imageUrl : body.imageUrl || null;
      if (body.status === 'APPROVED' && post.platform === 'instagram' && !imageUrl) throw new Refused('Instagram posts need an image: add an image URL before approving');
      // A chosen account must be the brand's and of the post's platform.
      if (body.accountId) await accountFor(brandId, accountPlatform(post.platform), body.accountId);
      const saved = await prisma.marketingPost.update({
        where: { id: post.id },
        data: {
          ...(body.text !== undefined ? { text: body.text } : {}),
          ...(body.imageBrief !== undefined ? { imageBrief: body.imageBrief } : {}),
          imageUrl,
          ...(body.link !== undefined ? { link: body.link || null } : {}),
          ...(body.scheduledFor !== undefined ? { scheduledFor: body.scheduledFor ? new Date(body.scheduledFor) : null } : {}),
          ...(body.status ? { status: body.status, error: null } : {}),
          ...(body.accountId !== undefined ? { accountId: body.accountId } : {}),
        },
      });
      return serializePost(saved);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/marketing/posts/:id', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      await prisma.marketingPost.deleteMany({ where: { id: request.params.id, brandId, status: { not: 'PUBLISHED' } } });
      return { ok: true };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Take a published post down from Facebook or LinkedIn, then remove it here. */
  app.post<{ Params: { id: string } }>('/api/marketing/posts/:id/unpublish', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const post = await prisma.marketingPost.findFirst({ where: { id: request.params.id, brandId } });
      if (!post) throw new Refused('Post not found');
      if (post.status !== 'PUBLISHED') throw new Refused('Only a published post can be taken down');
      if (!post.externalId) throw new Refused('This post has no id on the network to delete');
      // Taken down by the account it went out from.
      const account = await accountFor(brandId, accountPlatform(post.platform), post.accountId);
      if (post.platform === 'linkedin' || post.platform === 'linkedin_page') await deleteLinkedInPost(await linkedinAs(account), post.externalId);
      else await deletePublishedPost(await metaPageOf(account), post);
      await prisma.marketingPost.delete({ where: { id: post.id } });
      await note(brandId, 'post_deleted', `Deleted from ${PLATFORM_LABEL[post.platform] ?? post.platform}: “${truncate(post.text, 70)}”`, 'warn');
      return { ok: true };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Remove a published post from this list only (it stays on the network). */
  app.post<{ Params: { id: string } }>('/api/marketing/posts/:id/forget', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      await prisma.marketingPost.deleteMany({ where: { id: request.params.id, brandId } });
      return { ok: true };
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** Publish one approved post now. */
  app.post<{ Params: { id: string } }>('/api/marketing/posts/:id/publish', async (request, reply) => {
    try {
      const brandId = await brandOf(request);
      const post = await prisma.marketingPost.findFirst({ where: { id: request.params.id, brandId } });
      if (!post) throw new Refused('Post not found');
      if (post.status !== 'APPROVED' && post.status !== 'FAILED') throw new Refused('Approve the post first');
      return serializePost(await publishOne(post, true));
    } catch (error) {
      return fail(reply, error);
    }
  });
}

const PLATFORM_LABEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', linkedin_page: 'the LinkedIn company page' };

/**
 * Publish one post from its own account and record the outcome. An account that is switched off,
 * paused, at its daily limit or still in its pause between actions does not publish: by hand that is
 * an error, on schedule the post stays approved and goes out once the account may post again.
 */
async function publishOne(post: MarketingPost, byHand = false): Promise<MarketingPost> {
  let account;
  try {
    account = await accountFor(post.brandId, accountPlatform(post.platform), post.accountId);
    if (byHand) await assertAllowed(account);
    else {
      const reason = await blockedReason(account);
      if (reason) {
        // Waits; the reason shows on the post (written once, not every minute).
        return post.error === `Waiting: ${reason}` ? post : prisma.marketingPost.update({ where: { id: post.id }, data: { error: `Waiting: ${reason}` } });
      }
    }
  } catch (error) {
    if (byHand || !(error instanceof AccountBlocked)) throw error;
    const waiting = `Waiting: ${error.message}`;
    return post.error === waiting ? post : prisma.marketingPost.update({ where: { id: post.id }, data: { error: waiting } });
  }
  try {
    let externalId: string;
    if (post.platform === 'linkedin' || post.platform === 'linkedin_page') {
      const brand = await getBrand(post.brandId);
      externalId = await publishLinkedInPost(await linkedinAs(account), post, brand.name);
    } else {
      externalId = await publishPost(await metaPageOf(account), post);
    }
    await recordAction(account);
    const saved = await prisma.marketingPost.update({ where: { id: post.id }, data: { status: 'PUBLISHED', accountId: account.id, externalId, publishedAt: new Date(), error: null } });
    await note(post.brandId, 'post_published', `Published on ${PLATFORM_LABEL[post.platform] ?? post.platform} as ${account.name}: “${truncate(post.text, 70)}”`, 'success');
    return saved;
  } catch (error) {
    const message = errorMessage(error).slice(0, 1000);
    const paused = await reportFailure(account, error);
    await note(post.brandId, 'post_failed', `Could not publish on ${post.platform} as ${account.name}: ${message}${paused ? ' · the account is paused' : ''}`, 'error');
    return prisma.marketingPost.update({ where: { id: post.id }, data: { status: 'FAILED', error: message } });
  }
}

/**
 * Publishes approved posts whose time has come, once a minute. Only posts the operator approved are
 * touched; a failed post stays FAILED until the operator retries it.
 */
export function startPostScheduler(): () => void {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      // Posts waiting on their account stay due, so more than one minute's worth is read each time.
      const due = await prisma.marketingPost.findMany({ where: { status: 'APPROVED', scheduledFor: { lte: new Date() } }, orderBy: { scheduledFor: 'asc' }, take: 50 });
      for (const post of due) await publishOne(post);
    } catch (error) {
      logger.warn({ err: errorMessage(error) }, 'post scheduler failed');
    } finally {
      busy = false;
    }
  }, 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
