'use client';

import { useCallback, useEffect, useState } from 'react';
import { CircleAlert, EyeOff, Inbox as InboxIcon, Loader2, MessageSquare, RefreshCw, Send, Sparkles, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { relative } from '@/lib/format';
import { errorText, marketing, type InboxItem, type Intent } from '@/lib/marketing';
import { cn } from '@/lib/utils';
import { IconFacebook, IconInstagram, IconLinkedIn } from '../icons';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Skeleton } from '../ui/skeleton';
import { Textarea } from '../ui/textarea';

type Filter = 'open' | 'SENT' | 'IGNORED';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'open', label: 'To answer' },
  { key: 'SENT', label: 'Answered' },
  { key: 'IGNORED', label: 'Set aside' },
];

const INTENT: Record<Intent, { label: string; variant: 'success' | 'info' | 'danger' | 'muted' | 'warning' }> = {
  lead: { label: 'Lead', variant: 'success' },
  question: { label: 'Question', variant: 'info' },
  complaint: { label: 'Complaint', variant: 'danger' },
  praise: { label: 'Praise', variant: 'muted' },
  spam: { label: 'Spam', variant: 'warning' },
  other: { label: 'Other', variant: 'muted' },
};

const NETWORK = {
  facebook: { label: 'Facebook', Icon: IconFacebook, tone: 'text-[#1877F2]' },
  instagram: { label: 'Instagram', Icon: IconInstagram, tone: 'text-[#C13584]' },
  linkedin: { label: 'LinkedIn', Icon: IconLinkedIn, tone: 'text-[#0A66C2]' },
} as const;

/** Comments and messages from the connected accounts, each with the agent's reply draft to send. */
export function Inbox({ brandId, connected }: { brandId: string; connected: boolean }) {
  const [filter, setFilter] = useState<Filter>('open');
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [counts, setCounts] = useState({ open: 0, leads: 0, syncMinutes: 0 });
  const [syncing, setSyncing] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await marketing.inbox(brandId, filter);
      setItems(r.items);
      setCounts({ open: r.open, leads: r.leads, syncMinutes: r.syncMinutes });
    } catch (error) {
      toast.error(errorText(error));
      setItems([]);
    }
  }, [brandId, filter]);

  useEffect(() => {
    setItems(null);
    void load();
  }, [load]);

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await marketing.syncInbox(brandId);
      setProblems(r.problems);
      toast.success(r.added ? `${r.added} new, ${r.drafted} replies drafted` : 'Nothing new');
      await load();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSyncing(false);
    }
  };

  const replace = (next: InboxItem) => setItems((list) => (list ?? []).map((i) => (i.id === next.id ? next : i)).filter((i) => filter === 'open' ? ['NEW', 'DRAFTED', 'FAILED'].includes(i.status) : i.status === filter));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-muted p-1 ring-1 ring-inset ring-border" role="tablist" aria-label="Inbox filter">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cn('h-8 rounded-md px-3 text-[13px] font-medium transition-colors', filter === f.key ? 'bg-card text-foreground shadow-card ring-1 ring-border' : 'text-muted-foreground hover:text-foreground')}
            >
              {f.label}
              {f.key === 'open' && counts.open > 0 && <span className="ml-1.5 tabular-nums text-muted-foreground">{counts.open}</span>}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            {counts.leads > 0 && <span className="font-medium text-brand-700">{counts.leads} possible lead(s) · </span>}
            {counts.syncMinutes > 0 ? `Checked every ${counts.syncMinutes} min` : 'Checked only when you press Check now'}
          </span>
          <Button size="sm" variant="outline" onClick={sync} disabled={syncing || !connected}>
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Check now
          </Button>
        </div>
      </div>

      {!connected && (
        <p className="rounded-lg bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800 ring-1 ring-inset ring-amber-200">
          Connect the Facebook Page (Meta) or a LinkedIn company page under Connections: the inbox reads their comments and messages.
        </p>
      )}
      {problems.length > 0 && (
        <div className="space-y-1 rounded-lg bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800 ring-1 ring-inset ring-amber-200">
          {problems.map((p) => (
            <div key={p} className="flex gap-2">
              <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {p}
            </div>
          ))}
        </div>
      )}

      {!items ? (
        <div className="space-y-3">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed px-6 py-10 text-center">
          <InboxIcon className="mx-auto h-6 w-6 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium">{filter === 'open' ? 'Nothing waiting for an answer' : 'Nothing here yet'}</p>
          <p className="mt-1 text-[13px] text-muted-foreground">New comments and messages show up here with a reply the agent drafted.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <InboxCard key={item.id} brandId={brandId} item={item} onChange={replace} />
          ))}
        </div>
      )}
    </div>
  );
}

function InboxCard({ brandId, item, onChange }: { brandId: string; item: InboxItem; onChange: (i: InboxItem) => void }) {
  const [reply, setReply] = useState(item.replyText ?? '');
  const [busy, setBusy] = useState<'send' | 'redraft' | 'ignore' | null>(null);
  const net = NETWORK[item.platform];
  const done = item.status === 'SENT';

  useEffect(() => setReply(item.replyText ?? ''), [item.replyText]);

  const act = async (kind: 'send' | 'redraft' | 'ignore' | 'reopen', fn: () => Promise<InboxItem>, message?: string) => {
    setBusy(kind === 'reopen' ? 'ignore' : kind);
    try {
      onChange(await fn());
      if (message) toast.success(message);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className="rounded-xl bg-card p-4 ring-1 ring-inset ring-border">
      <header className="flex flex-wrap items-center gap-2 text-[13px]">
        <net.Icon size={14} className={net.tone} />
        <span className="font-medium">{item.authorName}</span>
        <span className="text-muted-foreground">
          {item.kind === 'message' ? 'messaged' : 'commented'} on {net.label} · {relative(item.receivedAt)}
        </span>
        {item.intent && <Badge variant={INTENT[item.intent].variant}>{INTENT[item.intent].label}</Badge>}
        {item.isLead && item.intent !== 'lead' && <Badge variant="success">Possible lead</Badge>}
        {done && <Badge variant="info">Answered {item.sentAt ? relative(item.sentAt) : ''}</Badge>}
      </header>

      {item.context && (
        <p className="mt-2 line-clamp-2 whitespace-pre-line border-l-2 border-border pl-2.5 text-xs text-muted-foreground">
          {item.kind === 'message' ? item.context : `On our post: ${item.context}`}
        </p>
      )}
      <p className="mt-2 whitespace-pre-line text-[14px] leading-relaxed">{item.text}</p>
      {item.summary && <p className="mt-1 text-xs text-muted-foreground">Agent: {item.summary}</p>}

      <div className="mt-3 space-y-2">
        {done ? (
          <p className="flex gap-2 rounded-lg bg-muted px-3 py-2 text-[13px]">
            <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="whitespace-pre-line">{item.replyText}</span>
          </p>
        ) : (
          <>
            <Textarea
              rows={3}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              placeholder={item.status === 'IGNORED' ? 'No reply drafted (spam or nothing to answer). Write one to answer anyway.' : 'Reply'}
              aria-label={`Reply to ${item.authorName}`}
              disabled={!item.canReply}
            />
            {!item.canReply && <p className="text-xs text-amber-700">More than 24 hours since their last message: Meta no longer allows an answer here. Reply from Meta Business Suite.</p>}
            {item.error && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{item.error}</p>}
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                disabled={busy !== null || !reply.trim() || !item.canReply}
                onClick={() => act('send', () => marketing.sendReply(brandId, item.id, reply.trim()), `Sent to ${item.authorName}`)}
              >
                {busy === 'send' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Approve and send
              </Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => act('redraft', () => marketing.redraft(brandId, item.id))}>
                {busy === 'redraft' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Write again
              </Button>
              {item.status === 'IGNORED' ? (
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => act('reopen', () => marketing.updateInboxItem(brandId, item.id, { status: 'DRAFTED', replyText: reply }))}>
                  <Undo2 className="h-3.5 w-3.5" /> Back to answer
                </Button>
              ) : (
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => act('ignore', () => marketing.updateInboxItem(brandId, item.id, { status: 'IGNORED' }), 'Set aside')}>
                  <EyeOff className="h-3.5 w-3.5" /> Set aside
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </article>
  );
}
