'use client';

import { useState } from 'react';
import { Check, ImageIcon, Loader2, Megaphone, Pause, Pencil, Play, Plus, RefreshCw, Rocket, Sparkles, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { relative } from '@/lib/format';
import { errorText, marketing, type GoalOption, type MarketingAd, type MarketingCampaign, type MetaSettings } from '@/lib/marketing';
import { cn } from '@/lib/utils';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';

const selectClass = 'h-9 w-full rounded-md border border-input bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring';

const STATUS: Record<MarketingCampaign['status'], { label: string; variant: 'muted' | 'info' | 'success' | 'warning' | 'danger' }> = {
  DRAFT: { label: 'Draft · needs approval', variant: 'muted' },
  CREATED: { label: 'On Meta · paused', variant: 'info' },
  ACTIVE: { label: 'Live', variant: 'success' },
  PAUSED: { label: 'Paused', variant: 'warning' },
  FAILED: { label: 'Failed', variant: 'danger' },
};

interface Props {
  brandId: string;
  websiteUrl: string;
  meta: MetaSettings | null;
  campaigns: MarketingCampaign[];
  goals: GoalOption[];
  ctaTypes: string[];
  onChange: (c: MarketingCampaign) => void;
  onRemove: (id: string) => void;
  onOpenConnection: () => void;
}

export function Campaigns({ brandId, websiteUrl, meta, campaigns, goals, ctaTypes, onChange, onRemove, onOpenConnection }: Props) {
  return (
    <div className="space-y-6">
      <NewCampaign brandId={brandId} websiteUrl={websiteUrl} goals={goals} currency={meta?.currency ?? 'USD'} onCreated={onChange} />
      {campaigns.length === 0 ? (
        <div className="rounded-xl border border-dashed px-6 py-10 text-center">
          <Megaphone className="mx-auto h-6 w-6 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium">No campaigns yet</p>
          <p className="mt-1 text-[13px] text-muted-foreground">Describe what you want above; the AI plans the audience and writes the ads for you to approve.</p>
        </div>
      ) : (
        campaigns.map((c) => (
          <CampaignCard
            key={c.id}
            brandId={brandId}
            campaign={c}
            meta={meta}
            goals={goals}
            ctaTypes={ctaTypes}
            onChange={onChange}
            onRemove={onRemove}
            onOpenConnection={onOpenConnection}
          />
        ))
      )}
    </div>
  );
}

function NewCampaign({ brandId, websiteUrl, goals, currency, onCreated }: { brandId: string; websiteUrl: string; goals: GoalOption[]; currency: string; onCreated: (c: MarketingCampaign) => void }) {
  const [goal, setGoal] = useState('leads');
  const [budget, setBudget] = useState('10');
  const [days, setDays] = useState('7');
  const [countries, setCountries] = useState('');
  const [landingUrl, setLandingUrl] = useState(websiteUrl);
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const hint = goals.find((g) => g.key === goal)?.hint;

  const plan = async () => {
    setBusy(true);
    try {
      const created = await marketing.plan(brandId, {
        goal,
        dailyBudget: Math.max(1, Math.round(Number(budget) || 1)),
        days: Math.max(1, Math.min(90, Math.round(Number(days) || 7))),
        countries: countries
          .split(/[,\s]+/)
          .map((c) => c.trim().toUpperCase())
          .filter((c) => /^[A-Z]{2}$/.test(c)),
        landingUrl: landingUrl.trim(),
        brief: brief.trim(),
      });
      onCreated(created);
      setBrief('');
      toast.success(`AI planned “${created.name}” with ${created.ads.length} ads: review and approve them below`);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-[15px]">
          <Sparkles className="h-4 w-4 text-brand-600" /> New campaign
        </CardTitle>
        <CardDescription>Tell the AI the goal and budget. It reads the brand profile, picks the audience and writes four ads to test.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="goal">Goal</Label>
            <select id="goal" className={selectClass} value={goal} onChange={(e) => setGoal(e.target.value)}>
              {goals.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.label}
                </option>
              ))}
            </select>
            {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="budget">Daily budget ({currency})</Label>
            <Input id="budget" type="number" min={1} value={budget} onChange={(e) => setBudget(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="days">Days</Label>
            <Input id="days" type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} />
            <p className="text-xs text-muted-foreground tabular-nums">Most it can spend: {Math.round((Number(budget) || 0) * (Number(days) || 0))} {currency}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="countries">Countries</Label>
            <Input id="countries" value={countries} onChange={(e) => setCountries(e.target.value)} placeholder="AE, SA, PK" />
            <p className="text-xs text-muted-foreground">2-letter codes, comma separated</p>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="landing">Landing page</Label>
          <Input id="landing" value={landingUrl} onChange={(e) => setLandingUrl(e.target.value)} placeholder="https://…" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="brief">What do you want? (optional)</Label>
          <Textarea id="brief" rows={2} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="e.g. Promote our website design package to restaurants opening new branches in Dubai" />
        </div>
        <Button onClick={plan} disabled={busy || !landingUrl.trim()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {busy ? 'AI is planning the campaign…' : 'Plan campaign with AI'}
        </Button>
      </CardContent>
    </Card>
  );
}

function CampaignCard({
  brandId,
  campaign: c,
  meta,
  goals,
  ctaTypes,
  onChange,
  onRemove,
  onOpenConnection,
}: Omit<Props, 'campaigns' | 'websiteUrl'> & { campaign: MarketingCampaign }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  const currency = meta?.currency ?? 'USD';
  const onMeta = Boolean(c.metaCampaignId);
  const approved = c.ads.filter((a) => a.status === 'APPROVED').length;
  const status = STATUS[c.status];

  const run = async (key: string, fn: () => Promise<MarketingCampaign>, done?: string) => {
    setBusy(key);
    try {
      onChange(await fn());
      if (done) toast.success(done);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('delete');
    try {
      await marketing.deleteCampaign(brandId, c.id);
      onRemove(c.id);
    } catch (error) {
      toast.error(errorText(error));
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-[15px]">{c.name}</CardTitle>
            <CardDescription className="mt-1 tabular-nums">
              {goals.find((g) => g.key === c.goal)?.label ?? c.goal} · {c.dailyBudget} {currency}/day × {c.days} days · {c.countries.join(', ') || 'worldwide'} · age {c.ageMin}–{c.ageMax}
            </CardDescription>
          </div>
          <Badge variant={status.variant}>{status.label}</Badge>
        </div>
        {c.error && <p className="rounded-md bg-red-50 px-3 py-2 text-[13px] text-red-700 ring-1 ring-inset ring-red-200">{c.error}</p>}
      </CardHeader>
      <CardContent className="space-y-5">
        {c.strategy.summary && (
          <div className="grid gap-3 text-[13px] leading-relaxed md:grid-cols-3">
            <Info title="Plan">{c.strategy.summary}</Info>
            <Info title="Audience">{c.strategy.audience}</Info>
            <Info title="Hook">{c.strategy.angle}</Info>
          </div>
        )}
        {(c.interests.length > 0 || (c.strategy.tips?.length ?? 0) > 0) && (
          <div className="space-y-2 text-[13px]">
            {c.interests.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">Interests:</span>
                {c.interests.map((i) => (
                  <span key={i.name} className="rounded-full bg-secondary px-2.5 py-0.5 text-xs">
                    {i.name}
                  </span>
                ))}
              </div>
            )}
            {c.strategy.tips && c.strategy.tips.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                {c.strategy.tips.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <h3 className="text-[13px] font-semibold">
              Ads <span className="font-normal text-muted-foreground">· {approved} approved of {c.ads.length}</span>
            </h3>
            {!onMeta && (
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => run('more', () => marketing.moreAds(brandId, c.id), 'Three more ads written')}>
                {busy === 'more' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} More ads
              </Button>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {c.ads.map((ad) => (
              <AdCard key={ad.id} brandId={brandId} ad={ad} locked={onMeta} ctaTypes={ctaTypes} onChange={onChange} />
            ))}
          </div>
        </div>

        {c.insights && <Results campaign={c} currency={currency} />}

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          {!onMeta && (
            <>
              {!meta?.connected ? (
                <Button variant="outline" onClick={onOpenConnection}>
                  Connect Meta to launch
                </Button>
              ) : (
                <Button
                  disabled={busy !== null || approved === 0}
                  title={approved === 0 ? 'Approve at least one ad with an image' : undefined}
                  onClick={() => run('create', () => marketing.createOnMeta(brandId, c.id), 'Created on Meta, paused. Check it in Ads Manager, then press Go live.')}
                >
                  {busy === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />} Create on Meta (paused)
                </Button>
              )}
              <Button variant="destructive-outline" disabled={busy !== null} onClick={remove}>
                <Trash2 className="h-4 w-4" /> Delete
              </Button>
            </>
          )}
          {onMeta && c.status !== 'ACTIVE' && (
            <Button disabled={busy !== null} onClick={() => setConfirmLive(true)}>
              <Play className="h-4 w-4" /> Go live
            </Button>
          )}
          {c.status === 'ACTIVE' && (
            <Button variant="outline" disabled={busy !== null} onClick={() => run('pause', () => marketing.pause(brandId, c.id), 'Campaign paused')}>
              {busy === 'pause' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pause className="h-4 w-4" />} Pause
            </Button>
          )}
          {onMeta && (
            <Button variant="ghost" disabled={busy !== null} onClick={() => run('insights', () => marketing.insights(brandId, c.id))}>
              {busy === 'insights' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Results &amp; AI advice
            </Button>
          )}
          {onMeta && c.status !== 'ACTIVE' && (
            <Button variant="destructive-outline" disabled={busy !== null} onClick={remove}>
              <Trash2 className="h-4 w-4" /> Remove from list
            </Button>
          )}
        </div>
      </CardContent>

      <AlertDialog open={confirmLive} onOpenChange={setConfirmLive}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start spending on “{c.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Meta will charge your ad account up to {c.dailyBudget} {currency} a day, for at most {c.days} days ({c.dailyBudget * c.days} {currency} in total). You can pause it here at
              any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => run('live', () => marketing.goLive(brandId, c.id), 'Campaign is live')}>Go live</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function Info({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-muted px-3 py-2.5">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}

function Results({ campaign: c, currency }: { campaign: MarketingCampaign; currency: string }) {
  const i = c.insights!;
  const cells: [string, string][] = [
    ['Spent', `${i.spend.toFixed(2)} ${currency}`],
    ['Reach', i.reach.toLocaleString()],
    ['Impressions', i.impressions.toLocaleString()],
    ['Clicks', i.clicks.toLocaleString()],
    ['CTR', `${i.ctr.toFixed(2)}%`],
    ['Cost per click', `${i.cpc.toFixed(2)} ${currency}`],
    ['Leads / contacts', i.leads.toLocaleString()],
  ];
  return (
    <div className="space-y-3">
      <h3 className="text-[13px] font-semibold">
        Results <span className="font-normal text-muted-foreground">{c.insightsAt && `· updated ${relative(c.insightsAt)}`}</span>
      </h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
        {cells.map(([label, value]) => (
          <div key={label} className="rounded-lg px-3 py-2 ring-1 ring-inset ring-border">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="mt-0.5 text-[15px] font-semibold tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      {c.advice && (
        <div className="rounded-lg bg-brand-50 px-3 py-2.5 text-[13px] ring-1 ring-inset ring-brand-200">
          <div className="flex items-center gap-1.5 font-medium text-brand-800">
            <Sparkles className="h-3.5 w-3.5" /> AI advice
          </div>
          <p className="mt-1 whitespace-pre-line leading-relaxed text-foreground">{c.advice}</p>
        </div>
      )}
    </div>
  );
}

const AD_STATUS: Record<MarketingAd['status'], { label: string; variant: 'muted' | 'success' | 'danger' | 'info' }> = {
  DRAFT: { label: 'Draft', variant: 'muted' },
  APPROVED: { label: 'Approved', variant: 'success' },
  REJECTED: { label: 'Rejected', variant: 'danger' },
  LIVE: { label: 'On Meta', variant: 'info' },
  FAILED: { label: 'Failed', variant: 'danger' },
};

function AdCard({ brandId, ad, locked, ctaTypes, onChange }: { brandId: string; ad: MarketingAd; locked: boolean; ctaTypes: string[]; onChange: (c: MarketingCampaign) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(ad);
  const [imageUrl, setImageUrl] = useState(ad.imageUrl ?? '');
  const [busy, setBusy] = useState(false);
  const status = AD_STATUS[ad.status];

  const save = async (body: Parameters<typeof marketing.updateAd>[2]) => {
    setBusy(true);
    try {
      onChange(await marketing.updateAd(brandId, ad.id, body));
      setEditing(false);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn('flex flex-col rounded-lg ring-1 ring-inset ring-border', ad.status === 'REJECTED' && 'opacity-60')}>
      <div className="relative aspect-[1.91/1] overflow-hidden rounded-t-lg bg-muted">
        {ad.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={ad.imageUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center text-xs text-muted-foreground">
            <ImageIcon className="h-5 w-5" />
            <span className="line-clamp-3">{ad.imageBrief || 'Add an image URL'}</span>
          </div>
        )}
        <Badge variant={status.variant} className="absolute left-2 top-2">
          {status.label}
        </Badge>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-3 text-[13px]">
        {editing ? (
          <>
            <Input value={draft.headline} onChange={(e) => setDraft({ ...draft, headline: e.target.value })} aria-label="Headline" />
            <Textarea rows={4} value={draft.primaryText} onChange={(e) => setDraft({ ...draft, primaryText: e.target.value })} aria-label="Primary text" />
            <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} aria-label="Description" placeholder="Description" />
            <select className={selectClass} value={draft.cta} onChange={(e) => setDraft({ ...draft, cta: e.target.value })} aria-label="Call to action">
              {ctaTypes.map((t) => (
                <option key={t} value={t}>
                  {t.replace(/_/g, ' ').toLowerCase()}
                </option>
              ))}
            </select>
            <Textarea rows={2} value={draft.imageBrief} onChange={(e) => setDraft({ ...draft, imageBrief: e.target.value })} aria-label="Image brief" />
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => save({ headline: draft.headline, primaryText: draft.primaryText, description: draft.description, cta: draft.cta, imageBrief: draft.imageBrief })}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => (setEditing(false), setDraft(ad))}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="font-semibold leading-snug">{ad.headline}</div>
            <p className="whitespace-pre-line leading-relaxed text-muted-foreground">{ad.primaryText}</p>
            <div className="text-xs text-muted-foreground">
              {ad.description && <span>{ad.description} · </span>}
              <span className="font-medium text-foreground">{ad.cta.replace(/_/g, ' ').toLowerCase()}</span>
            </div>
            {ad.imageBrief && ad.imageUrl && <p className="text-xs text-muted-foreground">Image: {ad.imageBrief}</p>}
          </>
        )}
        {ad.error && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{ad.error}</p>}

        {!locked && !editing && (
          <div className="mt-auto space-y-2 pt-2">
            <div className="flex gap-1.5">
              <Input className="h-8 text-xs" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="Image URL (1080×1080 or 1200×628)" aria-label="Image URL" />
              {imageUrl !== (ad.imageUrl ?? '') && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => save({ imageUrl: imageUrl.trim() || null })}>
                  Save
                </Button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ad.status !== 'APPROVED' && (
                <Button size="sm" disabled={busy || !ad.imageUrl} title={!ad.imageUrl ? 'Add an image first' : undefined} onClick={() => save({ status: 'APPROVED' })}>
                  <Check className="h-3.5 w-3.5" /> Approve
                </Button>
              )}
              {ad.status !== 'REJECTED' && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ status: 'REJECTED' })}>
                  <X className="h-3.5 w-3.5" /> Reject
                </Button>
              )}
              {ad.status === 'REJECTED' && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ status: 'DRAFT' })}>
                  Undo
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => (setDraft(ad), setEditing(true))}>
                <Pencil className="h-3.5 w-3.5" /> Edit
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
