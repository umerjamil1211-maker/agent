'use client';

import { useCallback, useEffect, useState } from 'react';
import { CircleAlert, Eye, EyeOff, Inbox as InboxIcon, Loader2, Mail, MessageSquare, RefreshCw, Send, Sparkles, ThumbsUp, Trash2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { relative } from '@/lib/format';
import { errorText, marketing, type CommentAction, type InboxItem, type InboxMailbox, type Intent } from '@/lib/marketing';
import { cn } from '@/lib/utils';
import { IconFacebook, IconInstagram, IconLinkedIn } from '../icons';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Skeleton } from '../ui/skeleton';
import { Textarea } from '../ui/textarea';
import { useSocialAccounts } from './SocialAccounts';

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
  email: { label: 'Email', Icon: ({ size, className }: { size?: number; className?: string }) => <Mail width={size} height={size} className={className} />, tone: 'text-muted-foreground' },
} as const;

/** Comments, messages and emails from the connected accounts, each with the agent's reply draft to send. */
export function Inbox({ brandId, connected }: { brandId: string; connected: boolean }) {
  const { accounts } = useSocialAccounts(brandId);
  const [mailboxes, setMailboxes] = useState<InboxMailbox[]>([]);
  const accountName = (item: InboxItem) =>
    item.platform === 'email' ? mailboxes.find((m) => m.id === item.mailboxId)?.fromEmail : item.accountId ? accounts?.find((a) => a.id === item.accountId)?.name : undefined;
  const ready = connected || mailboxes.length > 0;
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
      setMailboxes(r.mailboxes ?? []);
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
          <Button size="sm" variant="outline" onClick={sync} disabled={syncing || !ready}>
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Check now
          </Button>
        </div>
      </div>

      {!ready && (
        <p className="rounded-lg bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800 ring-1 ring-inset ring-amber-200">
          Connect the Facebook Page (Meta) or a LinkedIn company page under Connections, or turn on Read this inbox for a mailbox under SMTP accounts: the inbox reads their comments, messages and emails.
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
          <p className="mt-1 text-[13px] text-muted-foreground">New comments, messages and emails show up here with a reply the agent drafted.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <InboxCard key={item.id} brandId={brandId} item={item} account={accountName(item)} onChange={replace} />
          ))}
        </div>
      )}
    </div>
  );
}

function InboxCard({ brandId, item, account, onChange }: { brandId: string; item: InboxItem; account?: string; onChange: (i: InboxItem) => void }) {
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
        {item.fromEmail && <span className="text-muted-foreground">&lt;{item.fromEmail}&gt;</span>}
        <span className="text-muted-foreground">
          {item.kind === 'email' ? `emailed ${account ?? 'the brand mailbox'}` : `${item.kind === 'message' ? 'messaged' : 'commented'} on ${account ?? net.label}`} · {relative(item.receivedAt)}
        </span>
        {item.intent && <Badge variant={INTENT[item.intent].variant}>{INTENT[item.intent].label}</Badge>}
        {item.isLead && item.intent !== 'lead' && <Badge variant="success">Possible lead</Badge>}
        {done && <Badge variant="info">Answered {item.sentAt ? relative(item.sentAt) : ''}</Badge>}
        {item.likedAt && <Badge variant="success">Liked</Badge>}
        {item.hiddenAt && !item.removedAt && <Badge variant="warning">Hidden</Badge>}
        {item.removedAt && <Badge variant="danger">Deleted from {net.label}</Badge>}
      </header>

      {item.subject && <p className="mt-2 text-[14px] font-semibold">{item.subject}</p>}
      {item.context && (
        <p className="mt-2 line-clamp-2 whitespace-pre-line border-l-2 border-border pl-2.5 text-xs text-muted-foreground">
          {item.kind === 'comment' ? `On our post: ${item.context}` : item.context}
        </p>
      )}
      <p className="mt-2 whitespace-pre-line text-[14px] leading-relaxed">{item.text}</p>
      {item.summary && <p className="mt-1 text-xs text-muted-foreground">Agent: {item.summary}</p>}

      {item.kind === 'comment' && !item.removedAt && <CommentTools brandId={brandId} item={item} onChange={onChange} />}

      <div className="mt-3 space-y-2">
        {item.removedAt ? null : done ? (
          <p className="flex gap-2 rounded-lg bg-muted px-3 py-2 text-[13px]">
            <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="whitespace-pre-line">{item.replyText}</span>
          </p>
        ) : (
          <>
            <Textarea
              rows={item.kind === 'email' ? 8 : 3}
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

/**
 * Like, hide (or show again) and delete a comment as the brand. What each network allows:
 * Facebook all three; Instagram hide and delete (no like); LinkedIn company page like and delete (no hide).
 */
function CommentTools({ brandId, item, onChange }: { brandId: string; item: InboxItem; onChange: (i: InboxItem) => void }) {
  const [busy, setBusy] = useState<CommentAction | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const net = NETWORK[item.platform];
  const canLike = item.platform !== 'instagram';
  const canHide = item.platform !== 'linkedin';

  const run = async (action: CommentAction, message: string) => {
    setBusy(action);
    try {
      onChange(await marketing.commentAction(brandId, item.id, action));
      toast.success(message);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
      setConfirmDelete(false);
    }
  };

  const tool = 'inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50';
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1 border-t pt-2">
      {canLike && (
        <button type="button" className={cn(tool, item.likedAt && 'text-brand-700')} disabled={busy !== null || Boolean(item.likedAt)} onClick={() => run('like', `Liked on ${net.label}`)}>
          {busy === 'like' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ThumbsUp className="h-3.5 w-3.5" />}
          {item.likedAt ? 'Liked' : 'Like'}
        </button>
      )}
      {canHide &&
        (item.hiddenAt ? (
          <button type="button" className={tool} disabled={busy !== null} onClick={() => run('unhide', `Shown again on ${net.label}`)}>
            {busy === 'unhide' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />} Show again
          </button>
        ) : (
          <button type="button" className={tool} disabled={busy !== null} title="Only its author and their friends still see it" onClick={() => run('hide', `Hidden on ${net.label}`)}>
            {busy === 'hide' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <EyeOff className="h-3.5 w-3.5" />} Hide
          </button>
        ))}
      {confirmDelete ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-1.5 py-0.5 text-[12px] text-red-700 ring-1 ring-inset ring-red-200">
          Delete from {net.label}? It cannot be undone.
          <button type="button" className="rounded px-1.5 py-0.5 font-semibold hover:bg-red-100" disabled={busy !== null} onClick={() => run('delete', `Deleted from ${net.label}`)}>
            {busy === 'delete' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Delete'}
          </button>
          <button type="button" className="rounded px-1.5 py-0.5 hover:bg-red-100" disabled={busy !== null} onClick={() => setConfirmDelete(false)}>
            Cancel
          </button>
        </span>
      ) : (
        <button type="button" className={cn(tool, 'hover:text-red-700')} disabled={busy !== null} onClick={() => setConfirmDelete(true)}>
          <Trash2 className="h-3.5 w-3.5" /> Delete
        </button>
      )}
      {!canLike && <span className="ml-auto text-[11px] text-muted-foreground">Instagram does not let apps like comments</span>}
    </div>
  );
}
