'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CircleAlert, Mail, MoreHorizontal, Pencil, PlugZap, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { relative } from '@/lib/format';
import type { SmtpAccount, SmtpList } from '@/lib/types';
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
} from './ui/alert-dialog';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Progress } from './ui/progress';
import { Skeleton } from './ui/skeleton';
import { Switch } from './ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';

interface FormState {
  label: string;
  fromName: string;
  fromEmail: string;
  host: string;
  port: string;
  secure: boolean;
  username: string;
  password: string;
  dailyLimit: string;
  readInbox: boolean;
  imapHost: string;
  imapPort: string;
}

const EMPTY_FORM: FormState = { label: '', fromName: '', fromEmail: '', host: '', port: '587', secure: false, username: '', password: '', dailyLimit: '200', readInbox: false, imapHost: '', imapPort: '993' };

/** What the inbox will be read from when the IMAP host is left empty. */
function guessImapHost(smtpHost: string): string {
  const h = smtpHost.trim().toLowerCase();
  if (!h) return 'imap.example.com';
  if (h === 'smtp.office365.com' || h === 'smtp-mail.outlook.com') return 'outlook.office365.com';
  return h.replace(/^smtp\./, 'imap.');
}

// Typical daily sending limits; check your plan, the field stays editable.
const PRESETS = [
  { name: 'Gmail / Workspace', host: 'smtp.gmail.com', port: 587, secure: false, dailyLimit: 500 },
  { name: 'Outlook / Microsoft 365', host: 'smtp.office365.com', port: 587, secure: false, dailyLimit: 300 },
  { name: 'Zoho', host: 'smtp.zoho.com', port: 465, secure: true, dailyLimit: 300 },
  { name: 'Hostinger', host: 'smtp.hostinger.com', port: 465, secure: true, dailyLimit: 300 },
];

const STATE_BADGE: Record<SmtpAccount['state'], { label: string; variant: 'success' | 'warning' | 'danger' | 'muted' }> = {
  ready: { label: 'Ready', variant: 'success' },
  limit: { label: 'Limit reached', variant: 'warning' },
  paused: { label: 'Paused', variant: 'danger' },
  disabled: { label: 'Off', variant: 'muted' },
};

function toForm(a: SmtpAccount): FormState {
  return {
    label: a.label,
    fromName: a.fromName ?? '',
    fromEmail: a.fromEmail,
    host: a.host,
    port: String(a.port),
    secure: a.secure,
    username: a.username ?? '',
    password: '',
    dailyLimit: String(a.dailyLimit),
    readInbox: a.readInbox,
    imapHost: a.imapHost ?? '',
    imapPort: String(a.imapPort),
  };
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function Stat({ label, value, hint, children }: { label: string; value: string; hint?: string; children?: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {children}
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

export function SmtpSettings({ brandId }: { brandId: string }) {
  const forBrand = `?brandId=${encodeURIComponent(brandId)}`;
  const [data, setData] = useState<SmtpList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SmtpAccount | 'new' | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SmtpAccount | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<SmtpList>(`/api/smtp${forBrand}`));
      setLoadError(null);
    } catch (error) {
      setLoadError(message(error));
    }
  }, [forBrand]);

  useEffect(() => {
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  const call = async (path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
    const next = await api<SmtpList>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    setData(next);
    return next;
  };

  const openNew = () => {
    setForm(EMPTY_FORM);
    setEditing('new');
  };
  const openEdit = (a: SmtpAccount) => {
    setForm(toForm(a));
    setEditing(a);
  };

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    const payload = {
      label: form.label.trim() || form.fromEmail.trim(),
      fromName: form.fromName,
      fromEmail: form.fromEmail.trim(),
      host: form.host.trim(),
      port: Number(form.port),
      secure: form.secure,
      username: form.username,
      password: form.password || undefined,
      dailyLimit: Number(form.dailyLimit),
      readInbox: form.readInbox,
      imapHost: form.imapHost,
      imapPort: Number(form.imapPort) || 993,
    };
    setSaving(true);
    try {
      if (editing === 'new') {
        await call(`/api/smtp${forBrand}`, 'POST', payload);
        toast.success(`${payload.label} added`);
      } else if (editing) {
        await call(`/api/smtp/${editing.id}`, 'PATCH', payload);
        toast.success(`${payload.label} saved`);
      }
      setEditing(null);
    } catch (error) {
      toast.error(message(error));
    } finally {
      setSaving(false);
    }
  };

  const withBusy = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try {
      await fn();
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusyId(null);
    }
  };

  const test = (a: SmtpAccount) =>
    withBusy(a.id, async () => {
      const result = await api<{ ok: boolean; message: string }>(`/api/smtp/${a.id}/test`, { method: 'POST' });
      if (result.ok) toast.success(`${a.label}: ${result.message}`);
      else toast.error(`${a.label}: ${result.message}`);
      await load();
    });

  const move = (index: number, delta: number) => {
    if (!data) return;
    const ids = data.accounts.map((a) => a.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    void withBusy(ids[target]!, async () => {
      await call(`/api/smtp/reorder${forBrand}`, 'POST', { ids });
    });
  };

  const accounts = data?.accounts ?? [];
  const totals = data?.totals;
  const full = data ? accounts.length >= data.max : false;
  const usedPct = totals && totals.capacity ? Math.round((totals.sentLast24h / totals.capacity) * 100) : 0;
  const formValid = form.fromEmail.includes('@') && form.host.trim() && Number(form.port) > 0 && Number(form.dailyLimit) > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold tracking-[-0.01em]">SMTP accounts{data?.brand ? <span className="font-normal text-muted-foreground"> · {data.brand.name}</span> : null}</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            {data?.brand ? `${data.brand.name}'s approved emails go out only from these mailboxes, never from another brand's. ` : ''}Approved emails go out from the first account in this list that still has room today. When an account reaches its daily limit, or its server
            reports a sending limit, it is skipped for 24 hours and the next account takes over. Up to {data?.max ?? 30} accounts.
          </p>
        </div>
        <Button onClick={openNew} disabled={full || !data}>
          <Plus className="h-4 w-4" /> Add account
        </Button>
      </div>

      {loadError && (
        <Card className="border-red-200">
          <CardContent className="flex items-center gap-2 p-4 text-[13px] text-red-700">
            <CircleAlert className="h-4 w-4" /> Could not load SMTP accounts: {loadError}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {totals ? (
          <>
            <Stat label="Accounts" value={`${totals.accounts} / ${data!.max}`} hint={full ? 'All slots are in use' : `${data!.max - totals.accounts} slots free`} />
            <Stat label="Ready to send" value={String(totals.ready)} hint="Enabled, not paused, under the daily limit" />
            <Stat label="Sent in the last 24 hours" value={String(totals.sentLast24h)} hint={`of ${totals.capacity} total daily capacity`}>
              <Progress value={usedPct} />
            </Stat>
            <Stat label="Remaining today" value={String(totals.remaining)} hint="Across the accounts that are ready" />
          </>
        ) : (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[118px] rounded-xl" />)
        )}
      </div>

      <Card className="overflow-hidden">
        {data && accounts.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-50 text-brand-700">
              <Mail className="h-5 w-5" />
            </span>
            <div>
              <div className="text-sm font-medium">{data.brand ? `${data.brand.name} has no mailbox yet` : 'No SMTP accounts yet'}</div>
              <p className="mt-1 max-w-sm text-[13px] text-muted-foreground">
                Add the mailbox this brand sends from. Until then its approved drafts stay in the review queue. Add more to spread sending across accounts.
              </p>
            </div>
            <Button onClick={openNew}>
              <Plus className="h-4 w-4" /> Add the first account
            </Button>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-[72px]">Order</TableHead>
                <TableHead>Account</TableHead>
                <TableHead className="hidden lg:table-cell">Server</TableHead>
                <TableHead className="w-[200px]">Used today</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-[64px] text-center">On</TableHead>
                <TableHead className="w-[52px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data &&
                Array.from({ length: 3 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={7}>
                      <Skeleton className="h-8" />
                    </TableCell>
                  </TableRow>
                ))}
              {accounts.map((a, i) => {
                const badge = STATE_BADGE[a.state];
                const pct = Math.round((a.sentLast24h / a.dailyLimit) * 100);
                return (
                  <TableRow key={a.id} className={cn(!a.enabled && 'opacity-60')}>
                    <TableCell>
                      <div className="flex items-center gap-0.5">
                        <span className="w-5 text-center text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                        <Button variant="ghost" size="icon-sm" className="h-6 w-6" aria-label="Move up" disabled={i === 0 || busyId !== null} onClick={() => move(i, -1)}>
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="h-6 w-6"
                          aria-label="Move down"
                          disabled={i === accounts.length - 1 || busyId !== null}
                          onClick={() => move(i, 1)}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{a.label}</div>
                      <div className="text-xs text-muted-foreground">{a.fromName ? `${a.fromName} <${a.fromEmail}>` : a.fromEmail}</div>
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      <div className="font-mono text-xs">
                        {a.host}:{a.port}
                      </div>
                      <div className="text-xs text-muted-foreground">{a.secure ? 'SSL/TLS' : 'STARTTLS'}</div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-baseline justify-between text-xs">
                        <span className="tabular-nums">
                          {a.sentLast24h} / {a.dailyLimit}
                        </span>
                        <span className="tabular-nums text-muted-foreground">{a.remaining} left</span>
                      </div>
                      <Progress value={pct} className="mt-1.5" indicatorClassName={pct >= 100 ? 'bg-amber-500' : pct >= 80 ? 'bg-brand-400' : undefined} />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                        {a.pausedUntil && <span className="text-[11px] text-muted-foreground">until {new Date(a.pausedUntil).toLocaleString()}</span>}
                        {a.readInbox && (
                          <span className={cn('inline-flex max-w-[220px] items-center gap-1 truncate text-[11px]', a.imapError ? 'text-red-700' : 'text-muted-foreground')} title={a.imapError ?? undefined}>
                            <Mail className="h-3 w-3 shrink-0" />
                            <span className="truncate">{a.imapError ? a.imapError : a.imapCheckedAt ? `Inbox read ${relative(a.imapCheckedAt)}` : 'Inbox: first check soon'}</span>
                          </span>
                        )}
                        {a.lastError && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex max-w-[220px] cursor-help items-center gap-1 truncate text-[11px] text-red-700">
                                <CircleAlert className="h-3 w-3 shrink-0" />
                                <span className="truncate">{a.lastError}</span>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>
                              {a.lastError}
                              {a.lastErrorAt && <div className="mt-1 opacity-70">{relative(a.lastErrorAt)}</div>}
                            </TooltipContent>
                          </Tooltip>
                        )}
                        {!a.lastError && a.lastUsedAt && <span className="text-[11px] text-muted-foreground">last sent {relative(a.lastUsedAt)}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="text-center">
                      <Switch
                        checked={a.enabled}
                        disabled={busyId === a.id}
                        aria-label={a.enabled ? `Turn off ${a.label}` : `Turn on ${a.label}`}
                        onCheckedChange={(enabled) => withBusy(a.id, async () => void (await call(`/api/smtp/${a.id}`, 'PATCH', { enabled })))}
                      />
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${a.label}`} disabled={busyId === a.id}>
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => void test(a)}>
                            <PlugZap /> Test connection
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => openEdit(a)}>
                            <Pencil /> Edit
                          </DropdownMenuItem>
                          {(a.pausedUntil || a.lastError) && (
                            <DropdownMenuItem onSelect={() => withBusy(a.id, async () => void (await call(`/api/smtp/${a.id}/resume`, 'POST')))}>
                              <RotateCcw /> Resume now
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem className="text-red-700 focus:bg-red-50 focus:text-red-700" onSelect={() => setDeleting(a)}>
                            <Trash2 /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? 'Add SMTP account' : 'Edit SMTP account'}</DialogTitle>
            <DialogDescription>The password is stored encrypted and is never shown again.</DialogDescription>
          </DialogHeader>

          {editing === 'new' && (
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <Button
                  key={p.name}
                  variant="outline"
                  size="sm"
                  onClick={() => setForm((f) => ({ ...f, host: p.host, port: String(p.port), secure: p.secure, dailyLimit: String(p.dailyLimit) }))}
                >
                  {p.name}
                </Button>
              ))}
            </div>
          )}

          <form
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (formValid) void save();
            }}
          >
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="smtp-label">Name in this list</Label>
              <Input id="smtp-label" value={form.label} onChange={(e) => set('label', e.target.value)} placeholder="Outreach 1" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="smtp-from-name">Sender name</Label>
              <Input id="smtp-from-name" value={form.fromName} onChange={(e) => set('fromName', e.target.value)} placeholder={data?.brand?.name ?? 'Your brand'} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="smtp-from">Sender email</Label>
              <Input id="smtp-from" type="email" required value={form.fromEmail} onChange={(e) => set('fromEmail', e.target.value)} placeholder="editor@example.com" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="smtp-host">SMTP host</Label>
              <Input id="smtp-host" required value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="smtp.gmail.com" />
            </div>
            <div className="grid grid-cols-[1fr_auto] items-end gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="smtp-port">Port</Label>
                <Input id="smtp-port" inputMode="numeric" required value={form.port} onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))} />
              </div>
              <div className="flex h-9 items-center gap-2">
                <Switch
                  id="smtp-secure"
                  checked={form.secure}
                  onCheckedChange={(secure) => setForm((f) => ({ ...f, secure, port: secure && f.port === '587' ? '465' : !secure && f.port === '465' ? '587' : f.port }))}
                />
                <Label htmlFor="smtp-secure">SSL</Label>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="smtp-user">Username</Label>
              <Input id="smtp-user" autoComplete="off" value={form.username} onChange={(e) => set('username', e.target.value)} placeholder="Usually the email address" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="smtp-pass">Password or app password</Label>
              <Input
                id="smtp-pass"
                type="password"
                autoComplete="new-password"
                value={form.password}
                onChange={(e) => set('password', e.target.value)}
                placeholder={editing !== 'new' && editing?.hasPassword ? 'Leave blank to keep the saved one' : ''}
              />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="smtp-limit">Daily sending limit</Label>
              <Input id="smtp-limit" inputMode="numeric" required value={form.dailyLimit} onChange={(e) => set('dailyLimit', e.target.value.replace(/\D/g, ''))} className="sm:w-40" />
              <p className="text-xs text-muted-foreground">Emails this account may send in any 24 hours. Set it a little below your provider&apos;s limit.</p>
            </div>
            <div className="grid gap-3 rounded-lg bg-muted/50 p-3 ring-1 ring-inset ring-border sm:col-span-2">
              <div className="flex items-start gap-3">
                <Switch id="smtp-read-inbox" checked={form.readInbox} onCheckedChange={(readInbox) => set('readInbox', readInbox)} />
                <div className="grid gap-0.5">
                  <Label htmlFor="smtp-read-inbox">Read this inbox</Label>
                  <p className="text-xs text-muted-foreground">
                    New emails show up in Marketing → Inbox with a reply the agent drafted; nothing is sent until you approve it. Bounces and unsubscribe requests go on the do-not-email list.
                    Uses the same login over IMAP; emails stay unread in the mailbox.
                  </p>
                </div>
              </div>
              {form.readInbox && (
                <div className="grid grid-cols-[1fr_7rem] gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="smtp-imap-host">IMAP host</Label>
                    <Input id="smtp-imap-host" value={form.imapHost} onChange={(e) => set('imapHost', e.target.value)} placeholder={guessImapHost(form.host)} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="smtp-imap-port">IMAP port</Label>
                    <Input id="smtp-imap-port" inputMode="numeric" value={form.imapPort} onChange={(e) => set('imapPort', e.target.value.replace(/\D/g, ''))} />
                  </div>
                  {/gmail/i.test(form.host) && <p className="col-span-2 text-xs text-amber-700">Gmail: turn IMAP on in Gmail settings and use an app password.</p>}
                </div>
              )}
            </div>
            <DialogFooter className="sm:col-span-2">
              <Button variant="outline" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!formValid || saving}>
                {saving ? 'Saving…' : editing === 'new' ? 'Add account' : 'Save changes'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.label}?</AlertDialogTitle>
            <AlertDialogDescription>The account and its sending history are removed. Emails will go out from the other accounts.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const target = deleting;
                if (target) void withBusy(target.id, async () => void (await call(`/api/smtp/${target.id}`, 'DELETE')));
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
