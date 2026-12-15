'use client';

import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Briefcase, Building2, Code2, Folder, GraduationCap, HeartPulse, Megaphone, Plane, Ship, ShoppingBag, type LucideIcon } from 'lucide-react';
import { api } from './api';
import type { BrandSummary, Workspaces } from './types';

/**
 * Brand colours: one mid-tone per brand for its mark and dot (dark initial on it reads at 4.5:1 or more).
 * `text` uses light-dark(): a deep tone on the white theme, a light tone on the dark theme.
 */
export const BRAND_COLORS: Record<string, { mark: string; soft: string; text: string }> = {
  emerald: { mark: '#6ad86c', soft: 'rgba(106,216,108,0.12)', text: 'light-dark(#126b33, #a0eb9d)' },
  sky: { mark: '#5ab4dc', soft: 'rgba(90,180,220,0.13)', text: 'light-dark(#0b6690, #86c9e8)' },
  violet: { mark: '#a98bf2', soft: 'rgba(169,139,242,0.14)', text: 'light-dark(#5b3cc4, #c4b1f7)' },
  amber: { mark: '#efb041', soft: 'rgba(239,176,65,0.13)', text: 'light-dark(#8a5300, #f3c46f)' },
  rose: { mark: '#ee8199', soft: 'rgba(238,129,153,0.13)', text: 'light-dark(#b02a4b, #f4a7b8)' },
  teal: { mark: '#4fc7b4', soft: 'rgba(79,199,180,0.13)', text: 'light-dark(#0f7466, #86dccd)' },
  indigo: { mark: '#8b9cf4', soft: 'rgba(139,156,244,0.14)', text: 'light-dark(#3a4bc0, #b1bdf8)' },
  orange: { mark: '#f0905a', soft: 'rgba(240,144,90,0.13)', text: 'light-dark(#a84a14, #f5b187)' },
};

export const COLOR_KEYS = Object.keys(BRAND_COLORS);

export function brandColor(key: string | null | undefined) {
  return BRAND_COLORS[key ?? ''] ?? BRAND_COLORS.emerald!;
}

export const CATEGORY_ICONS: Record<string, LucideIcon> = {
  'book-open': BookOpen,
  code: Code2,
  plane: Plane,
  ship: Ship,
  briefcase: Briefcase,
  'graduation-cap': GraduationCap,
  building: Building2,
  'heart-pulse': HeartPulse,
  'shopping-bag': ShoppingBag,
  megaphone: Megaphone,
  folder: Folder,
};

export function categoryIcon(key: string | null | undefined): LucideIcon {
  return CATEGORY_ICONS[key ?? ''] ?? Folder;
}

export const ENGINE_LABEL = { papers: 'Research papers', web: 'Web search' } as const;

const STORAGE_KEY = 'lead-agents:brand';

/** Every category and brand, and which brand the dashboard shows (kept across reloads). */
export function useWorkspaces() {
  const [data, setData] = useState<Workspaces | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [brandId, setBrandIdState] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await api<Workspaces>('/api/workspaces');
      setData(next);
      setError(null);
      const all = next.categories.flatMap((c) => c.brands);
      setBrandIdState((current) => {
        const wanted = current ?? (typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null);
        return all.some((b) => b.id === wanted) ? wanted : (all[0]?.id ?? null);
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setBrandId = useCallback((id: string) => {
    setBrandIdState(id);
    window.localStorage.setItem(STORAGE_KEY, id);
  }, []);

  const brands: BrandSummary[] = data?.categories.flatMap((c) => c.brands) ?? [];
  const brand = brands.find((b) => b.id === brandId) ?? null;
  const category = data?.categories.find((c) => c.id === brand?.categoryId) ?? null;
  return { data, error, brands, brand, category, brandId, setBrandId, refresh };
}
