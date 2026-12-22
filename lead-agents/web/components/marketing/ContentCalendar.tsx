'use client';

import { useState } from 'react';
import { CalendarDays, Check, ImageIcon, Loader2, Pencil, Send, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { errorText, marketing, PLATFORM_LABEL, type LinkedInSettings, type MarketingPost, type MetaSettings, type PostPlatform, type SocialAccount } from '@/lib/marketing';
import { useSocialAccounts } from './SocialAccounts';
import { cn } from '@/lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';

const STATUS: Record<MarketingPost['status'], { label: string; variant: 'muted' | 'success' | 'info' | 'danger' }> = {
  DRAFT: { label: 'Draft', variant: 'muted' },
  APPROVED: { label: 'Approved · scheduled', variant: 'success' },
  PUBLISHED: { label: 'Published', variant: 'info' },
  FAILED: { label: 'Failed', variant: 'danger' },
};

/** "2026-12-16T18:30" for a datetime-local input, in the browser's time zone. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dayLabel(iso: string | null): string {
  if (!iso) return 'Not scheduled';
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
}

export function ContentCalendar({ brandId, meta, linkedin, posts, onPosts, onPost, onRemove }: {
  brandId: string;
  meta: MetaSettings | null;
  linkedin: LinkedInSettings | null;
  posts: MarketingPost[];
  onPosts: (p: MarketingPost[]) => void;
  onPost: (p: MarketingPost) => void;
  onRemove: (id: string) => void;
}) {
  const [days, setDays] = useState('7');
  const [focus, setFocus] = useState('');
  const { accounts } = useSocialAccounts(brandId);
  const [platforms, setPlatforms] = useState<PostPlatform[]>(['facebook', 'instagram']);
  const choices: PostPlatform[] = ['facebook', 'instagram', 'linkedin', ...(linkedin?.pagesEnabled ? (['linkedin_page'] as const) : [])];
  const [busy, setBusy] = useState(false);

  const generate = async () => {
    setBusy(true);
    try {
      const result = await marketing.generatePosts(brandId, { days: Math.max(1, Math.min(14, Number(days) || 7)), focus: focus.trim(), platforms });
      onPosts(result.posts);
      toast.success('Posts written: review, add images and approve the ones you like');
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  // Group by day, in time order.
  const groups = new Map<string, MarketingPost[]>();
  for (const p of posts) {
    const key = dayLabel(p.scheduledFor);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <Sparkles className="h-4 w-4 text-brand-600" /> Write posts with AI
          </CardTitle>
          <CardDescription>
            The AI plans a calendar of Facebook, Instagram and LinkedIn posts. Approved posts are published by themselves at their time, once their account is
            connected.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[120px_1fr]">
            <div className="space-y-1.5">
              <Label htmlFor="post-days">Days</Label>
              <Input id="post-days" type="number" min={1} max={14} value={days} onChange={(e) => setDays(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="focus">Focus (optional)</Label>
              <Input id="focus" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="e.g. our new website package, Ramadan offer, customer stories" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Platforms">
            {choices.map((p) => {
              const on = platforms.includes(p);
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPlatforms((list) => (on ? (list.length > 1 ? list.filter((x) => x !== p) : list) : [...list, p]))}
                  className={cn('h-8 rounded-full px-3.5 text-[13px] ring-1 ring-inset transition-colors', on ? 'bg-brand-50 font-medium text-brand-700 ring-brand-400' : 'text-muted-foreground ring-border hover:bg-accent')}
                >
                  {PLATFORM_LABEL[p]}
                </button>
              );
            })}
            {platforms.includes('instagram') && meta?.connected && !meta.instagramUsername && (
              <span className="text-xs text-amber-600">No Instagram account is linked to the Page yet</span>
            )}
            {platforms.some((p) => p.startsWith('linkedin')) && !linkedin?.connected && <span className="text-xs text-amber-600">LinkedIn is not connected yet (Connections tab)</span>}
          </div>
          <Button onClick={generate} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {busy ? 'AI is writing…' : 'Write the posts'}
          </Button>
        </CardContent>
      </Card>

      {posts.length === 0 ? (
        <div className="rounded-xl border border-dashed px-6 py-10 text-center">
          <CalendarDays className="mx-auto h-6 w-6 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium">The calendar is empty</p>
          <p className="mt-1 text-[13px] text-muted-foreground">Let the AI write a week of posts above.</p>
        </div>
      ) : (
        [...groups.entries()].map(([day, list]) => (
          <section key={day} className="space-y-2">
            <h3 className="text-[13px] font-semibold">{day}</h3>
            <div className="grid gap-3 lg:grid-cols-2">
              {list.map((p) => (
                <PostCard key={p.id} brandId={brandId} post={p} accounts={accounts ?? []} onPost={onPost} onRemove={onRemove} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function PostCard({ brandId, post: p, accounts, onPost, onRemove }: { brandId: string; post: MarketingPost; accounts: SocialAccount[]; onPost: (p: MarketingPost) => void; onRemove: (id: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.text);
  const [imageUrl, setImageUrl] = useState(p.imageUrl ?? '');
  const [when, setWhen] = useState(toLocalInput(p.scheduledFor));
  const [busy, setBusy] = useState(false);
  const published = p.status === 'PUBLISHED';
  const status = STATUS[p.status];
  // The accounts this post can go out from (the brand's switched-on ones of its platform).
  const usable = accounts.filter((a) => a.platform === p.platform && a.enabled && a.available);
  const from = accounts.find((a) => a.id === p.accountId);
  const waiting = p.error?.startsWith('Waiting: ');

  const act = async (fn: () => Promise<MarketingPost>, done?: string) => {
    setBusy(true);
    try {
      onPost(await fn());
      if (done) toast.success(done);
      setEditing(false);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const saveEdits = () =>
    act(() =>
      marketing.updatePost(brandId, p.id, {
        text: text.trim(),
        imageUrl: imageUrl.trim() || null,
        scheduledFor: when ? new Date(when).toISOString() : null,
      }),
    );

  return (
    <div className="flex gap-3 rounded-lg p-3 ring-1 ring-inset ring-border">
      <div className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-md bg-muted">
        {p.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.imageUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <ImageIcon className="h-5 w-5 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2 text-[13px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{PLATFORM_LABEL[p.platform] ?? p.platform}</span>
          {p.scheduledFor && <span className="tabular-nums text-muted-foreground">{new Date(p.scheduledFor).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>}
          <Badge variant={status.variant}>{status.label}</Badge>
          {published && from && <span className="text-muted-foreground">as {from.name}</span>}
          {!published && (usable.length > 1 || (p.accountId && !usable.some((a) => a.id === p.accountId))) && (
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              From
              <select
                value={p.accountId ?? ''}
                disabled={busy}
                onChange={(e) => void act(() => marketing.updatePost(brandId, p.id, { accountId: e.target.value || null }))}
                className="h-7 max-w-[180px] rounded-md border border-input bg-background px-1.5 text-xs text-foreground"
                aria-label="Account this post goes out from"
              >
                <option value="">Default account</option>
                {usable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.health === 'paused' ? ' (paused)' : ''}
                  </option>
                ))}
                {p.accountId && !usable.some((a) => a.id === p.accountId) && <option value={p.accountId}>{from ? `${from.name} (off)` : 'Removed account'}</option>}
              </select>
            </label>
          )}
        </div>
        {editing ? (
          <div className="space-y-2">
            <Textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} aria-label="Post text" />
            <Input value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="Image URL" aria-label="Image URL" />
            <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Publish at" />
            {p.imageBrief && <p className="text-xs text-muted-foreground">Image idea: {p.imageBrief}</p>}
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={saveEdits}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <>
            <p className="line-clamp-6 whitespace-pre-line leading-relaxed text-muted-foreground">{p.text}</p>
            {!p.imageUrl && p.imageBrief && <p className="text-xs text-muted-foreground">Image idea: {p.imageBrief}</p>}
          </>
        )}
        {p.error && <p className={cn('rounded px-2 py-1 text-xs', waiting ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700')}>{p.error}</p>}
        {published && <PublishedTools brandId={brandId} post={p} onRemove={onRemove} />}
        {!published && !editing && (
          <div className="flex flex-wrap gap-1.5">
            {p.status === 'DRAFT' && (
              <Button size="sm" disabled={busy} onClick={() => act(() => marketing.updatePost(brandId, p.id, { status: 'APPROVED' }), 'Approved: it goes out at its time')}>
                <Check className="h-3.5 w-3.5" /> Approve
              </Button>
            )}
            {(p.status === 'APPROVED' || p.status === 'FAILED') && (
              <>
                <Button size="sm" disabled={busy} onClick={() => act(() => marketing.publishPost(brandId, p.id), 'Published')}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Publish now
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => marketing.updatePost(brandId, p.id, { status: 'DRAFT' }))}>
                  <Undo2 className="h-3.5 w-3.5" /> Unapprove
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
              <Pencil className="h-3.5 w-3.5" /> Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                try {
                  await marketing.deletePost(brandId, p.id);
                  onRemove(p.id);
                } catch (error) {
                  toast.error(errorText(error));
                }
              }}
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A published post: delete it from Facebook or LinkedIn (asks first). Instagram's API cannot delete
 * posts, so there it is removed from this list only, after the operator deletes it in the app.
 */
function PublishedTools({ brandId, post: p, onRemove }: { brandId: string; post: MarketingPost; onRemove: (id: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const where = PLATFORM_LABEL[p.platform] ?? p.platform;
  const instagram = p.platform === 'instagram';

  const go = async () => {
    setBusy(true);
    try {
      if (instagram) await marketing.forgetPost(brandId, p.id);
      else await marketing.unpublishPost(brandId, p.id);
      onRemove(p.id);
      toast.success(instagram ? 'Removed from the list' : `Deleted from ${where}`);
    } catch (error) {
      toast.error(errorText(error));
      setBusy(false);
      setConfirm(false);
    }
  };

  if (!confirm) {
    return (
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="ghost" className="hover:text-red-700" onClick={() => setConfirm(true)}>
          <Trash2 className="h-3.5 w-3.5" /> {instagram ? 'Remove from list' : `Delete from ${where}`}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-red-50 px-2.5 py-1.5 text-xs text-red-700 ring-1 ring-inset ring-red-200">
      <span className="flex-1">
        {instagram
          ? 'Instagram does not let apps delete posts: delete it in the Instagram app, then remove it here.'
          : `This deletes the post from ${where} for everyone, with its likes and comments. It cannot be undone.`}
      </span>
      <Button size="sm" variant="destructive" disabled={busy} onClick={() => void go()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} {instagram ? 'Remove' : 'Delete'}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>
        Cancel
      </Button>
    </div>
  );
}
