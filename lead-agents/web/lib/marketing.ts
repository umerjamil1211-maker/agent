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

/** Where a post goes: LinkedIn as the connected member, or as the company page. */
export type PostPlatform = 'facebook' | 'instagram' | 'linkedin' | 'linkedin_page';

export const PLATFORM_LABEL: Record<PostPlatform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn profile',
  linkedin_page: 'LinkedIn page',
};

export interface LinkedInSettings {
  appConfigured: boolean;
  pagesEnabled: boolean;
  redirectUrl: string;
  scopesWanted: string[];
  connected: boolean;
  memberName: string | null;
  scopes: string[];
  organizations: { urn: string; name: string }[];
  organizationUrn: string | null;
  organizationName: string | null;
  expiresAt: string | null;
  connectedAt: string | null;
  lastError: string | null;
}

export type Intent = 'lead' | 'question' | 'complaint' | 'praise' | 'spam' | 'other';

export interface InboxItem {
  id: string;
  platform: 'facebook' | 'instagram' | 'linkedin';
  kind: 'comment' | 'message';
  authorName: string;
  text: string;
  context: string;
  receivedAt: string;
  intent: Intent | null;
  isLead: boolean;
  summary: string | null;
  replyText: string | null;
  status: 'NEW' | 'DRAFTED' | 'SENT' | 'IGNORED' | 'FAILED';
  error: string | null;
  sentAt: string | null;
  canReply: boolean;
}

export interface SyncResult {
  fetched: number;
  added: number;
  drafted: number;
  problems: string[];
}

export interface MarketingPost {
  id: string;
  platform: PostPlatform;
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
  generatePosts: (brandId: string, body: { days: number; focus: string; platforms: PostPlatform[] }) =>
    post<{ posts: MarketingPost[] }>(`/api/marketing/posts/generate?${q(brandId)}`, body),
  updatePost: (brandId: string, id: string, body: Record<string, unknown>) => patch<MarketingPost>(`/api/marketing/posts/${id}?${q(brandId)}`, body),
  deletePost: (brandId: string, id: string) => api<{ ok: true }>(`/api/marketing/posts/${id}?${q(brandId)}`, { method: 'DELETE' }),
  publishPost: (brandId: string, id: string) => post<MarketingPost>(`/api/marketing/posts/${id}/publish?${q(brandId)}`, {}),

  linkedin: (brandId: string) => api<LinkedInSettings>(`/api/social/linkedin?${q(brandId)}`),
  connectLinkedIn: (brandId: string) => post<{ url: string }>(`/api/social/linkedin/connect?${q(brandId)}`, {}),
  pickLinkedInPage: (brandId: string, organizationUrn: string) =>
    api<LinkedInSettings>(`/api/social/linkedin?${q(brandId)}`, { method: 'PUT', body: JSON.stringify({ organizationUrn }) }),
  disconnectLinkedIn: (brandId: string) => api<LinkedInSettings>(`/api/social/linkedin?${q(brandId)}`, { method: 'DELETE' }),

  inbox: (brandId: string, status: 'open' | 'SENT' | 'IGNORED' | 'all' = 'open') =>
    api<{ items: InboxItem[]; open: number; leads: number; syncMinutes: number }>(`/api/social/inbox?${q(brandId)}&status=${status}`),
  syncInbox: (brandId: string) => post<SyncResult>(`/api/social/inbox/sync?${q(brandId)}`, {}),
  updateInboxItem: (brandId: string, id: string, body: { replyText?: string; status?: 'IGNORED' | 'DRAFTED' }) => patch<InboxItem>(`/api/social/inbox/${id}?${q(brandId)}`, body),
  redraft: (brandId: string, id: string) => post<InboxItem>(`/api/social/inbox/${id}/redraft?${q(brandId)}`, {}),
  sendReply: (brandId: string, id: string, replyText: string) => post<InboxItem>(`/api/social/inbox/${id}/send?${q(brandId)}`, { replyText }),
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
