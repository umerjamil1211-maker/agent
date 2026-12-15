'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { BrandSummary } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Switch } from './ui/switch';

const DAYS = [
  { n: 1, short: 'Mon' },
  { n: 2, short: 'Tue' },
  { n: 3, short: 'Wed' },
  { n: 4, short: 'Thu' },
  { n: 5, short: 'Fri' },
  { n: 6, short: 'Sat' },
  { n: 0, short: 'Sun' },
];

export function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}:00 ${hour < 12 ? 'AM' : 'PM'}`;
}

/** "Weekdays at 9:00 AM", "Every day at 6:00 PM", "Mon, Thu at 9:00 AM". */
export function scheduleLabel(days: number[], hour: number): string {
  const set = new Set(days);
  const when =
    set.size === 7 ? 'Every day' : set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d)) ? 'Weekdays' : DAYS.filter((d) => set.has(d.n)).map((d) => d.short).join(', ');
  return `${when} at ${hourLabel(hour)}`;
}

function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return d.getTime() <= Date.now() + 60_000 ? 'within a minute' : `today at ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString([], { weekday: 'long' })} at ${time}`;
}

/**
 * Autopilot for one brand: its lead hunt starts by itself on the chosen days and hour. It finds,
 * qualifies and drafts; sending still needs a reviewer, so nothing goes out on its own.
 */
export function AutopilotDialog({
  brand,
  serverOffsetMinutes,
  open,
  onOpenChange,
  onSaved,
}: {
  brand: BrandSummary | null;
  serverOffsetMinutes?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [on, setOn] = useState(false);
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [hour, setHour] = useState(9);
  const [leads, setLeads] = useState('20');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !brand) return;
    setOn(brand.autopilot.on);
    setDays(brand.autopilot.days);
    setHour(brand.autopilot.hour);
    setLeads(String(brand.autopilot.leads));
  }, [open, brand]);

  if (!brand) return null;
  const count = Number(leads);
  const valid = !on || (days.length > 0 && Number.isInteger(count) && count >= 1 && count <= 100);
  const browserOffset = -new Date().getTimezoneOffset();
  const otherZone = serverOffsetMinutes !== undefined && serverOffsetMinutes !== browserOffset;
  const noPlan = brand.plan !== 'applied' && brand.engine === 'web';

  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/brands/${brand.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ autoRun: on, autoRunDays: days, autoRunHour: hour, autoRunLeads: Math.round(count) || brand.autopilot.leads }),
      });
      toast.success(on ? `${brand.name} runs by itself: ${scheduleLabel(days, hour).toLowerCase()}` : `Autopilot is off for ${brand.name}`);
      onSaved();
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Autopilot · {brand.name}</DialogTitle>
          <DialogDescription>
            Starts {brand.name}’s lead hunt by itself with its current plan. It finds, qualifies and drafts emails; nothing is sent until you approve it in the review
            queue.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <label className="flex items-center justify-between gap-3 rounded-lg px-3.5 py-3 ring-1 ring-inset ring-border">
            <span>
              <span className="block text-[13px] font-medium">Run on a schedule</span>
              <span className="block text-xs text-muted-foreground">
                {!on
                  ? 'Off: runs start only when you press Start'
                  : brand.autopilot.on && brand.autopilot.nextAt && days.length
                    ? `${scheduleLabel(days, hour)} · next run ${when(brand.autopilot.nextAt)}`
                    : days.length
                      ? `${scheduleLabel(days, hour)}, once you save`
                      : 'Choose the days below'}
              </span>
            </span>
            <Switch checked={on} onCheckedChange={setOn} aria-label="Run on a schedule" />
          </label>

          <fieldset disabled={!on} className={cn('space-y-5 transition-opacity', !on && 'opacity-50')}>
            <div className="space-y-2">
              <legend className="text-sm font-medium leading-none">Days</legend>
              <div className="flex flex-wrap gap-1.5">
                {DAYS.map((d) => {
                  const active = days.includes(d.n);
                  return (
                    <button
                      key={d.n}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDays((list) => (active ? list.filter((x) => x !== d.n) : [...list, d.n]))}
                      className={cn(
                        'h-8 min-w-[44px] rounded-md px-2.5 text-[12.5px] font-medium ring-1 ring-inset transition-colors',
                        active ? 'bg-brand-500 text-white ring-brand-500' : 'text-muted-foreground ring-border hover:text-foreground',
                      )}
                    >
                      {d.short}
                    </button>
                  );
                })}
              </div>
              {on && !days.length && <p className="text-xs text-amber-600 dark:text-amber-400">Choose at least one day.</p>}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="ap-hour">Start at</Label>
                <select
                  id="ap-hour"
                  value={hour}
                  onChange={(e) => setHour(Number(e.target.value))}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-[13px]"
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ap-leads">Qualified leads per run</Label>
                <Input id="ap-leads" type="number" min={1} max={100} value={leads} onChange={(e) => setLeads(e.target.value)} />
              </div>
            </div>
            {otherZone && <p className="text-xs text-muted-foreground">Times are the server’s clock, which is in a different time zone from this browser.</p>}
          </fieldset>

          {on && noPlan && (
            <p className="rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              {brand.name} has no lead plan in use yet, so a scheduled run cannot start. Apply one under Lead sources first.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={saving || !valid}>
            {saving && <Loader2 className="animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
