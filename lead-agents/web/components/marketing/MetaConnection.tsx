'use client';

import { useState } from 'react';
import { ChevronRight, CircleAlert, CircleCheck, ExternalLink, Loader2, PlugZap, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { relative } from '@/lib/format';
import { errorText, marketing, type MetaSettings } from '@/lib/marketing';
import { IconFacebook, IconInstagram } from '../icons';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';

/** Sends the browser to Facebook's own sign-in for this brand; it comes back to the dashboard. */
export async function startFacebookSignIn(brandId: string, onBusy?: (busy: boolean) => void) {
  onBusy?.(true);
  try {
    const { url } = await marketing.connectMeta(brandId);
    window.location.href = url;
  } catch (error) {
    toast.error(errorText(error));
    onBusy?.(false);
  }
}

const selectClass = 'h-9 w-full rounded-md border bg-card px-2 text-[13px] disabled:opacity-60';

/**
 * The brand's Facebook Page, the Instagram account linked to it, and the ad account.
 * "Continue with Facebook" (Meta's official sign-in) does it in one step; a pasted System User token still works.
 */
export function MetaConnection({ brandId, settings, onChange }: { brandId: string; settings: MetaSettings; onChange: (s: MetaSettings) => void }) {
  const [busy, setBusy] = useState<'connect' | 'pick' | 'disconnect' | 'save' | 'test' | null>(null);
  const viaOAuth = settings.connectedVia === 'oauth' && settings.hasToken;
  const expired = Boolean(settings.tokenExpiresAt && new Date(settings.tokenExpiresAt).getTime() < Date.now());

  const saveAndTest = async (body: Parameters<typeof marketing.saveMeta>[1], kind: 'pick' | 'save') => {
    setBusy(kind);
    try {
      onChange(await marketing.saveMeta(brandId, body));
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

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      onChange(await marketing.disconnectMeta(brandId));
      toast.success('Facebook and Instagram disconnected');
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const pickedPage = settings.pages.find((p) => p.id === settings.pageId);

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <IconFacebook size={16} className="text-[#1877F2]" />
            <IconInstagram size={15} className="text-[#E1306C]" />
            Facebook &amp; Instagram
          </CardTitle>
          <CardDescription>
            Sign in with Facebook once: it connects the Page the agent posts and replies as, the Instagram account linked to that Page, and the ad account for ads.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Status settings={settings} expired={expired} />

          {!settings.appConfigured && (
            <div className="flex gap-2.5 rounded-lg bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800 ring-1 ring-inset ring-amber-200">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                “Continue with Facebook” needs the Meta app on the server: put <code className="rounded bg-white/60 px-1">META_APP_ID</code> and{' '}
                <code className="rounded bg-white/60 px-1">META_APP_SECRET</code> in <code className="rounded bg-white/60 px-1">server/.env</code> and restart the API (steps on the right).
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startFacebookSignIn(brandId, (b) => setBusy(b ? 'connect' : null))}
              disabled={busy !== null || !settings.appConfigured}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#1877F2] px-4 text-[14px] font-semibold text-white shadow-sm transition-colors hover:bg-[#166FE5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1877F2]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'connect' ? <Loader2 className="h-4 w-4 animate-spin" /> : <IconFacebook size={18} />}
              {settings.hasToken && !expired ? 'Connect again with Facebook' : 'Continue with Facebook'}
            </button>
            {settings.hasToken && (
              <Button variant="outline" onClick={disconnect} disabled={busy !== null}>
                {busy === 'disconnect' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Unplug className="h-4 w-4" />} Disconnect
              </Button>
            )}
          </div>

          {viaOAuth && (settings.pages.length > 0 || settings.adAccounts.length > 0) && (
            <div className="grid gap-4 rounded-lg border bg-muted/30 p-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="meta-page">Facebook Page</Label>
                <select
                  id="meta-page"
                  className={selectClass}
                  value={settings.pageId ?? ''}
                  disabled={busy !== null}
                  onChange={(e) => void saveAndTest({ pageId: e.target.value }, 'pick')}
                >
                  {!settings.pageId && <option value="">Choose a Page</option>}
                  {settings.pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.instagramUsername ? ` · Instagram @${p.instagramUsername}` : ' · no Instagram'}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">
                  {pickedPage && !pickedPage.instagramUserId
                    ? 'No Instagram professional account is linked to this Page: link it in the Page’s settings, then connect again.'
                    : 'Instagram comes with the Page it is linked to.'}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-ads">Ad account (for ads only)</Label>
                <select
                  id="meta-ads"
                  className={selectClass}
                  value={settings.adAccountId?.replace(/^act_/i, '') ?? ''}
                  disabled={busy !== null}
                  onChange={(e) => void saveAndTest({ adAccountId: e.target.value }, 'pick')}
                >
                  <option value="">No ad account (posts and inbox only)</option>
                  {settings.adAccounts.map((a) => (
                    <option key={a.id} value={a.id} disabled={!a.active}>
                      {a.name} ({a.currency}){a.active ? '' : ' · not active'}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">{settings.adAccounts.length ? 'Campaigns are always created paused.' : 'This Facebook account has no ad account.'}</p>
              </div>
              {busy === 'pick' && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground sm:col-span-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving and checking the connection…
                </div>
              )}
            </div>
          )}

          <ManualToken brandId={brandId} settings={settings} busy={busy} onSave={(body) => saveAndTest(body, 'save')} onTest={async () => {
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
          }} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">Set up the Meta app (once)</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-4 text-[13px] leading-relaxed text-muted-foreground">
            <li>
              Create a <span className="font-medium text-foreground">Business</span> app at developers.facebook.com and add{' '}
              <span className="font-medium text-foreground">Facebook Login for Business</span>.
            </li>
            <li>
              Facebook Login → Settings → Valid OAuth Redirect URIs: add <code className="break-all rounded bg-muted px-1 text-[12px]">{settings.redirectUrl}</code>
            </li>
            <li>
              Give the app the Pages, Instagram and (for ads) Marketing API permissions:{' '}
              {settings.scopesWanted.map((perm, i, all) => (
                <span key={perm}>
                  <code className="rounded bg-muted px-1 text-[12px]">{perm}</code>
                  {i < all.length - 1 ? ', ' : ''}
                </span>
              ))}
              .
            </li>
            <li>
              App settings → Basic: copy the App ID and App Secret into <code className="rounded bg-muted px-1 text-[12px]">server/.env</code> as{' '}
              <code className="rounded bg-muted px-1 text-[12px]">META_APP_ID</code> and <code className="rounded bg-muted px-1 text-[12px]">META_APP_SECRET</code>, restart the API, then press Continue with Facebook.
            </li>
            <li>Link your Instagram professional account to the Facebook Page (Page settings → Linked accounts) so it connects too.</li>
          </ol>
          <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[13px] text-brand-600 hover:underline">
            Open Meta for Developers <ExternalLink className="h-3 w-3" />
          </a>
          <p className="mt-4 rounded-md bg-muted px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            While the app is in development mode only people with a role on it (admins, developers, testers) can sign in; Meta&apos;s App Review opens it to everyone. The token is stored
            encrypted and a Facebook sign-in lasts about 60 days. Campaigns are always created paused, and replies go out only when you press Approve and send.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

/** The older way: a System User token from Business Settings (it does not expire). */
function ManualToken({
  settings,
  busy,
  onSave,
  onTest,
}: {
  brandId: string;
  settings: MetaSettings;
  busy: string | null;
  onSave: (body: Partial<{ adAccountId: string; pageId: string; accessToken: string; apiVersion: string }>) => Promise<void>;
  onTest: () => Promise<void>;
}) {
  const [form, setForm] = useState({ adAccountId: settings.adAccountId ?? '', pageId: settings.pageId ?? '', accessToken: '', apiVersion: settings.apiVersion });
  const manual = settings.connectedVia === 'manual';
  return (
    <details className="group rounded-lg border" open={manual && !settings.connected}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2.5 text-[13px] font-medium text-muted-foreground hover:text-foreground">
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
        Connect with a token instead (System User token)
      </summary>
      <div className="space-y-4 border-t px-3 py-3">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="adAccountId" label="Ad account ID (for ads only)" hint="Ads Manager → account menu, e.g. act_1234567890. Leave empty for posts and inbox only.">
            <Input id="adAccountId" value={form.adAccountId} onChange={(e) => setForm({ ...form, adAccountId: e.target.value })} placeholder="act_1234567890" />
          </Field>
          <Field id="pageId" label="Facebook Page ID" hint="Page → About → Page transparency">
            <Input id="pageId" value={form.pageId} onChange={(e) => setForm({ ...form, pageId: e.target.value })} placeholder="1029384756" />
          </Field>
        </div>
        <Field id="token" label="Access token" hint={settings.hasToken ? 'Saved and encrypted. Leave empty to keep it.' : 'Business Settings → Users → System users → Generate token (does not expire).'}>
          <Input id="token" type="password" autoComplete="off" value={form.accessToken} onChange={(e) => setForm({ ...form, accessToken: e.target.value })} placeholder={settings.hasToken ? '••••••••••••' : 'EAAG…'} />
        </Field>
        <Field id="apiVersion" label="Graph API version">
          <Input id="apiVersion" className="max-w-[140px]" value={form.apiVersion} onChange={(e) => setForm({ ...form, apiVersion: e.target.value })} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={async () => {
              await onSave({ ...form, accessToken: form.accessToken || undefined });
              setForm((f) => ({ ...f, accessToken: '' }));
            }}
            disabled={busy !== null}
          >
            {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} Save and test
          </Button>
          <Button variant="outline" onClick={() => void onTest()} disabled={busy !== null || !settings.pageId || !settings.hasToken}>
            {busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" />} Test again
          </Button>
        </div>
      </div>
    </details>
  );
}

function Status({ settings, expired }: { settings: MetaSettings; expired: boolean }) {
  if (expired) {
    return (
      <div className="flex gap-2.5 rounded-lg bg-red-50 px-3 py-2.5 text-[13px] text-red-700 ring-1 ring-inset ring-red-200">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <div>The Facebook sign-in expired (it lasts about 60 days): press Continue with Facebook again.</div>
      </div>
    );
  }
  if (settings.connected) {
    return (
      <div className="flex gap-2.5 rounded-lg bg-brand-50 px-3 py-2.5 text-[13px] ring-1 ring-inset ring-brand-200">
        <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
        <div>
          <div className="font-medium text-brand-800">
            Connected{settings.connectedName ? ` as ${settings.connectedName}` : ''} · Page {settings.pageName}
          </div>
          <div className="text-brand-700">
            {settings.instagramUsername ? `Instagram @${settings.instagramUsername}` : 'No Instagram linked to the Page'}
            {settings.adAccountId ? ` · ${settings.accountName} (${settings.currency})` : ' · no ad account'}
            {settings.lastTestedAt && ` · checked ${relative(settings.lastTestedAt)}`}
            {settings.tokenExpiresAt && ` · renew by ${new Date(settings.tokenExpiresAt).toLocaleDateString()}`}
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
