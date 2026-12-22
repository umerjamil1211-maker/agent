import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { SOURCE_LABEL } from '@/lib/format';
import type { AgentStatus, LeadStatus, SourceType } from '@/lib/types';
import { cn } from '@/lib/utils';
import { IconExternal } from './icons';
import { Badge } from './ui/badge';
import { Button as UiButton } from './ui/button';
import { Card as UiCard } from './ui/card';

export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANT_MAP = { primary: 'default', secondary: 'outline', ghost: 'ghost', danger: 'destructive-outline' } as const;

/** App button on top of the shadcn/ui Button. */
export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  return <UiButton variant={VARIANT_MAP[variant]} size={size === 'sm' ? 'sm' : 'default'} className={cn(size === 'md' && 'h-9 px-3.5', className)} {...props} />;
}


const AGENT_STATUS_STYLE: Record<AgentStatus, { label: string; pill: string; dot: string }> = {
  idle: { label: 'Idle', pill: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' },
  running: { label: 'Running', pill: 'bg-brand-50 text-brand-700', dot: 'bg-brand-500' },
  waiting: { label: 'Waiting', pill: 'bg-amber-50 text-amber-800', dot: 'bg-amber-500' },
  error: { label: 'Error', pill: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
};


export function AgentStatusPill({ status }: { status: AgentStatus }) {
  const s = AGENT_STATUS_STYLE[status];
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium', s.pill)}>
      <span className="relative flex h-1.5 w-1.5">
        {status === 'running' && <span className={cx('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', s.dot)} />}
        <span className={cx('relative inline-flex h-1.5 w-1.5 rounded-full', s.dot)} />
      </span>
      {s.label}
    </span>
  );
}



const LEAD_STATUS_STYLE: Record<LeadStatus, 'muted' | 'warning' | 'success' | 'info'> = {
  NEW: 'muted',
  NEEDS_CONTACT: 'warning',
  QUALIFIED: 'success',
  REJECTED: 'muted',
  CONTACTED: 'info',
};



const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  NEW: 'New',
  NEEDS_CONTACT: 'Needs contact',
  QUALIFIED: 'Qualified',
  REJECTED: 'Rejected',
  CONTACTED: 'Contacted',
};





export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  return (
    <Badge variant={LEAD_STATUS_STYLE[status]}>{LEAD_STATUS_LABEL[status]}</Badge>
  );
}





export function SourceBadge({ type, url }: { type: SourceType | null; url: string | null }) {
  if (!type) return null;
  const label = SOURCE_LABEL[type];
  const body = (
    <>
      {label}
      {url && <IconExternal size={11} className="opacity-60" />}
    </>
  );
  const className =
    'inline-flex items-center gap-1 rounded px-1.5 py-px text-[11px] font-medium text-ink-soft bg-canvas ring-1 ring-inset ring-line whitespace-nowrap';
  return url ? (
    <a href={url} target="_blank" rel="noreferrer noopener" className={cx(className, 'hover:text-brand-700 hover:ring-brand-200')} title={url} onClick={(e) => e.stopPropagation()}>
      {body}
    </a>
  ) : (
    <span className={className}>{body}</span>
  );
}




export function Flag({ children, tone = 'amber', title }: { children: ReactNode; tone?: 'amber' | 'slate' | 'brand' | 'red'; title?: string }) {
  const tones = {
    amber: 'text-amber-800 bg-amber-50',
    slate: 'text-slate-600 bg-slate-100',
    brand: 'text-brand-700 bg-brand-50',
    red: 'text-red-700 bg-red-50',
  };
  return (
    <span title={title} className={cx('inline-flex items-center whitespace-nowrap rounded px-1.5 py-px text-[11px] font-medium', tones[tone])}>
      {children}
    </span>
  );
}



export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <UiCard className={className}>{children}</UiCard>;
}


export function SectionTitle({ title, hint, right }: { title: string; hint?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
        {hint && <p className="mt-0.5 text-[13px] text-ink-muted">{hint}</p>}
      </div>
      {right}
    </div>
  );
}


export function FitScore({ score, compact = false }: { score: number | null; compact?: boolean }) {
  if (score === null) return <span className="text-ink-muted">—</span>;
  const tone = score >= 75 ? 'bg-brand-500' : score >= 60 ? 'bg-brand-300' : 'bg-slate-300';
  const bar = (
    <span className={cx('block h-1.5 overflow-hidden rounded-full bg-slate-100', compact ? 'mt-1 w-9' : 'w-12')}>
      <span className={cx('block h-full rounded-full', tone)} style={{ width: `${score}%` }} />
    </span>
  );
  if (compact) {
    return (
      <div title={`Fit score ${score} / 100`}>
        <span className="text-[13.5px] font-medium tabular-nums text-ink">{score}</span>
        {bar}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2" title={`Fit score ${score} / 100`}>
      <span className="w-7 text-right font-medium tabular-nums text-ink">{score}</span>
      {bar}
    </div>
  );
}

