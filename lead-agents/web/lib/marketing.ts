import { api, patch, post } from './api';

export interface MetaSettings {
  adAccountId: string | null;
  pageId: string | null;
  hasToken: boolean;
  apiVersion: string;
  configured: boolean;
  connected: boolean;
  accountName: string | null;
  currency: string | null;
  pageName: string | null;
  instagramUserId: string | null;
  instagramUsername: string | null;
  lastTestedAt: string | null;
  lastError: string | null;
}

export type AdStatus = 'DRAFT' | 'APPROVED' | 'REJECTED' | 'LIVE' | 'FAILED';
export type CampaignStatus = 'DRAFT' | 'CREATED' | 'ACTIVE' | 'PAUSED' | 'FAILED';

export interface MarketingAd {
  id: string;
  headline: string;
  primaryText: string;
  description: string;
  cta: string;
  imageBrief: string;
  imageUrl: string | null;
  status: AdStatus;
  metaAdId: string | null;
  error: string | null;
}

export interface CampaignInsights {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  ctr: number;
  cpc: number;
  leads: number;
}

export interface MarketingCampaign {
  id: string;
  name: string;
  goal: string;
  brief: string;
  status: CampaignStatus;
  dailyBudget: number;
  days: number;
  countries: string[];
  ageMin: number;
  ageMax: number;
  interests: { name: string; id?: string }[];
  landingUrl: string;
  strategy: { summary?: string; audience?: string; angle?: string; schedule?: string; tips?: string[] };
  metaCampaignId: string | null;
  insights: CampaignInsights | null;
  insightsAt: string | null;
  advice: string | null;
  error: string | null;
  launchedAt: string | null;
  createdAt: string;
  ads: MarketingAd[];
}

export interface GoalOption {
  key: string;
  label: string;
  hint: string;
}

export interface MarketingPost {
  id: string;
  platform: 'facebook' | 'instagram';
  text: string;
  imageBrief: string;
  imageUrl: string | null;
  link: string | null;
  scheduledFor: string | null;
  status: 'DRAFT' | 'APPROVED' | 'PUBLISHED' | 'FAILED';
  externalId: string | null;
  error: string | null;
  publishedAt: string | null;
}

const q = (brandId: string) => `brandId=${encodeURIComponent(brandId)}`;

export const marketing = {
  meta: (brandId: string) => api<MetaSettings>(`/api/marketing/meta?${q(brandId)}`),
  saveMeta: (brandId: string, body: Partial<{ adAccountId: string; pageId: string; accessToken: string; apiVersion: string }>) =>
    api<MetaSettings>(`/api/marketing/meta?${q(brandId)}`, { method: 'PUT', body: JSON.stringify(body) }),
  testMeta: (brandId: string) => post<{ ok: boolean; message: string; settings: MetaSettings }>(`/api/marketing/meta/test?${q(brandId)}`, {}),

  campaigns: (brandId: string) => api<{ campaigns: MarketingCampaign[]; goals: GoalOption[]; ctaTypes: string[] }>(`/api/marketing/campaigns?${q(brandId)}`),
  plan: (brandId: string, body: { goal: string; dailyBudget: number; days: number; countries: string[]; landingUrl: string; brief: string }) =>
    post<MarketingCampaign>(`/api/marketing/campaigns?${q(brandId)}`, body),
  updateCampaign: (brandId: string, id: string, body: Record<string, unknown>) => patch<MarketingCampaign>(`/api/marketing/campaigns/${id}?${q(brandId)}`, body),
  deleteCampaign: (brandId: string, id: string) => api<{ ok: true }>(`/api/marketing/campaigns/${id}?${q(brandId)}`, { method: 'DELETE' }),
  moreAds: (brandId: string, id: string) => post<MarketingCampaign>(`/api/marketing/campaigns/${id}/ads?${q(brandId)}`, {}),
  updateAd: (brandId: string, id: string, body: Partial<Omit<MarketingAd, 'id' | 'metaAdId' | 'error'>>) => patch<MarketingCampaign>(`/api/marketing/ads/${id}?${q(brandId)}`, body),
  createOnMeta: (brandId: string, id: string) => post<MarketingCampaign>(`/api/marketing/campaigns/${id}/create-on-meta?${q(brandId)}`, {}),
  goLive: (brandId: string, id: string) => post<MarketingCampaign>(`/api/marketing/campaigns/${id}/go-live?${q(brandId)}`, {}),
  pause: (brandId: string, id: string) => post<MarketingCampaign>(`/api/marketing/campaigns/${id}/pause?${q(brandId)}`, {}),
  insights: (brandId: string, id: string) => post<MarketingCampaign>(`/api/marketing/campaigns/${id}/insights?${q(brandId)}`, {}),

  posts: (brandId: string) => api<{ posts: MarketingPost[] }>(`/api/marketing/posts?${q(brandId)}`),
  generatePosts: (brandId: string, body: { days: number; focus: string; platforms: ('facebook' | 'instagram')[] }) =>
    post<{ posts: MarketingPost[] }>(`/api/marketing/posts/generate?${q(brandId)}`, body),
  updatePost: (brandId: string, id: string, body: Record<string, unknown>) => patch<MarketingPost>(`/api/marketing/posts/${id}?${q(brandId)}`, body),
  deletePost: (brandId: string, id: string) => api<{ ok: true }>(`/api/marketing/posts/${id}?${q(brandId)}`, { method: 'DELETE' }),
  publishPost: (brandId: string, id: string) => post<MarketingPost>(`/api/marketing/posts/${id}/publish?${q(brandId)}`, {}),
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
