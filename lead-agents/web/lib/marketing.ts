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
  /** META_APP_ID / META_APP_SECRET are set: "Continue with Facebook" works. */
  appConfigured: boolean;
  redirectUrl: string;
  scopesWanted: string[];
  connectedVia: 'oauth' | 'manual' | null;
  connectedName: string | null;
  connectedAt: string | null;
  tokenExpiresAt: string | null;
  pages: MetaPage[];
  adAccounts: MetaAdAccount[];
}

/** Fills what an API from before "Continue with Facebook" does not send, so the page never breaks on it. */
function withMetaDefaults(s: MetaSettings): MetaSettings {
  return {
    ...s,
    appConfigured: s.appConfigured ?? false,
    redirectUrl: s.redirectUrl ?? 'http://localhost:4000/api/marketing/meta/callback',
    scopesWanted: Array.isArray(s.scopesWanted) ? s.scopesWanted : [],
    connectedVia: s.connectedVia ?? (s.hasToken ? 'manual' : null),
    connectedName: s.connectedName ?? null,
    connectedAt: s.connectedAt ?? null,
    tokenExpiresAt: s.tokenExpiresAt ?? null,
    pages: Array.isArray(s.pages) ? s.pages : [],
    adAccounts: Array.isArray(s.adAccounts) ? s.adAccounts : [],
  };
}

export interface MetaPage {
  id: string;
  name: string;
  instagramUserId: string | null;
  instagramUsername: string | null;
}

export interface MetaAdAccount {
  id: string;
  name: string;
  currency: string;
  active: boolean;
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
  platform: 'facebook' | 'instagram' | 'linkedin' | 'email';
  /** The brand's account it came to; replies go out from it. */
  accountId?: string | null;
  /** Email: the brand mailbox it came to. */
  mailboxId?: string | null;
  fromEmail?: string | null;
  subject?: string | null;
  kind: 'comment' | 'message' | 'email';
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
  likedAt?: string | null;
  hiddenAt?: string | null;
  removedAt?: string | null;
}

/** A brand mailbox whose inbox is read. */
export interface InboxMailbox {
  id: string;
  label: string;
  fromEmail: string;
}

export type CommentAction = 'like' | 'hide' | 'unhide' | 'delete';

export interface SyncResult {
  fetched: number;
  added: number;
  drafted: number;
  problems: string[];
}

export interface MarketingPost {
  id: string;
  platform: PostPlatform;
  /** The account it goes out from; null = the brand's default for the platform. */
  accountId?: string | null;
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

/** One of the brand's own social accounts (a Page, an Instagram account, a LinkedIn page or profile). */
export interface SocialAccount {
  id: string;
  platform: PostPlatform;
  externalId: string;
  name: string;
  enabled: boolean;
  available: boolean;
  health: 'ok' | 'paused';
  healthReason: string | null;
  pausedAt: string | null;
  dailyLimit: number;
  minGapMinutes: number;
  usedToday: number;
  lastActionAt: string | null;
  nextActionAt: string | null;
}

const q = (brandId: string) => `brandId=${encodeURIComponent(brandId)}`;

export const marketing = {
  meta: (brandId: string) => api<MetaSettings>(`/api/marketing/meta?${q(brandId)}`).then(withMetaDefaults),
  saveMeta: (brandId: string, body: Partial<{ adAccountId: string; pageId: string; accessToken: string; apiVersion: string }>) =>
    api<MetaSettings>(`/api/marketing/meta?${q(brandId)}`, { method: 'PUT', body: JSON.stringify(body) }).then(withMetaDefaults),
  connectMeta: (brandId: string) => post<{ url: string }>(`/api/marketing/meta/connect?${q(brandId)}`, {}),
  disconnectMeta: (brandId: string) => api<MetaSettings>(`/api/marketing/meta?${q(brandId)}`, { method: 'DELETE' }).then(withMetaDefaults),
  testMeta: (brandId: string) =>
    post<{ ok: boolean; message: string; settings: MetaSettings }>(`/api/marketing/meta/test?${q(brandId)}`, {}).then((r) => ({ ...r, settings: withMetaDefaults(r.settings) })),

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

  accounts: (brandId: string) => api<{ accounts: SocialAccount[] }>(`/api/social/accounts?${q(brandId)}`),
  updateAccount: (brandId: string, id: string, body: Partial<Pick<SocialAccount, 'enabled' | 'dailyLimit' | 'minGapMinutes'>>) =>
    patch<SocialAccount>(`/api/social/accounts/${id}?${q(brandId)}`, body),
  resumeAccount: (brandId: string, id: string) => post<SocialAccount>(`/api/social/accounts/${id}/resume?${q(brandId)}`, {}),

  linkedin: (brandId: string) => api<LinkedInSettings>(`/api/social/linkedin?${q(brandId)}`),
  connectLinkedIn: (brandId: string) => post<{ url: string }>(`/api/social/linkedin/connect?${q(brandId)}`, {}),
  pickLinkedInPage: (brandId: string, organizationUrn: string) =>
    api<LinkedInSettings>(`/api/social/linkedin?${q(brandId)}`, { method: 'PUT', body: JSON.stringify({ organizationUrn }) }),
  disconnectLinkedIn: (brandId: string) => api<LinkedInSettings>(`/api/social/linkedin?${q(brandId)}`, { method: 'DELETE' }),

  inbox: (brandId: string, status: 'open' | 'SENT' | 'IGNORED' | 'all' = 'open') =>
    api<{ items: InboxItem[]; open: number; leads: number; syncMinutes: number; mailboxes: InboxMailbox[] }>(`/api/social/inbox?${q(brandId)}&status=${status}`),
  syncInbox: (brandId: string) => post<SyncResult>(`/api/social/inbox/sync?${q(brandId)}`, {}),
  updateInboxItem: (brandId: string, id: string, body: { replyText?: string; status?: 'IGNORED' | 'DRAFTED' }) => patch<InboxItem>(`/api/social/inbox/${id}?${q(brandId)}`, body),
  commentAction: (brandId: string, id: string, action: CommentAction) => post<InboxItem>(`/api/social/inbox/${id}/action?${q(brandId)}`, { action }),
  /** Deletes a published post from Facebook or LinkedIn, then from the list. */
  unpublishPost: (brandId: string, id: string) => post<{ ok: true }>(`/api/marketing/posts/${id}/unpublish?${q(brandId)}`, {}),
  /** Removes a published post from the list only; it stays on the network. */
  forgetPost: (brandId: string, id: string) => post<{ ok: true }>(`/api/marketing/posts/${id}/forget?${q(brandId)}`, {}),
  redraft: (brandId: string, id: string) => post<InboxItem>(`/api/social/inbox/${id}/redraft?${q(brandId)}`, {}),
  sendReply: (brandId: string, id: string, replyText: string) => post<InboxItem>(`/api/social/inbox/${id}/send?${q(brandId)}`, { replyText }),
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
