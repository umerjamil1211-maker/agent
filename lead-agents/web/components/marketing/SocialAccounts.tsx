'use client';

import { useCallback, useEffect, useState } from 'react';
import { CircleAlert, ExternalLink, Loader2, Play, Plus, RefreshCw, Users } from 'lucide-react';
import { toast } from 'sonner';
import { errorText, marketing, type PostPlatform, type SocialAccount } from '@/lib/marketing';
import { cn } from '@/lib/utils';
import { IconFacebook, IconInstagram, IconLinkedIn } from '../icons';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';

const ORDER: PostPlatform[] = ['facebook', 'instagram', 'linkedin_page', 'linkedin'];

const GROUP: Record<PostPlatform, string> = {
  facebook: 'Facebook Pages',
  instagram: 'Instagram accounts',
  linkedin_page: 'LinkedIn company pages',
  linkedin: 'LinkedIn profile',
};

export function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  if (platform === 'instagram') return <IconInstagram size={14} className={cn('text-[#d62976]', className)} />;
  if (platform === 'facebook') return <IconFacebook size={14} className={cn('text-[#1877f2]', className)} />;
  return <IconLinkedIn size={14} className={cn('text-[#0a66c2]', className)} />;
}

/** The brand's social accounts, reloaded on demand. */
export function useSocialAccounts(brandId: string) {
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  const reload = useCallback(async () => {
    try {
      setAccounts((await marketing.accounts(brandId)).accounts);
    } catch (error) {
      toast.error(errorText(error));
      setAccounts((a) => a ?? []);
    }
  }, [brandId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const replace = (a: SocialAccount) => setAccounts((list) => (list ?? []).map((x) => (x.id === a.id ? a : x)));
  return { accounts, reload, replace };
}

function minutesUntil(iso: string | null): number | null {
  if (!iso) return null;
  const m = Math.ceil((new Date(iso).getTime() - Date.now()) / 60_000);
  return m > 0 ? m : null;
}

function AccountRow({ brandId, account: a, onChange }: { brandId: string; account: SocialAccount; onChange: (a: SocialAccount) => void }) {
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(String(a.dailyLimit));
  const [gap, setGap] = useState(String(a.minGapMinutes));
  useEffect(() => setLimit(String(a.dailyLimit)), [a.dailyLimit]);
  useEffect(() => setGap(String(a.minGapMinutes)), [a.minGapMinutes]);

  const save = async (body: Parameters<typeof marketing.updateAccount>[2]) => {
    setBusy(true);
    try {
      onChange(await marketing.updateAccount(brandId, a.id, body));
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const saveNumber = (value: string, current: number, key: 'dailyLimit' | 'minGapMinutes', min: number, max: number, reset: (v: string) => void) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < min || n > max) {
      reset(String(current));
      toast.error(key === 'dailyLimit' ? `Daily limit: ${min} to ${max}` : `Pause: ${min} to ${max} minutes`);
      return;
    }
    if (n !== current) void save({ [key]: n });
  };
  const resume = async () => {
    setBusy(true);
    try {
      onChange(await marketing.resumeAccount(brandId, a.id));
      toast.success(`${a.name} may post and reply again`);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const paused = a.health === 'paused';
  const full = a.usedToday >= a.dailyLimit;
  const wait = minutesUntil(a.nextActionAt);

  return (
    <li className={cn('py-3', !a.available && 'opacity-60')}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <PlatformIcon platform={a.platform} className="shrink-0" />
          <span className="truncate text-[13px] font-medium">{a.name}</span>
          {!a.available ? (
            <Badge variant="muted">Not in the sign-in</Badge>
          ) : paused ? (
            <Badge variant="danger">Paused</Badge>
          ) : a.enabled ? (
            <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-brand-500" />
              {full ? 'Limit reached today' : wait ? `Next in ${wait} min` : 'Ready'}
            </span>
          ) : null}
        </div>

        {a.enabled && a.available && (
          <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
            <span className={cn('tabular-nums', full && 'font-medium text-amber-700')}>
              {a.usedToday}/{a.dailyLimit} today
            </span>
            <label className="flex items-center gap-1.5">
              Limit
              <Input
                type="number"
                min={1}
                max={100}
                value={limit}
                disabled={busy}
                onChange={(e) => setLimit(e.target.value)}
                onBlur={() => saveNumber(limit, a.dailyLimit, 'dailyLimit', 1, 100, setLimit)}
                className="h-7 w-14 px-2 text-[12px]"
                aria-label={`${a.name}: posts and replies a day`}
              />
            </label>
            <label className="flex items-center gap-1.5">
              Pause
              <Input
                type="number"
                min={0}
                max={1440}
                value={gap}
                disabled={busy}
                onChange={(e) => setGap(e.target.value)}
                onBlur={() => saveNumber(gap, a.minGapMinutes, 'minGapMinutes', 0, 1440, setGap)}
                className="h-7 w-14 px-2 text-[12px]"
                aria-label={`${a.name}: minutes between posts and replies`}
              />
              min
            </label>
          </div>
        )}

        <Switch checked={a.enabled} disabled={busy || !a.available} onCheckedChange={(on) => void save({ enabled: on })} aria-label={`Use ${a.name} for this brand`} />
      </div>

      {paused && a.available && (
        <div className="mt-2 flex flex-wrap items-start gap-3 rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <p className="min-w-0 flex-1 leading-relaxed">
            {a.healthReason ?? 'The network refused this account.'} Nothing goes out from it until you resume it. Sign in again or wait out the limit first.
          </p>
          <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => void resume()}>
            <Play className="h-3 w-3" />
            Resume
          </Button>
        </div>
      )}
    </li>
  );
}

interface AddGuide {
  title: string;
  steps: string[];
  button: string;
  network: 'meta' | 'linkedin';
}

const ADD: Record<PostPlatform, AddGuide> = {
  facebook: {
    title: 'Add a Facebook Page',
    network: 'meta',
    button: 'Continue with Facebook',
    steps: [
      'Sign in with the Facebook profile that is an admin of the Page.',
      'When Facebook asks which Pages to use, tick every Page you want here, including the ones already added.',
      'Back here, switch on the new Page and set its daily limit.',
    ],
  },
  instagram: {
    title: 'Add an Instagram account',
    network: 'meta',
    button: 'Continue with Facebook',
    steps: [
      'The Instagram account must be a Business or Creator account.',
      'Link it to a Facebook Page (Instagram app → Settings → Accounts Center, or the Page’s settings). One Instagram per Page.',
      'Sign in with Facebook and tick that Page and its Instagram account.',
      'Back here, switch on the new Instagram account.',
    ],
  },
  linkedin_page: {
    title: 'Add a LinkedIn company page',
    network: 'linkedin',
    button: 'Continue with LinkedIn',
    steps: [
      'Sign in with the LinkedIn profile that is a Super admin or Content admin of the company page.',
      'Every company page that profile manages shows up here.',
      'Switch on the ones that belong to this brand.',
    ],
  },
  linkedin: {
    title: 'LinkedIn profile',
    network: 'linkedin',
    button: 'Continue with LinkedIn',
    steps: ['One LinkedIn profile per brand: the person who signs in. Signing in with another profile replaces it.'],
  },
};

function AddAccountDialog({ brandId, platform, ready, onClose }: { brandId: string; platform: PostPlatform | null; ready: { meta: boolean; linkedin: boolean }; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const guide = platform ? ADD[platform] : null;
  const canGo = guide ? ready[guide.network] : false;
  const go = async () => {
    if (!guide) return;
    setBusy(true);
    try {
      const { url } = guide.network === 'meta' ? await marketing.connectMeta(brandId) : await marketing.connectLinkedIn(brandId);
      window.location.href = url;
    } catch (error) {
      toast.error(errorText(error));
      setBusy(false);
    }
  };
  return (
    <Dialog open={Boolean(guide)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        {guide && platform && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <PlatformIcon platform={platform} />
                {guide.title}
              </DialogTitle>
              <DialogDescription>Accounts come through the official sign-in, so the network itself decides what you can use.</DialogDescription>
            </DialogHeader>
            <ol className="space-y-2.5 text-[13px] leading-relaxed">
              {guide.steps.map((step, i) => (
                <li key={i} className="flex gap-2.5">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-medium tabular-nums">{i + 1}</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            {!canGo && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
                {guide.network === 'meta' ? 'Add META_APP_ID and META_APP_SECRET to server/.env first.' : 'Add LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to server/.env first.'}
              </p>
            )}
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={busy || !canGo} onClick={() => void go()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />}
                {guide.button}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The brand's own accounts on every network its sign-ins reach. Each posts and replies only for
 * itself, within its daily limit and pause; one the network refuses is paused, never swapped.
 */
export function SocialAccounts({ brandId, ready }: { brandId: string; ready: { meta: boolean; linkedin: boolean } }) {
  const { accounts, reload, replace } = useSocialAccounts(brandId);
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState<PostPlatform | null>(null);
  const groups = ORDER.map((platform) => ({ platform, list: (accounts ?? []).filter((a) => a.platform === platform) }));

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="h-4 w-4 text-muted-foreground" />
            Accounts
          </CardTitle>
          <CardDescription className="mt-1 max-w-2xl leading-relaxed">
            Add as many Pages, Instagram accounts and LinkedIn pages as this brand owns, then switch on the ones the agent may use. Each one posts and replies only for itself, within its
            own daily limit and pause. If a network refuses an account, it is paused and its work waits; nothing is moved to another account.
          </CardDescription>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={refreshing}
          onClick={async () => {
            setRefreshing(true);
            await reload();
            setRefreshing(false);
          }}
          aria-label="Refresh accounts"
        >
          {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </Button>
      </CardHeader>
      <CardContent>
        {accounts === null ? (
          <div className="h-16 animate-pulse rounded-md bg-muted" />
        ) : (
          <div className="space-y-5">
            {groups.map((g) => (
              <section key={g.platform}>
                <div className="flex items-center justify-between gap-3 border-b pb-2">
                  <h4 className="flex items-center gap-2 text-[13px] font-medium">
                    <PlatformIcon platform={g.platform} />
                    {GROUP[g.platform]}
                    <span className="font-normal text-muted-foreground">
                      · {g.list.filter((a) => a.enabled && a.available).length} of {g.list.length} on
                    </span>
                  </h4>
                  <Button size="sm" variant="outline" className="h-7 text-[12px]" onClick={() => setAdding(g.platform)}>
                    {g.platform === 'linkedin' ? null : <Plus className="h-3.5 w-3.5" />}
                    {g.platform === 'linkedin' ? (g.list.length ? 'Change' : 'Connect') : 'Add'}
                  </Button>
                </div>
                {g.list.length ? (
                  <ul className="divide-y">
                    {g.list.map((a) => (
                      <AccountRow key={a.id} brandId={brandId} account={a} onChange={replace} />
                    ))}
                  </ul>
                ) : (
                  <p className="py-3 text-[12.5px] text-muted-foreground">None yet.</p>
                )}
              </section>
            ))}
          </div>
        )}
      </CardContent>
      <AddAccountDialog brandId={brandId} platform={adding} ready={ready} onClose={() => setAdding(null)} />
    </Card>
  );
}
