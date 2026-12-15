'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CircleAlert, Megaphone, PlugZap } from 'lucide-react';
import { errorText, marketing, type GoalOption, type MarketingCampaign, type MarketingPost, type MetaSettings } from '@/lib/marketing';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Skeleton } from '../ui/skeleton';
import { Campaigns } from './Campaigns';
import { ContentCalendar } from './ContentCalendar';
import { MetaConnection } from './MetaConnection';

type Tab = 'campaigns' | 'content' | 'connection';

const TABS: { key: Tab; label: string; icon: typeof Megaphone }[] = [
  { key: 'campaigns', label: 'Ad campaigns', icon: Megaphone },
  { key: 'content', label: 'Content calendar', icon: CalendarDays },
  { key: 'connection', label: 'Meta connection', icon: PlugZap },
];

/** AI marketing for one brand: Facebook + Instagram ad campaigns, organic posts and the Meta connection. */
export function Marketing({ brandId, websiteUrl }: { brandId: string; websiteUrl: string }) {
  const [tab, setTab] = useState<Tab>('campaigns');
  const [meta, setMeta] = useState<MetaSettings | null>(null);
  const [campaigns, setCampaigns] = useState<MarketingCampaign[] | null>(null);
  const [goals, setGoals] = useState<GoalOption[]>([]);
  const [ctaTypes, setCtaTypes] = useState<string[]>([]);
  const [posts, setPosts] = useState<MarketingPost[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [m, c, p] = await Promise.all([marketing.meta(brandId), marketing.campaigns(brandId), marketing.posts(brandId)]);
      setMeta(m);
      setCampaigns(c.campaigns);
      setGoals(c.goals);
      setCtaTypes(c.ctaTypes);
      setPosts(p.posts);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [brandId]);

  useEffect(() => {
    void load();
  }, [load]);

  const upsertCampaign = (c: MarketingCampaign) => setCampaigns((list) => (list?.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? c : x)) : [c, ...(list ?? [])]));
  const upsertPost = (p: MarketingPost) => setPosts((list) => list.map((x) => (x.id === p.id ? p : x)));

  if (error && !campaigns) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-[13px] text-red-700">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="flex-1">Could not load marketing: {error}</div>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-muted p-1 ring-1 ring-inset ring-border" role="tablist" aria-label="Marketing">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition-colors',
                tab === t.key ? 'bg-card text-foreground shadow-card ring-1 ring-border' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <t.icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          ))}
        </div>
        {meta && !meta.connected && tab !== 'connection' && (
          <button type="button" onClick={() => setTab('connection')} className="text-[13px] text-amber-600 hover:underline">
            Meta is not connected yet: the AI can plan and write, launching needs the connection
          </button>
        )}
      </div>

      {!campaigns || !meta ? (
        <div className="space-y-3">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          {tab === 'campaigns' && (
            <Campaigns
              brandId={brandId}
              websiteUrl={websiteUrl}
              meta={meta}
              campaigns={campaigns}
              goals={goals}
              ctaTypes={ctaTypes}
              onChange={upsertCampaign}
              onRemove={(id) => setCampaigns((list) => list?.filter((c) => c.id !== id) ?? null)}
              onOpenConnection={() => setTab('connection')}
            />
          )}
          {tab === 'content' && (
            <ContentCalendar brandId={brandId} meta={meta} posts={posts} onPosts={setPosts} onPost={upsertPost} onRemove={(id) => setPosts((list) => list.filter((p) => p.id !== id))} />
          )}
          {tab === 'connection' && <MetaConnection brandId={brandId} settings={meta} onChange={setMeta} />}
        </>
      )}
    </div>
  );
}
