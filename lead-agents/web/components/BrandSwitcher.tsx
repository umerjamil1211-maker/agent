'use client';

import { Check, ChevronsUpDown, LayoutGrid, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { brandColor, categoryIcon, ENGINE_LABEL } from '@/lib/brands';
import type { BrandSummary, CategorySummary, LlmLoad, RunInfo } from '@/lib/types';
import { cn } from '@/lib/utils';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';

/** A brand's mark: its initial on its colour. */
export function BrandMark({ name, color, size = 'md', className }: { name: string; color: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const c = brandColor(color);
  const initial = name.trim().charAt(0).toUpperCase() || '?';
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-md font-semibold text-[#0f100f]',
        size === 'sm' && 'h-5 w-5 text-[11px]',
        size === 'md' && 'h-8 w-8 text-[13px]',
        size === 'lg' && 'h-10 w-10 rounded-lg text-[15px]',
        className,
      )}
      style={{ background: c.mark }}
    >
      {initial}
    </span>
  );
}

/** A pulsing dot for a brand whose agents are working now. */
export function LiveDot({ paused, className }: { paused?: boolean; className?: string }) {
  return (
    <span className={cn('relative flex h-2 w-2 shrink-0', className)} aria-hidden>
      {!paused && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-60" />}
      <span className={cn('relative inline-flex h-2 w-2 rounded-full', paused ? 'bg-amber-400' : 'bg-brand-400')} />
    </span>
  );
}

interface SwitcherProps {
  categories: CategorySummary[];
  brand: BrandSummary | null;
  category: CategorySummary | null;
  activeRuns: Record<string, RunInfo>;
  onSelect: (brandId: string) => void;
  onManage: () => void;
  onAddBrand: () => void;
}

/** The sidebar's brand picker: every category with its brands, and which of them are running. */
export function BrandSwitcher({ categories, brand, category, activeRuns, onSelect, onManage, onAddBrand }: SwitcherProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex h-[60px] w-full items-center gap-2.5 border-b border-sidebar-border px-4 text-left outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:bg-sidebar-accent"
        aria-label="Switch brand"
      >
        {brand ? <BrandMark name={brand.name} color={brand.color} /> : <span className="h-8 w-8 rounded-md bg-sidebar-accent" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{brand?.name ?? 'Loading…'}</span>
          <span className="block truncate text-[11px] text-sidebar-muted">{category?.name ?? ' '}</span>
        </span>
        <ChevronsUpDown className="h-4 w-4 shrink-0 text-sidebar-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="max-h-[70vh] w-[288px] overflow-y-auto p-1.5">
        {categories.map((c, i) => {
          const Icon = categoryIcon(c.icon);
          return (
            <div key={c.id} className={cn(i > 0 && 'mt-1.5')}>
              <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">
                <Icon className="h-3.5 w-3.5" />
                {c.name}
              </div>
              {c.brands.length === 0 && <div className="px-2 pb-1.5 text-xs text-muted-foreground/70">No brands yet</div>}
              {c.brands.map((b) => {
                const run = activeRuns[b.id];
                return (
                  <DropdownMenuItem key={b.id} onSelect={() => onSelect(b.id)} className="gap-2.5 py-1.5">
                    <BrandMark name={b.name} color={b.color} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px]">{b.name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {run ? `Running · ${run.stats?.qualified ?? 0}/${run.stats?.target || '–'} leads` : `${b.leads} leads · ${ENGINE_LABEL[b.engine]}`}
                      </span>
                    </span>
                    {run && <LiveDot paused={run.status === 'PAUSED' || run.paused} />}
                    {b.id === brand?.id && <Check className="h-4 w-4 text-primary" />}
                  </DropdownMenuItem>
                );
              })}
            </div>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onAddBrand} className="gap-2.5">
          <Plus className="h-4 w-4" /> Add a brand
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onManage} className="gap-2.5">
          <LayoutGrid className="h-4 w-4" /> Manage categories and brands
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Brands whose agents work right now, in any category: one click opens that brand. */
export function RunningBrands({ brands, activeRuns, currentId, onSelect }: { brands: BrandSummary[]; activeRuns: Record<string, RunInfo>; currentId: string | null; onSelect: (id: string) => void }) {
  const running = brands.filter((b) => activeRuns[b.id]);
  const load = useModelLoad(running.length > 0);
  if (!running.length) return null;
  return (
    <div className="px-3 pb-2">
      <div className="px-3 pb-1.5 text-[11px] font-medium text-sidebar-muted">Running now · {running.length}</div>
      <ul className="space-y-0.5">
        {running.map((b) => {
          const run = activeRuns[b.id]!;
          const target = run.stats?.target ?? 0;
          const done = Math.min(run.stats?.qualified ?? 0, target || Infinity);
          return (
            <li key={b.id}>
              <button
                type="button"
                onClick={() => onSelect(b.id)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-md px-3 py-1.5 text-left text-[12.5px] transition-colors',
                  b.id === currentId ? 'bg-sidebar-accent text-sidebar-foreground' : 'text-sidebar-muted hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
                )}
              >
                <LiveDot paused={run.status === 'PAUSED' || run.paused} />
                <span className="min-w-0 flex-1 truncate">{b.name}</span>
                <span className="tabular-nums text-[11px]">{target ? `${done}/${target}` : run.stats?.qualified ?? 0}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {load && <ModelLoad load={load} />}
    </div>
  );
}

/** The model's load, polled while any brand runs. */
function useModelLoad(active: boolean): LlmLoad | null {
  const [load, setLoad] = useState<LlmLoad | null>(null);
  useEffect(() => {
    if (!active) {
      setLoad(null);
      return;
    }
    let alive = true;
    const read = () => api<LlmLoad>('/api/llm').then((l) => alive && setLoad(l)).catch(() => undefined);
    void read();
    const t = setInterval(read, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [active]);
  return load;
}

/**
 * One line under the running brands: how many model calls are answering and how many wait their
 * turn. Every brand shares the model, so a long line explains a slow run.
 */
function ModelLoad({ load }: { load: LlmLoad }) {
  const busy = load.waiting > load.limit;
  const title = [
    `The model answers ${load.limit} calls at a time; brands take turns.`,
    load.repaired || load.failed ? `Broken replies: ${load.repaired} repaired, ${load.failed} given up.` : null,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="mt-1.5 px-3 text-[11px] tabular-nums text-sidebar-muted" title={title}>
      Model {load.active}/{load.limit} busy
      {load.waiting ? <span className={busy ? 'text-amber-300' : undefined}> · {load.waiting} waiting</span> : null}
    </div>
  );
}
