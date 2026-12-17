'use client';

import { useState } from 'react';
import { CircleAlert, CircleCheck, ExternalLink, Loader2, PlugZap } from 'lucide-react';
import { toast } from 'sonner';
import { relative } from '@/lib/format';
import { errorText, marketing, type MetaSettings } from '@/lib/marketing';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';

/** The brand's Facebook ad account, Page and token. Tested before any campaign can go to Meta. */
export function MetaConnection({ brandId, settings, onChange }: { brandId: string; settings: MetaSettings; onChange: (s: MetaSettings) => void }) {
  const [form, setForm] = useState({ adAccountId: settings.adAccountId ?? '', pageId: settings.pageId ?? '', accessToken: '', apiVersion: settings.apiVersion });
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);

  const save = async () => {
    setBusy('save');
    try {
      const saved = await marketing.saveMeta(brandId, { ...form, accessToken: form.accessToken || undefined });
      onChange(saved);
      setForm((f) => ({ ...f, accessToken: '' }));
      const tested = await marketing.testMeta(brandId);
      onChange(tested.settings);
      if (tested.ok) toast.success(tested.message);
      else toast.error(tested.message);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy('test');
    try {
      const tested = await marketing.testMeta(brandId);
      onChange(tested.settings);
      if (tested.ok) toast.success(tested.message);
      else toast.error(tested.message);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">Meta connection</CardTitle>
          <CardDescription>The Facebook Page (with its linked Instagram) the agent posts and replies as, and the ad account that pays for ads (only needed for ads).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Status settings={settings} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="adAccountId" label="Ad account ID (for ads only)" hint="Ads Manager → account menu, e.g. act_1234567890. Leave empty for posts and inbox only.">
              <Input id="adAccountId" value={form.adAccountId} onChange={(e) => setForm({ ...form, adAccountId: e.target.value })} placeholder="act_1234567890" />
            </Field>
            <Field id="pageId" label="Facebook Page ID" hint="Page → About → Page transparency">
              <Input id="pageId" value={form.pageId} onChange={(e) => setForm({ ...form, pageId: e.target.value })} placeholder="1029384756" />
            </Field>
          </div>
          <Field id="token" label="Access token" hint={settings.hasToken ? 'Saved and encrypted. Leave empty to keep it.' : 'A System User token from Business Settings (does not expire).'}>
            <Input id="token" type="password" autoComplete="off" value={form.accessToken} onChange={(e) => setForm({ ...form, accessToken: e.target.value })} placeholder={settings.hasToken ? '••••••••••••' : 'EAAG…'} />
          </Field>
          <Field id="apiVersion" label="Graph API version">
            <Input id="apiVersion" className="max-w-[140px]" value={form.apiVersion} onChange={(e) => setForm({ ...form, apiVersion: e.target.value })} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={busy !== null}>
              {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} Save and test
            </Button>
            <Button variant="outline" onClick={test} disabled={busy !== null || !settings.pageId || !settings.hasToken}>
              {busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" />} Test again
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">How to get these</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-4 text-[13px] leading-relaxed text-muted-foreground">
            <li>Open Meta Business Settings and add the ad account and the Facebook Page to your business.</li>
            <li>Link your Instagram professional account to the Page (Page settings → Linked accounts).</li>
            <li>
              Users → System users → Add, give it the ad account and the Page, then <span className="font-medium text-foreground">Generate token</span> with{' '}
              {[
                'pages_show_list',
                'pages_manage_posts',
                'pages_read_engagement',
                'pages_manage_engagement',
                'pages_messaging',
                'instagram_basic',
                'instagram_content_publish',
                'instagram_manage_comments',
                'instagram_manage_messages',
                'ads_management',
              ].map((perm, i, all) => (
                <span key={perm}>
                  <code className="rounded bg-muted px-1 text-[12px]">{perm}</code>
                  {i < all.length - 1 ? ', ' : ''}
                </span>
              ))}
              . The engagement, messaging and manage_comments ones let the agent answer comments and messages; ads_management only for ads.
            </li>
            <li>Paste the IDs and token here and press Save and test.</li>
          </ol>
          <a href="https://business.facebook.com/settings" target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[13px] text-brand-600 hover:underline">
            Open Business Settings <ExternalLink className="h-3 w-3" />
          </a>
          <p className="mt-4 rounded-md bg-muted px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            The token is stored encrypted. Campaigns are always created paused; nothing spends until you press Go live. Replies to comments and messages go out only when you press Approve and send; Meta allows message replies within 24 hours of the person&apos;s last message.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function Status({ settings }: { settings: MetaSettings }) {
  if (settings.connected) {
    return (
      <div className="flex gap-2.5 rounded-lg bg-brand-50 px-3 py-2.5 text-[13px] ring-1 ring-inset ring-brand-200">
        <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
        <div>
          <div className="font-medium text-brand-800">
            Connected · {settings.accountName} ({settings.currency})
          </div>
          <div className="text-brand-700">
            Page {settings.pageName}
            {settings.instagramUsername ? ` · Instagram @${settings.instagramUsername}` : ' · no Instagram linked'}
            {settings.lastTestedAt && ` · tested ${relative(settings.lastTestedAt)}`}
          </div>
        </div>
      </div>
    );
  }
  if (settings.lastError) {
    return (
      <div className="flex gap-2.5 rounded-lg bg-red-50 px-3 py-2.5 text-[13px] ring-1 ring-inset ring-red-200">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
        <div className="text-red-700">{settings.lastError}</div>
      </div>
    );
  }
  return null;
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
