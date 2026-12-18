'use client';

import { useState } from 'react';
import { CircleCheck, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { errorText, marketing, type LinkedInSettings, type MetaSettings } from '@/lib/marketing';
import { cn } from '@/lib/utils';
import { IconFacebook, IconInstagram, IconLinkedIn } from '../icons';
import { startFacebookSignIn } from './MetaConnection';

interface Tile {
  key: 'facebook' | 'instagram' | 'linkedin';
  name: string;
  icon: React.ReactNode;
  connected: boolean;
  detail: string;
  action: string;
  ready: boolean;
  notReady: string;
  onConnect: () => void;
}

/** Facebook, Instagram and LinkedIn side by side: what is connected, and one button to connect each through its official sign-in. */
export function ConnectionsOverview({ brandId, meta, linkedin }: { brandId: string; meta: MetaSettings; linkedin: LinkedInSettings }) {
  const [busy, setBusy] = useState<Tile['key'] | null>(null);
  const metaExpired = Boolean(meta.tokenExpiresAt && new Date(meta.tokenExpiresAt).getTime() < Date.now());
  const liExpired = Boolean(linkedin.expiresAt && new Date(linkedin.expiresAt).getTime() < Date.now());
  const fbOn = meta.connected && !metaExpired;

  const facebook = (key: Tile['key']) => () => void startFacebookSignIn(brandId, (b) => setBusy(b ? key : null));
  const tiles: Tile[] = [
    {
      key: 'facebook',
      name: 'Facebook',
      icon: <IconFacebook size={18} className="text-[#1877F2]" />,
      connected: fbOn,
      detail: fbOn ? `Page ${meta.pageName ?? ''}` : metaExpired ? 'Sign-in expired' : 'Page posts, comments, messages and ads',
      action: fbOn ? 'Reconnect' : 'Continue with Facebook',
      ready: meta.appConfigured,
      notReady: 'Add META_APP_ID and META_APP_SECRET to server/.env',
      onConnect: facebook('facebook'),
    },
    {
      key: 'instagram',
      name: 'Instagram',
      icon: <IconInstagram size={17} className="text-[#E1306C]" />,
      connected: fbOn && Boolean(meta.instagramUsername),
      detail: fbOn && meta.instagramUsername ? `@${meta.instagramUsername}` : fbOn ? 'Link Instagram to the Facebook Page, then reconnect' : 'Connects through its Facebook Page',
      action: fbOn && meta.instagramUsername ? 'Reconnect' : 'Connect with Facebook',
      ready: meta.appConfigured,
      notReady: 'Add META_APP_ID and META_APP_SECRET to server/.env',
      onConnect: facebook('instagram'),
    },
    {
      key: 'linkedin',
      name: 'LinkedIn',
      icon: <IconLinkedIn size={17} className="text-[#0A66C2]" />,
      connected: linkedin.connected && !liExpired,
      detail: linkedin.connected && !liExpired ? (linkedin.organizationName ?? linkedin.memberName ?? 'Connected') : liExpired ? 'Sign-in expired' : 'Posts as you or your company page',
      action: linkedin.connected && !liExpired ? 'Reconnect' : 'Connect LinkedIn',
      ready: linkedin.appConfigured,
      notReady: 'Add LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to server/.env',
      onConnect: async () => {
        setBusy('linkedin');
        try {
          window.location.href = (await marketing.connectLinkedIn(brandId)).url;
        } catch (error) {
          toast.error(errorText(error));
          setBusy(null);
        }
      },
    },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {tiles.map((t) => (
        <div key={t.key} className={cn('flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-card', t.connected && 'border-brand-200 bg-brand-50/40')}>
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted ring-1 ring-inset ring-border">{t.icon}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[14px] font-semibold">
                {t.name}
                {t.connected && <CircleCheck className="h-3.5 w-3.5 text-brand-600" aria-label="Connected" />}
              </div>
              <div className="truncate text-xs text-muted-foreground" title={t.detail}>
                {t.detail}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={t.onConnect}
            disabled={busy !== null || !t.ready}
            title={t.ready ? undefined : t.notReady}
            className={cn(
              'inline-flex h-9 items-center justify-center gap-2 rounded-lg px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50',
              t.connected ? 'bg-card text-foreground ring-1 ring-inset ring-border hover:bg-muted' : t.key === 'linkedin' ? 'bg-[#0A66C2] text-white hover:bg-[#095AAB]' : 'bg-[#1877F2] text-white hover:bg-[#166FE5]',
            )}
          >
            {busy === t.key && <Loader2 className="h-4 w-4 animate-spin" />}
            {t.action}
          </button>
          {!t.ready && <p className="-mt-1 text-[11.5px] leading-snug text-amber-700">{t.notReady}</p>}
        </div>
      ))}
    </div>
  );
}
