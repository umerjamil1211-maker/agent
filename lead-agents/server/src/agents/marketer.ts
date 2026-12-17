import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { instructionsBlock } from '../lib/instructions.js';
import { CTA_TYPES, GOALS, type Goal, type Insights } from '../lib/meta.js';
import { parseStructured } from '../lib/llm.js';
import { anyCountryName } from '../lib/regions.js';
import { truncate } from '../lib/util.js';
import { brandBrief } from './web-hunter.js';

/**
 * The AI marketer: plans Facebook / Instagram campaigns, writes the ad variants and the weekly
 * content calendar, and reads campaign results. It only drafts: the operator approves every
 * campaign, ad and post before anything is published or money is spent (see lib/meta.ts).
 */

const RULES = `Write like a sharp performance marketer for this exact business. Rules:
- Only claims the brief supports: no invented prices, discounts, awards, statistics, client names or guarantees.
- Plain, concrete language a busy person reads in two seconds. No hype words ("revolutionary", "game-changer", "unlock"), no clickbait, at most one emoji per text and only where natural.
- Respect Meta's ad policies: never address personal attributes ("Are you sick?", "Struggling with debt?"), no before/after promises.
- Write in the language of the target market when it is clearly not English; otherwise English.`;

const AdSchema = z.object({
  headline: z.string(),
  primaryText: z.string(),
  description: z.string(),
  cta: z.enum(CTA_TYPES),
  imageBrief: z.string(),
});

const CampaignSchema = z.object({
  name: z.string(),
  summary: z.string(),
  audience: z.string(),
  angle: z.string(),
  interests: z.array(z.string()),
  ageMin: z.number(),
  ageMax: z.number(),
  schedule: z.string(),
  tips: z.array(z.string()),
  ads: z.array(AdSchema),
});

export type DraftAd = z.infer<typeof AdSchema>;

export interface CampaignRequest {
  goal: Goal;
  dailyBudget: number;
  currency: string;
  days: number;
  countries: string[];
  landingUrl: string;
  brief: string;
}

export interface CampaignDraft {
  name: string;
  strategy: { summary: string; audience: string; angle: string; schedule: string; tips: string[] };
  interests: { name: string }[];
  ageMin: number;
  ageMax: number;
  ads: DraftAd[];
}

function system(brand: BrandInfo, task: string): string {
  return `${task}\n\n${RULES}\n\n${brandBrief(brand)}${instructionsBlock(brand, 'writer')}`;
}

function marketLine(countries: string[]): string {
  return countries.length ? countries.map((c) => anyCountryName(c) ?? c).join(', ') : 'worldwide';
}

/** Plan a whole campaign: audience, angle, interests and four ad variants. */
export async function planCampaign(brand: BrandInfo, req: CampaignRequest): Promise<CampaignDraft> {
  const goal = GOALS[req.goal];
  const parsed = await parseStructured(CampaignSchema, 'campaign_plan', [
    {
      role: 'system',
      content: system(
        brand,
        `You plan a Facebook + Instagram ad campaign for the client below and write its ads. Return:
- name: short internal campaign name (goal, audience, month).
- summary: 2 sentences: what this campaign does and why it should work.
- audience: who exactly we target, one sentence.
- angle: the single message / hook that will make this audience act.
- interests: 4 to 8 Facebook interest keywords that exist in Meta's interest list (broad, real topics like "Real estate", "Small business", "Interior design"), never brand names of competitors.
- ageMin / ageMax: the age range that buys (18 to 65).
- schedule: one sentence on how to run the budget over the days (e.g. test all ads 3 days, then keep the best).
- tips: 2 to 4 short, practical tips for the landing page or the offer.
- ads: exactly 4 different variants for A/B testing, each a different angle (pain, benefit, proof, offer):
  headline max 40 characters; primaryText 90 to 280 characters, the first line must hook; description max 30 characters; cta the best call-to-action type; imageBrief: what the image should show (scene, text overlay of max 5 words, colours), for a designer.`,
      ),
    },
    {
      role: 'user',
      content: `Goal: ${goal.label} (${goal.hint}).
Daily budget: ${req.dailyBudget} ${req.currency} for ${req.days} days.
Markets: ${marketLine(req.countries)}.
Landing page: ${req.landingUrl}
What the team wants: ${req.brief || '(nothing extra: decide from the client profile)'}`,
    },
  ]);
  return cleanCampaign(parsed);
}

export function cleanAd(ad: DraftAd): DraftAd {
  return {
    headline: truncate(ad.headline.trim(), 60),
    primaryText: truncate(ad.primaryText.trim(), 600),
    description: truncate(ad.description.trim(), 60),
    cta: ad.cta,
    imageBrief: truncate(ad.imageBrief.trim(), 400),
  };
}

export function cleanCampaign(p: z.infer<typeof CampaignSchema>): CampaignDraft {
  const ageMin = Math.max(18, Math.min(65, Math.round(p.ageMin) || 18));
  const ageMax = Math.max(ageMin, Math.min(65, Math.round(p.ageMax) || 65));
  const interests = [...new Set(p.interests.map((i) => i.trim()).filter((i) => i.length >= 2 && i.length <= 60))].slice(0, 8).map((name) => ({ name }));
  return {
    name: truncate(p.name.trim() || 'New campaign', 90),
    strategy: {
      summary: truncate(p.summary.trim(), 500),
      audience: truncate(p.audience.trim(), 300),
      angle: truncate(p.angle.trim(), 300),
      schedule: truncate(p.schedule.trim(), 300),
      tips: p.tips.map((t) => truncate(t.trim(), 200)).filter(Boolean).slice(0, 4),
    },
    interests,
    ageMin,
    ageMax,
    ads: p.ads.filter((a) => a.headline.trim() && a.primaryText.trim()).slice(0, 6).map(cleanAd),
  };
}

const MoreAdsSchema = z.object({ ads: z.array(AdSchema) });

/** More ad variants for a campaign, different from the ones it has. */
export async function moreAds(brand: BrandInfo, campaign: { name: string; goal: string; landingUrl: string; strategy: unknown }, existing: { headline: string }[], count = 3): Promise<DraftAd[]> {
  const parsed = await parseStructured(MoreAdsSchema, 'more_ads', [
    {
      role: 'system',
      content: system(
        brand,
        `Write ${count} NEW Facebook / Instagram ad variants for the campaign below, each a different angle from the existing ads. headline max 40 characters; primaryText 90 to 280 characters with a hook first line; description max 30 characters; cta the best call-to-action type; imageBrief for a designer.`,
      ),
    },
    {
      role: 'user',
      content: `Campaign: ${campaign.name} (goal: ${campaign.goal}, landing page ${campaign.landingUrl})
Plan: ${JSON.stringify(campaign.strategy)}
Existing headlines (do not repeat): ${existing.map((a) => `"${a.headline}"`).join(', ') || 'none'}`,
    },
  ]);
  return parsed.ads.filter((a) => a.headline.trim() && a.primaryText.trim()).slice(0, count).map(cleanAd);
}

/** Where a content-calendar post can go: LinkedIn as the connected member, or as the company page. */
export const POST_PLATFORMS = ['facebook', 'instagram', 'linkedin', 'linkedin_page'] as const;
export type PostPlatform = (typeof POST_PLATFORMS)[number];

const PLATFORM_NAMES: Record<PostPlatform, string> = {
  facebook: 'facebook (the Facebook Page)',
  instagram: 'instagram',
  linkedin: 'linkedin (the founder / team member’s own LinkedIn profile, first person)',
  linkedin_page: 'linkedin_page (the company’s LinkedIn page)',
};

const PostsSchema = z.object({
  posts: z.array(z.object({ day: z.number(), time: z.string(), platform: z.enum(POST_PLATFORMS), text: z.string(), imageBrief: z.string() })),
});

export interface DraftPost {
  platform: PostPlatform;
  text: string;
  imageBrief: string;
  scheduledFor: Date;
}

/** A content calendar: one or two organic posts a day for the next `days` days. */
export async function contentPlan(brand: BrandInfo, days: number, focus: string, platforms: PostPlatform[], from = new Date()): Promise<DraftPost[]> {
  const parsed = await parseStructured(PostsSchema, 'content_plan', [
    {
      role: 'system',
      content: system(
        brand,
        `You write the client's organic social media calendar for the next ${days} days on: ${platforms.map((p) => PLATFORM_NAMES[p]).join('; ')}. One post per platform per day at most. Mix: useful tips, behind the scenes, customer problems you solve, social proof the brief supports, and a soft offer at most every third post. For each post: day (1 = first day), time ("HH:MM", 24h, when this audience scrolls), platform (one of: ${platforms.join(', ')}), text (Facebook 300 to 900 characters; Instagram 150 to 600 characters ending with 3 to 6 relevant hashtags; LinkedIn 600 to 1300 characters, professional, a strong first line, short paragraphs, a lesson or insight from the business's work, ending with a question and 2 to 3 hashtags; the personal profile writes as "I", the company page as "we"), imageBrief (what the picture shows, for a designer).`,
      ),
    },
    { role: 'user', content: `Focus for this period: ${focus || '(none: choose from the client profile)'}` },
  ]);
  return cleanPosts(parsed.posts, days, platforms, from);
}

export function cleanPosts(posts: z.infer<typeof PostsSchema>['posts'], days: number, platforms: string[], from: Date): DraftPost[] {
  const start = new Date(from);
  start.setHours(0, 0, 0, 0);
  return posts
    .filter((p) => platforms.includes(p.platform) && p.text.trim())
    .map((p) => {
      const day = Math.max(1, Math.min(days, Math.round(p.day) || 1));
      const [h, m] = (p.time.match(/^(\d{1,2}):(\d{2})/)?.slice(1) ?? ['10', '00']).map(Number);
      const when = new Date(start.getTime() + day * 24 * 60 * 60 * 1000);
      when.setHours(Math.min(23, h ?? 10), Math.min(59, m ?? 0), 0, 0);
      return { platform: p.platform, text: truncate(p.text.trim(), 2900), imageBrief: truncate(p.imageBrief.trim(), 400), scheduledFor: when };
    })
    .slice(0, days * platforms.length);
}

const AdviceSchema = z.object({ advice: z.string() });

/** Read a campaign's results and say what to do next. */
export async function adviseOnResults(brand: BrandInfo, campaign: { name: string; goal: string; dailyBudget: number; days: number }, insights: Insights, currency: string): Promise<string> {
  const parsed = await parseStructured(AdviceSchema, 'campaign_advice', [
    {
      role: 'system',
      content: system(
        brand,
        'You read a Facebook / Instagram campaign’s results and tell the owner what to do next, in 3 to 5 short bullet lines starting with "- ": what is working, what is not, and one concrete action (keep, pause, change the audience, change the ad, move budget). Use the numbers. If the campaign has too little data (under ~1000 impressions), say to wait and why.',
      ),
    },
    {
      role: 'user',
      content: `Campaign: ${campaign.name} (goal ${campaign.goal}, ${campaign.dailyBudget} ${currency}/day for ${campaign.days} days)
Results: spend ${insights.spend} ${currency}, impressions ${insights.impressions}, reach ${insights.reach}, clicks ${insights.clicks}, CTR ${insights.ctr.toFixed(2)}%, CPC ${insights.cpc.toFixed(2)} ${currency}, leads/contacts ${insights.leads}`,
    },
  ]);
  return truncate(parsed.advice.trim(), 1500);
}
