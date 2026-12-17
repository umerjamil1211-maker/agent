'use client';

import { useMemo, useRef, useState } from 'react';
import { MapPin, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';

const MAX = 12;
const GULF = ['AE', 'SA', 'QA', 'KW', 'BH', 'OM'];
/** Shown first in the list: the markets the brands sell to most. */
const COMMON = [...GULF, 'PK', 'GB', 'US', 'CA', 'AU', 'DE', 'IN', 'EG', 'TR', 'SG'];
/** Codes the browser names but that are not countries a lead lives in. */
const NOT_COUNTRIES = /^(AA|AC|CP|DG|EA|EU|EZ|IC|QO|Q[M-Z]|TA|UN|X[A-Z]|ZZ)$/;

let all: { code: string; name: string }[] | null = null;

/** Every country, by ISO2 code, named in English by the browser. */
export function allCountries(): { code: string; name: string }[] {
  if (all) return all;
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const out: { code: string; name: string }[] = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (NOT_COUNTRIES.test(code)) continue;
      try {
        const name = names.of(code);
        if (name && name !== code) out.push({ code, name });
      } catch {
        // not a region
      }
    }
  }
  all = out.sort((x, y) => x.name.localeCompare(y.name));
  return all;
}

export function countryName(code: string): string {
  return allCountries().find((c) => c.code === code)?.name ?? code;
}

/**
 * Choose the countries a brand takes leads from. Empty means no limit: the agents look wherever
 * the AI finds the brand's market.
 */
export function CountryPicker({ value, onChange, id }: { value: string[]; onChange: (codes: string[]) => void; id?: string }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = allCountries().filter((c) => !value.includes(c.code));
    if (!q) return [...COMMON.map((code) => list.find((c) => c.code === code)).filter((c): c is { code: string; name: string } => Boolean(c)), ...list.filter((c) => !COMMON.includes(c.code))];
    return list.filter((c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q).sort((x, y) => Number(!x.name.toLowerCase().startsWith(q)) - Number(!y.name.toLowerCase().startsWith(q)));
  }, [query, value]);

  const full = value.length >= MAX;
  const add = (code: string) => {
    if (value.includes(code) || full) return;
    onChange([...value, code]);
    setQuery('');
    setActive(0);
    input.current?.focus();
  };
  const remove = (code: string) => onChange(value.filter((c) => c !== code));
  const gulfMissing = GULF.filter((c) => !value.includes(c));

  return (
    <div className="space-y-2">
      <div
        className={cn(
          'flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring',
        )}
        onClick={() => input.current?.focus()}
      >
        <MapPin className="ml-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        {value.map((code) => (
          <span key={code} className="inline-flex h-6 items-center gap-1 rounded-full bg-secondary pl-2.5 pr-1 text-xs">
            {countryName(code)}
            <button type="button" onClick={() => remove(code)} className="grid h-4 w-4 place-items-center rounded-full hover:bg-accent" aria-label={`Remove ${countryName(code)}`}>
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <div className="min-w-[8rem] flex-1">
          <input
            ref={input}
            id={id}
            role="combobox"
            aria-expanded={open && !full}
            aria-controls={id ? `${id}-list` : undefined}
            aria-autocomplete="list"
            value={query}
            disabled={full}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setOpen(true);
                setActive((i) => Math.min(i + 1, matches.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                if (open && matches[active]) {
                  e.preventDefault();
                  add(matches[active].code);
                }
              } else if (e.key === 'Backspace' && !query && value.length) {
                remove(value[value.length - 1]!);
              } else if (e.key === 'Escape') {
                setOpen(false);
              }
            }}
            placeholder={full ? `Up to ${MAX} countries` : value.length ? 'Add another country' : 'Any country: type to limit, e.g. United Arab Emirates'}
            className="h-6 w-full bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
      </div>
      {open && !full && matches.length > 0 && (
        <ul
          id={id ? `${id}-list` : undefined}
          role="listbox"
          className="max-h-48 overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-popover-foreground shadow-sm"
        >
          {matches.slice(0, 60).map((c, i) => (
            <li
              key={c.code}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                add(c.code);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-[13px]', i === active && 'bg-accent text-accent-foreground')}
            >
              {c.name}
              <span className="text-xs text-muted-foreground">{c.code}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{value.length ? `Agents only take leads in ${value.length === 1 ? 'this country' : `these ${value.length} countries`}.` : 'No limit: agents look wherever the AI finds the brand’s market.'}</span>
        {gulfMissing.length > 0 && !full && (
          <button type="button" className="inline-flex items-center gap-0.5 font-medium text-foreground hover:underline" onClick={() => onChange([...value, ...gulfMissing].slice(0, MAX))}>
            <Plus className="h-3 w-3" /> Gulf (GCC)
          </button>
        )}
        {value.length > 0 && (
          <button type="button" className="font-medium text-foreground hover:underline" onClick={() => onChange([])}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
