/** Social networks the Lead scout searches through the search engine (never fetched or logged into). */
export type SocialNetwork = 'instagram' | 'facebook' | 'x' | 'tiktok' | 'linkedin' | 'reddit';

export const SOCIAL_NETWORKS: SocialNetwork[] = ['instagram', 'facebook', 'x', 'tiktok', 'linkedin', 'reddit'];
/** Networks where businesses run a page of their own (LinkedIn company people have their own run; Reddit has no business pages). */
export const PAGE_NETWORKS: SocialNetwork[] = ['instagram', 'facebook', 'x', 'tiktok'];
/** Networks used when the brand picked none. */
export const DEFAULT_NETWORKS: SocialNetwork[] = ['instagram', 'facebook'];

export const NETWORK_LABEL: Record<SocialNetwork, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  x: 'X (Twitter)',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  reddit: 'Reddit',
};

export const NETWORK_DOMAIN: Record<SocialNetwork, string> = {
  instagram: 'instagram.com',
  facebook: 'facebook.com',
  x: 'x.com',
  tiktok: 'tiktok.com',
  linkedin: 'linkedin.com',
  reddit: 'reddit.com',
};

/** Known networks only, without repeats, in the standard order. */
export function normalizeNetworks(values: readonly unknown[] | null | undefined): SocialNetwork[] {
  const picked = new Set((values ?? []).map((v) => String(v).trim().toLowerCase()).map((v) => (v === 'twitter' ? 'x' : v)));
  return SOCIAL_NETWORKS.filter((n) => picked.has(n));
}
