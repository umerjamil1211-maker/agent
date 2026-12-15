'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CircleAlert, CircleCheck, ExternalLink, Loader2, MessageCircle, Minus, PlugZap, Plus, Send, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { relative } from '@/lib/format';
import type { WhatsAppSettingsInfo } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Progress } from './ui/progress';
import { Skeleton } from './ui/skeleton';
import { Switch } from './ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

interface FormState {
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
  apiVersion: string;
  templateName: string;
  templateLanguage: string;
  bodyParams: string[];
  dailyLimit: string;
}

const SAMPLE: Record<string, string> = {
  firstName: 'Sara',
  name: 'Dr Sara Ali',
  paperTitle: 'Gut microbiota in early childhood',
  journal: 'Frontiers in Pediatrics',
  institution: 'Aga Khan University',
};

function toForm(s: WhatsAppSettingsInfo): FormState {
  return {
    phoneNumberId: s.phoneNumberId ?? '',
    businessAccountId: s.businessAccountId ?? '',
    accessToken: '',
    apiVersion: s.apiVersion,
    templateName: s.templateName ?? '',
    templateLanguage: s.templateLanguage,
    bodyParams: s.bodyParams,
    dailyLimit: String(s.dailyLimit),
  };
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const selectClass =
  'h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50';

function Stat({ label, value, hint, children }: { label: string; value: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {children}
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

export function WhatsAppSettings({ brandId }: { brandId: string }) {
  const forBrand = `?brandId=${encodeURIComponent(brandId)}`;
  const [data, setData] = useState<WhatsAppSettingsInfo | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'save' | 'test' | 'toggle' | 'send'>(null);
  const [testNumber, setTestNumber] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const load = useCallback(async (resetForm = false) => {
    try {
      const next = await api<WhatsAppSettingsInfo>(`/api/whatsapp${forBrand}`);
      setData(next);
      setForm((f) => (f && !resetForm ? f : toForm(next)));
      setLoadError(null);
    } catch (error) {
      setLoadError(message(error));
    }
  }, [forBrand]);

  useEffect(() => {
    void load(true);
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const dirty = useMemo(() => {
    if (!data || !form) return false;
    const base = toForm(data);
    return JSON.stringify({ ...form, accessToken: '' }) !== JSON.stringify(base) || form.accessToken !== '';
  }, [data, form]);

  if (!form) {
    return (
      <div className="space-y-6">
        {loadError ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>Could not load WhatsApp settings</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : (
          <>
            <Skeleton className="h-16 rounded-xl" />
            <div className="grid gap-4 sm:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-[110px] rounded-xl" />
              ))}
            </div>
            <Skeleton className="h-[420px] rounded-xl" />
          </>
        )}
      </div>
    );
  }

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));

  const save = async () => {
    setBusy('save');
    try {
      const next = await api<WhatsAppSettingsInfo>(`/api/whatsapp${forBrand}`, {
        method: 'PUT',
        body: JSON.stringify({
          phoneNumberId: form.phoneNumberId.trim(),
          businessAccountId: form.businessAccountId.trim(),
          accessToken: form.accessToken.trim() || undefined,
          apiVersion: form.apiVersion.trim(),
          templateName: form.templateName.trim(),
          templateLanguage: form.templateLanguage.trim(),
          bodyParams: form.bodyParams,
          dailyLimit: Number(form.dailyLimit),
        }),
      });
      setData(next);
      setForm(toForm(next));
      setTestResult(null);
      toast.success('WhatsApp settings saved');
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (enabled: boolean) => {
    setBusy('toggle');
    try {
      const next = await api<WhatsAppSettingsInfo>(`/api/whatsapp${forBrand}`, { method: 'PUT', body: JSON.stringify({ enabled }) });
      setData(next);
      toast.success(enabled ? 'WhatsApp is on: approved emails also go out on WhatsApp to authors who agreed' : 'WhatsApp is off');
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy('test');
    try {
      const result = await api<{ ok: boolean; message: string; settings: WhatsAppSettingsInfo }>(`/api/whatsapp/test${forBrand}`, { method: 'POST' });
      setData(result.settings);
      setTestResult({ ok: result.ok, message: result.message });
    } catch (error) {
      setTestResult({ ok: false, message: message(error) });
    } finally {
      setBusy(null);
    }
  };

  const sendTest = async () => {
    setBusy('send');
    try {
      const result = await api<{ ok: boolean; message: string; settings: WhatsAppSettingsInfo }>(`/api/whatsapp/test-send${forBrand}`, {
        method: 'POST',
        body: JSON.stringify({ to: testNumber }),
      });
      setData(result.settings);
      toast.success(result.message);
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(null);
    }
  };

  const s = data!;
  const status = s.ready ? { label: 'On', variant: 'success' as const } : s.configured ? { label: 'Off', variant: 'muted' as const } : { label: 'Not set up', variant: 'warning' as const };
  const usedPct = s.dailyLimit ? Math.min(100, Math.round((s.sentLast24h / s.dailyLimit) * 100)) : 0;
  const formValid = form.phoneNumberId.trim() !== '' && form.templateName.trim() !== '' && Number(form.dailyLimit) > 0 && (s.hasToken || form.accessToken.trim() !== '');
  const sourceLabel = (key: string) => s.paramSources.find((p) => p.key === key)?.label ?? key;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold tracking-[-0.01em]">WhatsApp Business<span className="font-normal text-muted-foreground"> · {s.brand.name}</span></h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            Each brand has its own business number. When this is on, approving one of {s.brand.name}&apos;s drafts sends the email and then a WhatsApp message from this number. WhatsApp only allows an approved
            template for the first message, so the text comes from the template you set below, filled with the lead&apos;s details.
          </p>
        </div>
        <label className={cn('flex items-center gap-3 rounded-lg border px-3.5 py-2.5', s.ready ? 'border-brand-200 bg-brand-50' : 'border-border bg-card')}>
          <span className="text-[13px] font-medium">Send on WhatsApp</span>
          <Switch
            checked={s.enabled}
            disabled={busy !== null || (!s.enabled && !s.configured)}
            onCheckedChange={(v) => void toggle(v)}
            aria-label="Send on WhatsApp"
          />
        </label>
      </div>

      <Alert variant="warning">
        <ShieldCheck />
        <AlertTitle>Only people who agreed get a WhatsApp message</AlertTitle>
        <AlertDescription>
          A number printed on a website is not permission. WhatsApp requires the person&apos;s opt-in, and messaging people who did not agree gets the
          business number blocked and banned. A lead qualifies when you mark &ldquo;Agreed to WhatsApp&rdquo; in its details, or when they replied by email.
          Everyone else still gets the email only.
        </AlertDescription>
      </Alert>

      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Status" value={<Badge variant={status.variant}>{status.label}</Badge>} hint={s.ready ? 'Approved drafts also go out on WhatsApp' : s.configured ? 'Switch it on to start sending' : 'Fill in the connection and template'} />
        <Stat label="Sent in the last 24 hours" value={`${s.sentLast24h} / ${s.dailyLimit}`} hint="Your daily limit; Meta also limits new numbers">
          <Progress value={usedPct} />
        </Stat>
        <Stat
          label="Business number"
          value={s.displayPhone ?? '—'}
          hint={s.verifiedName ? `${s.verifiedName}${s.lastTestedAt ? ` · checked ${relative(s.lastTestedAt)}` : ''}` : 'Shown after a successful test'}
        />
      </div>

      {s.lastError && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>Last WhatsApp error{s.lastErrorAt ? ` · ${relative(s.lastErrorAt)}` : ''}</AlertTitle>
          <AlertDescription>{s.lastError}</AlertDescription>
        </Alert>
      )}

      <form
        className="grid items-start gap-6 xl:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (formValid && dirty) void save();
        }}
      >
        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Connection</CardTitle>
            <CardDescription>
              From Meta for Developers → your app → WhatsApp → API Setup.{' '}
              <a
                href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started"
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-brand-700 underline underline-offset-2"
              >
                Setup guide <ExternalLink className="h-3 w-3" />
              </a>
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="wa-phone-id">Phone number ID</Label>
              <Input id="wa-phone-id" inputMode="numeric" value={form.phoneNumberId} onChange={(e) => set('phoneNumberId', e.target.value.replace(/\D/g, ''))} placeholder="106540352242922" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wa-waba">
                WhatsApp Business account ID <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input id="wa-waba" inputMode="numeric" value={form.businessAccountId} onChange={(e) => set('businessAccountId', e.target.value.replace(/\D/g, ''))} placeholder="Lets the test check the template" />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="wa-token">Access token</Label>
              <Input
                id="wa-token"
                type="password"
                autoComplete="new-password"
                value={form.accessToken}
                onChange={(e) => set('accessToken', e.target.value)}
                placeholder={s.hasToken ? 'Saved. Leave blank to keep it' : 'Permanent System User token'}
              />
              <p className="text-xs text-muted-foreground">
                Use a permanent token from a System User with the whatsapp_business_messaging permission; the temporary one expires in 24 hours. Stored
                encrypted, never shown again.
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wa-version">Graph API version</Label>
              <Input id="wa-version" value={form.apiVersion} onChange={(e) => set('apiVersion', e.target.value)} className="sm:w-32" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Message template</CardTitle>
            <CardDescription>Create it in WhatsApp Manager → Message templates, and wait until it is approved.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="wa-template">Template name</Label>
              <Input id="wa-template" value={form.templateName} onChange={(e) => set('templateName', e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))} placeholder="paper_outreach" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wa-lang">Language code</Label>
              <Input id="wa-lang" value={form.templateLanguage} onChange={(e) => set('templateLanguage', e.target.value)} placeholder="en" className="sm:w-32" />
            </div>

            <fieldset className="grid gap-2 sm:col-span-2">
              <legend className="mb-1.5 text-sm font-medium">Template variables</legend>
              <p className="mb-1 text-xs text-muted-foreground">What fills each {'{{n}}'} in the template body, in order. Must match the number of variables in the template.</p>
              {form.bodyParams.map((key, i) => (
                <div key={i} className="grid grid-cols-[44px_minmax(0,1fr)_36px] items-center gap-2 sm:grid-cols-[44px_minmax(0,1fr)_minmax(0,1fr)_36px]">
                  <span className="font-mono text-[13px] text-muted-foreground">{`{{${i + 1}}}`}</span>
                  <select
                    aria-label={`Variable ${i + 1}`}
                    className={selectClass}
                    value={key}
                    onChange={(e) => set('bodyParams', form.bodyParams.map((k, j) => (j === i ? e.target.value : k)))}
                  >
                    {s.paramSources.map((p) => (
                      <option key={p.key} value={p.key} className="bg-card">
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <span className="hidden truncate text-xs text-muted-foreground sm:block" title={SAMPLE[key]}>
                    e.g. {SAMPLE[key]}
                  </span>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove variable ${i + 1}`} onClick={() => set('bodyParams', form.bodyParams.filter((_, j) => j !== i))}>
                    <Minus className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <div>
                <Button type="button" variant="outline" size="sm" disabled={form.bodyParams.length >= 10} onClick={() => set('bodyParams', [...form.bodyParams, 'paperTitle'])}>
                  <Plus className="h-4 w-4" /> Add variable
                </Button>
              </div>
            </fieldset>

            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="wa-limit">Daily limit</Label>
              <Input id="wa-limit" inputMode="numeric" value={form.dailyLimit} onChange={(e) => set('dailyLimit', e.target.value.replace(/\D/g, ''))} className="sm:w-40" />
              <p className="text-xs text-muted-foreground">New business numbers may start 250 conversations a day; the limit grows as quality stays high.</p>
            </div>

            <div className="rounded-lg bg-muted/40 p-3 text-[12.5px] leading-relaxed text-muted-foreground sm:col-span-2">
              <div className="mb-1 font-medium text-foreground">Example template body (category: Marketing)</div>
              Dear {'{{1}}'}, I saw &ldquo;{'{{2}}'}&rdquo; and sent you an email from {s.brand.name} about it. Reply here if WhatsApp is easier for
              you. Reply STOP to opt out.
              <div className="mt-2">
                Preview with these settings:{' '}
                <span className="text-foreground">{form.bodyParams.map((k, i) => `{{${i + 1}}} = ${sourceLabel(k)}`).join(', ') || 'no variables'}</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center justify-between gap-3 xl:col-span-2">
          <div className="min-h-5 text-[13px]">
            {testResult && (
              <span className={cn('inline-flex items-start gap-1.5', testResult.ok ? 'text-brand-700' : 'text-red-700')}>
                {testResult.ok ? <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" /> : <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
                {testResult.message}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy !== null || dirty || !s.hasToken || !s.phoneNumberId} onClick={() => void test()} title={dirty ? 'Save first' : undefined}>
              {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} Test connection
            </Button>
            <Button type="submit" disabled={busy !== null || !dirty || !formValid}>
              {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save settings
            </Button>
          </div>
        </div>
      </form>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Send a test message</CardTitle>
            <CardDescription>Sends the template with sample values to your own number. During Meta&apos;s test mode, the number must be on the app&apos;s allowed list.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void sendTest();
              }}
            >
              <Input aria-label="Your WhatsApp number" type="tel" value={testNumber} onChange={(e) => setTestNumber(e.target.value)} placeholder="+92 300 1234567" />
              <Button type="submit" disabled={busy !== null || !s.configured || dirty || testNumber.replace(/\D/g, '').length < 8}>
                {busy === 'send' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle className="text-[15px]">Recent WhatsApp messages</CardTitle>
          </CardHeader>
          {s.recent.length === 0 ? (
            <CardContent className="flex items-center gap-3 pb-8 text-[13px] text-muted-foreground">
              <MessageCircle className="h-4 w-4" /> Nothing sent yet.
            </CardContent>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>To</TableHead>
                  <TableHead>Author</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead className="text-right">When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.recent.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="font-mono text-xs">+{m.to}</TableCell>
                    <TableCell className="text-[13px]">{m.lead?.name ?? <span className="text-muted-foreground">test</span>}</TableCell>
                    <TableCell>
                      {m.status === 'SENT' ? (
                        <Badge variant="success">Sent</Badge>
                      ) : (
                        <span className="flex max-w-[360px] items-start gap-1 text-[12px] text-red-700" title={m.error ?? undefined}>
                          <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" />
                          <span className="line-clamp-2">{m.error ?? 'Failed'}</span>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground">{relative(m.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>
    </div>
  );
}
