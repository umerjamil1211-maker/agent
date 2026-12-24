import { normalizeNetworks, type SocialNetwork } from './socials.js';
import { normalizeSourceLinks, wantsLinksOnly } from './source-links.js';
import type { Brand, Category } from '@prisma/client';
import { prisma } from './db.js';
import { config } from '../config.js';
import { DEFAULT_BRAND_ID } from './brand-context.js';
import { parseInstructions, type Instructions } from './instructions.js';
import { normalizeCountryCodes } from './regions.js';

export interface BrandService {
  key: string;
  name: string;
}

export type BrandEngine = 'papers' | 'web';

/** What the agents need to know about the brand they work for. */
export interface BrandInfo {
  id: string;
  name: string;
  websiteUrl: string;
  categoryId: string;
  categoryName: string;
  engine: BrandEngine;
  services: BrandService[];
  senderName: string;
  address: string | null;
  /** Logo on top of the brand's emails, or null for none. */
  logoUrl: string | null;
  /** Countries (ISO2) the team limited the brand's leads to; empty = no limit (the AI's markets apply). */
  countries: string[];
  /** Social networks the team picked for social media runs; empty = Instagram + Facebook. */
  socials: SocialNetwork[];
  /** Off: leads come only from the brand's social networks; no web lead hunt, website visits or open-web searches. */
  webSearch: boolean;
  /** Sites the team pointed the Lead scout at (a directory, a Facebook group ...); searched first in every web and social run. */
  sourceLinks: string[];
  /** Leads only from the source links: no AI-planned searches (the switch, or instructions saying "only on this link"). */
  linksOnly: boolean;
  /** What the team wrote for the agents' system prompts, the category's and the brand's own. */
  instructions: { category: Instructions; brand: Instructions };
  /** From the Source strategist's reading of the website, when it ran. */
  summary: string | null;
  idealCustomers: string[];
  buyingSignals: string[];
}

const FALLBACK_SERVICE: BrandService = { key: 'services', name: 'Our services' };

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'item'
  );
}

/** "Web design & SEO" -> "web_design_seo": a stable key for a service name. */
export function serviceKey(name: string): string {
  return slugify(name).replace(/-/g, '_').slice(0, 40) || 'service';
}

export function parseServices(value: unknown): BrandService[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: BrandService[] = [];
  for (const item of value) {
    const name = typeof item === 'string' ? item : typeof item === 'object' && item && 'name' in item ? String((item as { name: unknown }).name) : '';
    if (!name.trim()) continue;
    const key = typeof item === 'object' && item && 'key' in item && typeof (item as { key: unknown }).key === 'string' ? (item as { key: string }).key : serviceKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, name: name.trim().slice(0, 80) });
  }
  return out.slice(0, 12);
}

const cache = new Map<string, { at: number; info: BrandInfo }>();
const CACHE_MS = 30_000;

export function forgetBrand(id: string): void {
  cache.delete(id);
}

/** After a category changes: every brand reads it again. */
export function forgetAllBrands(): void {
  cache.clear();
}

function toInfo(brand: Brand & { category: Category }, profile: Record<string, unknown> | null): BrandInfo {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const services = parseServices(brand.services);
  return {
    id: brand.id,
    name: brand.name,
    websiteUrl: brand.websiteUrl,
    categoryId: brand.categoryId,
    categoryName: brand.category.name,
    engine: brand.engine === 'papers' ? 'papers' : 'web',
    services: services.length ? services : [FALLBACK_SERVICE],
    senderName: brand.senderName?.trim() || `The ${brand.name} team`,
    address: brand.address?.trim() || null,
    logoUrl: brand.logoUrl?.trim() || (brand.id === DEFAULT_BRAND_ID ? config.EMAIL_LOGO_URL || null : null),
    countries: normalizeCountryCodes(brand.countries),
    socials: normalizeNetworks(brand.socials),
    webSearch: brand.webSearch,
    sourceLinks: normalizeSourceLinks(brand.sourceLinks),
    linksOnly: wantsLinksOnly(normalizeSourceLinks(brand.sourceLinks), brand.linksOnly, [parseInstructions(brand.category.instructions), parseInstructions(brand.instructions)]),
    instructions: { category: parseInstructions(brand.category.instructions), brand: parseInstructions(brand.instructions) },
    summary: typeof profile?.summary === 'string' ? profile.summary : brand.description,
    idealCustomers: list(profile?.idealCustomers),
    buyingSignals: list(profile?.buyingSignals),
  };
}

export async function getBrand(id: string): Promise<BrandInfo> {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.info;
  const brand = await prisma.brand.findUnique({ where: { id }, include: { category: true } });
  if (!brand) throw new BrandNotFound(id);
  const strategy = await prisma.sourceStrategy.findUnique({ where: { id }, select: { profile: true } });
  const info = toInfo(brand, (strategy?.profile ?? null) as Record<string, unknown> | null);
  cache.set(id, { at: Date.now(), info });
  return info;
}

export class BrandNotFound extends Error {
  constructor(id: string) {
    super(`Brand not found: ${id}`);
  }
}

/** The brand of a request: the one asked for, else the first brand (the original publishing brand). */
export async function resolveBrandId(requested: unknown): Promise<string> {
  if (typeof requested === 'string' && requested) {
    const exists = await prisma.brand.count({ where: { id: requested } });
    if (!exists) throw new BrandNotFound(requested);
    return requested;
  }
  const first = await prisma.brand.findFirst({ orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], select: { id: true } });
  return first?.id ?? DEFAULT_BRAND_ID;
}
