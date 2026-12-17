'use client';

import { useState } from 'react';
import { CircleAlert, CircleCheck, ExternalLink, Loader2, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { relative } from '@/lib/format';
import { errorText, marketing, type LinkedInSettings } from '@/lib/marketing';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { IconLinkedIn } from '../icons';
import { Label } from '../ui/label';

/** The brand's LinkedIn account (OAuth), and the company page the agent posts and replies as. */
export function LinkedInConnection({ brandId, settings, onChange }: { brandId: string; settings: LinkedInSettings; onChange: (s: LinkedInSettings) => void }) {
  const [busy, setBusy] = useState<'connect' | 'page' | 'disconnect' | null>(null);

  const connect = async () => {
    setBusy('connect');
    try {
      const { url } = await marketing.connectLinkedIn(brandId);
      window.location.href = url;
    } catch (error) {
      toast.error(errorText(error));
      setBusy(null);
    }
  };

  const pickPage = async (urn: string) => {
    setBusy('page');
    try {
      onChange(await marketing.pickLinkedInPage(brandId, urn));
      toast.success('Company page chosen');
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      onChange(await marketing.disconnectLinkedIn(brandId));
      toast.success('LinkedIn disconnected');
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const expired = settings.expiresAt && new Date(settings.expiresAt).getTime() < Date.now();

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <IconLinkedIn size={16} className="text-sky-700" /> LinkedIn
          </CardTitle>
          <CardDescription>Sign in with the LinkedIn account the agent posts as. With page access it also posts as the company page and answers comments on its posts.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!settings.appConfigured ? (
            <div className="flex gap-2.5 rounded-lg bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800 ring-1 ring-inset ring-amber-200">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                The LinkedIn app is not set up on the server yet: put <code className="rounded bg-white/60 px-1">LINKEDIN_CLIENT_ID</code> and{' '}
                <code className="rounded bg-white/60 px-1">LINKEDIN_CLIENT_SECRET</code> in <code className="rounded bg-white/60 px-1">server/.env</code> and restart the API (see the steps on the right).
              </div>
            </div>
          ) : settings.connected && !expired ? (
            <div className="flex gap-2.5 rounded-lg bg-brand-50 px-3 py-2.5 text-[13px] ring-1 ring-inset ring-brand-200">
              <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
              <div>
                <div className="font-medium text-brand-800">Connected as {settings.memberName ?? 'your LinkedIn account'}</div>
                <div className="text-brand-700">
                  {settings.organizationName ? `Company page ${settings.organizationName}` : settings.pagesEnabled ? 'No company page found for this account' : 'Profile posts only (page access is off)'}
                  {settings.connectedAt && ` · connected ${relative(settings.connectedAt)}`}
                  {settings.expiresAt && ` · renew by ${new Date(settings.expiresAt).toLocaleDateString()}`}
                </div>
              </div>
            </div>
          ) : (
            (settings.lastError || expired) && (
              <div className="flex gap-2.5 rounded-lg bg-red-50 px-3 py-2.5 text-[13px] text-red-700 ring-1 ring-inset ring-red-200">
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div>{expired ? 'The connection expired (LinkedIn tokens last 60 days): connect again.' : settings.lastError}</div>
              </div>
            )
          )}

          {settings.connected && settings.organizations.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="li-page">Company page</Label>
              <select
                id="li-page"
                className="h-9 w-full max-w-sm rounded-md border bg-card px-2 text-[13px]"
                value={settings.organizationUrn ?? ''}
                disabled={busy !== null}
                onChange={(e) => void pickPage(e.target.value)}
              >
                {settings.organizations.map((o) => (
                  <option key={o.urn} value={o.urn}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button onClick={connect} disabled={busy !== null || !settings.appConfigured}>
              {busy === 'connect' ? <Loader2 className="h-4 w-4 animate-spin" /> : <IconLinkedIn size={16} />}
              {settings.connected ? 'Connect again' : 'Connect LinkedIn'}
            </Button>
            {settings.connected && (
              <Button variant="outline" onClick={disconnect} disabled={busy !== null}>
                <Unplug className="h-4 w-4" /> Disconnect
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">Set up the LinkedIn app (once)</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-4 text-[13px] leading-relaxed text-muted-foreground">
            <li>Create an app at developer.linkedin.com (it needs a LinkedIn company page to belong to).</li>
            <li>
              Products: add <span className="font-medium text-foreground">Sign In with LinkedIn using OpenID Connect</span> and{' '}
              <span className="font-medium text-foreground">Share on LinkedIn</span>. For company-page posts and comment replies, also request the{' '}
              <span className="font-medium text-foreground">Community Management API</span> (LinkedIn reviews it), then set <code className="rounded bg-muted px-1 text-[12px]">LINKEDIN_PAGES=true</code>.
            </li>
            <li>
              Auth → Authorized redirect URLs: add <code className="break-all rounded bg-muted px-1 text-[12px]">{settings.redirectUrl}</code>
            </li>
            <li>
              Copy the Client ID and Client Secret into <code className="rounded bg-muted px-1 text-[12px]">server/.env</code>, restart the API, then press Connect LinkedIn.
            </li>
          </ol>
          <a href="https://www.linkedin.com/developers/apps" target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[13px] text-brand-600 hover:underline">
            Open LinkedIn developer apps <ExternalLink className="h-3 w-3" />
          </a>
          <p className="mt-4 rounded-md bg-muted px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            LinkedIn gives no API for direct messages, connection requests or comments on other people&apos;s posts, and its rules forbid automating them, so the agent does not do these.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
