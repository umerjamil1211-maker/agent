'use client';

import type { ComponentType } from 'react';
import type { SocialNetwork } from '@/lib/types';
import { IconFacebook, IconInstagram, IconLinkedIn, IconReddit, IconTikTok, IconXLogo } from './icons';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const SOCIAL_NETWORKS: { key: SocialNetwork; label: string; Icon: ComponentType<{ size?: number; className?: string }>; color: string }[] = [
  { key: 'instagram', label: 'Instagram', Icon: IconInstagram, color: 'text-[#d62976]' },
  { key: 'facebook', label: 'Facebook', Icon: IconFacebook, color: 'text-[#1877f2]' },
  { key: 'x', label: 'X (Twitter)', Icon: IconXLogo, color: 'text-ink' },
  { key: 'tiktok', label: 'TikTok', Icon: IconTikTok, color: 'text-ink' },
  { key: 'linkedin', label: 'LinkedIn', Icon: IconLinkedIn, color: 'text-[#0a66c2]' },
  { key: 'reddit', label: 'Reddit', Icon: IconReddit, color: 'text-[#ff4500]' },
];

export const DEFAULT_NETWORKS: SocialNetwork[] = ['instagram', 'facebook'];

export function networkLabel(key: SocialNetwork): string {
  return SOCIAL_NETWORKS.find((n) => n.key === key)?.label ?? key;
}

/** "Instagram, Facebook and X (Twitter)". */
export function networkList(keys: SocialNetwork[]): string {
  const labels = keys.map(networkLabel);
  return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : (labels[0] ?? '');
}

/**
 * Toggle chips for the social networks. With `required`, the last selected network cannot be
 * switched off (a run needs one); without it, none selected means the default ones.
 */
export function SocialNetworkPicker({
  value,
  onChange,
  labelledBy,
  required = false,
}: {
  value: SocialNetwork[];
  onChange: (next: SocialNetwork[]) => void;
  labelledBy: string;
  required?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby={labelledBy}>
      {SOCIAL_NETWORKS.map(({ key, label, Icon, color }) => {
        const on = value.includes(key);
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            onClick={() => {
              if (on && required && value.length === 1) return;
              onChange(on ? value.filter((x) => x !== key) : SOCIAL_NETWORKS.map((n) => n.key).filter((k) => k === key || value.includes(k)));
            }}
            className={cx(
              'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium ring-1 ring-inset transition-colors',
              on ? 'bg-brand-50 text-brand-800 ring-brand-300 dark:bg-brand-500/15 dark:text-brand-200 dark:ring-brand-500/40' : 'text-ink-muted ring-line hover:text-ink',
            )}
          >
            <Icon size={13} className={color} />
            {label}
          </button>
        );
      })}
    </div>
  );
}
