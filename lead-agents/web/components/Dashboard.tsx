'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, CircleAlert, Compass, Inbox, LayoutDashboard, LayoutGrid, Mail, MailCheck, Megaphone, MessageCircle, Target, Users, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { API_URL, post } from '@/lib/api';
import { useLive, type Connection } from '@/lib/useLive';
import type { Stats } from '@/lib/types';
import { cn } from '@/lib/utils';
import { AccountMenu } from './AccountMenu';
import { ThemeToggle } from './ThemeToggle';
import { ActivityFeed } from './ActivityFeed';
import { AgentTeam } from './AgentTeam';
import { EvidenceDrawer } from './EvidenceDrawer';
import { LeadsPanel } from './LeadsPanel';
import { ReviewQueue } from './ReviewQueue';
import { RunControls } from './RunControls';
import { SmtpSettings } from './SmtpSettings';
import { WhatsAppSettings } from './WhatsAppSettings';
import { LeadSources } from './LeadSources';
import { Marketing } from './marketing/Marketing';
import { BrandSwitcher, RunningBrands } from './BrandSwitcher';
import { AddBrandDialog, Workspaces } from './Workspaces';
import { useWorkspaces } from '@/lib/brands';
import { Badge } from './ui/badge';
import { Card, CardContent } from './ui/card';
import { Progress } from './ui/progress';
import { NumberTicker } from './ui/motion';
import { Orchestrator } from './Orchestrator';

type View = 'overview' | 'leads' | 'review' | 'activity' | 'sources' | 'marketing' | 'brands' | 'smtp' | 'whatsapp';

const VIEWS: { key: View; label: string; title: string; hint: string; icon: LucideIcon }[] = [
  { key: 'overview', label: 'Overview', title: 'Overview', hint: 'Your agent team and how the current run is going.', icon: LayoutDashboard },
  { key: 'leads', label: 'Leads', title: 'Leads', hint: 'Every email and phone links to the page it was read from.', icon: Users },
  { key: 'review', label: 'Review queue', title: 'Review queue', hint: 'Nothing is sent until you approve it.', icon: Inbox },
  { key: 'activity', label: 'Activity', title: 'Activity', hint: 'Every step the agents take, as it happens.', icon: Activity },
  { key: 'sources', label: 'Lead sources', title: 'Lead sources', hint: 'The AI reads the brand’s website and plans where to find its leads.', icon: Compass },
  { key: 'marketing', label: 'Social & marketing', title: 'Social media and marketing', hint: 'Facebook, Instagram and LinkedIn: the AI writes posts, ads and replies; nothing goes out until you approve it.', icon: Megaphone },
  { key: 'brands', label: 'Categories & brands', title: 'Categories and brands', hint: 'Every line of business and its brands, each with its own agents.', icon: LayoutGrid },
  { key: 'smtp', label: 'SMTP accounts', title: 'Settings', hint: 'Mailboxes used to send approved emails.', icon: Mail },
  { key: 'whatsapp', label: 'WhatsApp', title: 'Settings', hint: 'Your WhatsApp Business number, used alongside approved emails.', icon: MessageCircle },
];

const CONNECTION: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: 'Connecting', dot: 'bg-slate-400' },
  open: { label: 'Live', dot: 'bg-brand-400' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-amber-400' },
  offline: { label: 'Offline', dot: 'bg-red-500' },
};

function readView(): View {
  if (typeof window === 'undefined') return 'overview';
  const hash = window.location.hash.replace('#', '') as View;
  return VIEWS.some((v) => v.key === hash) ? hash : 'overview';
}

function Kpi({ label, value, sub, icon: Icon, children }: { label: string; value: number | React.ReactNode; sub?: string; icon: LucideIcon; children?: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="text-[13px] text-muted-foreground">{label}</div>
          <Icon className="h-4 w-4 text-muted-foreground" />
        </div>
        <div className="mt-2 text-2xl font-semibold tabular-nums tracking-[-0.02em]">{typeof value === 'number' ? <NumberTicker value={value} /> : value}</div>
        {children && <div className="mt-3">{children}</div>}
        {sub && <div className="mt-1.5 text-xs text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

function KpiRow({ stats }: { stats: Stats | null }) {
  const total = stats?.total ?? 0;
  const qualified = stats?.byStatus.QUALIFIED ?? 0;
  const contacted = stats?.byStatus.CONTACTED ?? 0;
  const pending = stats?.drafts.PENDING_REVIEW ?? 0;
  const sent = stats?.drafts.SENT ?? 0;
  const pctBoth = stats?.enrichment.pctBoth ?? 0;
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi label="Leads found" value={total} icon={Users} sub={`${stats?.byStatus.NEEDS_CONTACT ?? 0} still need a contact`} />
      <Kpi label="Qualified" value={qualified + contacted} icon={Target} sub={`${contacted} already contacted`} />
      <Kpi label="Awaiting your review" value={pending} icon={Inbox} sub={`${sent} emails sent so far`} />
      <Kpi label="Email and phone found" value={<NumberTicker value={pctBoth} suffix="%" />} icon={MailCheck}>
        <Progress value={pctBoth} />
      </Kpi>
    </div>
  );
}

export function Dashboard() {
  const workspaces = useWorkspaces();
  const { state } = useLive(workspaces.brandId, workspaces.refresh);
  const [addBrandOpen, setAddBrandOpen] = useState(false);
  const [view, setView] = useState<View>('overview');
  const [openLead, setOpenLead] = useState<string | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    setView(readView());
    const onHash = () => setView(readView());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Re-render relative timestamps.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);

  const go = useCallback((next: View) => {
    window.location.hash = next;
    setView(next);
  }, []);

  const openBrand = useCallback(
    (id: string, next?: View) => {
      workspaces.setBrandId(id);
      setOpenLead(null);
      if (next) go(next);
      else if (view === 'brands') go('overview');
    },
    [workspaces, go, view],
  );

  const onError = useCallback((message: string) => toast.error(message), []);
  const reenrich = useCallback(async (id: string) => {
    try {
      await post(`/api/leads/${id}/reenrich`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const leads = useMemo(() => Object.values(state.leads), [state.leads]);
  const drafts = useMemo(() => Object.values(state.drafts), [state.drafts]);
  const pendingReview = drafts.filter((d) => d.status === 'PENDING_REVIEW').length;
  const services = state.server?.services;
  const conn = CONNECTION[state.connection];
  const mode = state.run?.mode ?? (state.server ? (state.server.live.ready ? 'LIVE' : 'DEMO') : null);
  const current = VIEWS.find((v) => v.key === view)!;
  const counts: Partial<Record<View, number>> = { leads: leads.length, review: pendingReview };

  const linkedinBackfill = useCallback(async () => {
    try {
      const job = await post<{ total: number }>('/api/linkedin/backfill', { brandId: workspaces.brandId });
      if (job.total === 0) toast.success('Every lead has already been checked on LinkedIn');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, [workspaces.brandId]);

  const leadsPanel = (
    <LeadsPanel
      brandName={state.server?.brand?.name}
      leads={leads}
      stats={state.stats}
      services={services}
      runActive={Boolean(state.run)}
      linkedinEnabled={state.server?.linkedin?.enabled ?? false}
      linkedinJob={state.linkedinJob}
      onOpen={setOpenLead}
      onReenrich={reenrich}
      onLinkedInBackfill={linkedinBackfill}
    />
  );
  const reviewQueue = (
    <ReviewQueue
      drafts={drafts}
      leads={state.leads}
      streaming={state.streaming}
      services={services}
      mailer={state.server?.mailer ?? false}
      whatsappReady={state.server?.whatsapp?.ready ?? false}
      onOpenLead={setOpenLead}
      onError={onError}
    />
  );

  return (
    <div className="flex min-h-screen">
      {/* Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-sidebar text-sidebar-foreground lg:flex">
        <BrandSwitcher
          categories={workspaces.data?.categories ?? []}
          brand={workspaces.brand}
          category={workspaces.category}
          activeRuns={state.activeRuns}
          onSelect={(id) => openBrand(id)}
          onManage={() => go('brands')}
          onAddBrand={() => setAddBrandOpen(true)}
        />
        <nav className="flex-1 space-y-0.5 overflow-y-auto p-3" aria-label="Main">
          {VIEWS.map((v) => {
            const active = v.key === view;
            const count = counts[v.key];
            return (
              <button
                key={v.key}
                type="button"
                onClick={() => go(v.key)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex h-9 w-full items-center gap-2.5 rounded-md px-3 text-[13px] font-medium transition-colors',
                  active ? 'bg-sidebar-accent text-sidebar-foreground' : 'text-sidebar-muted hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
                )}
              >
                <v.icon className="h-4 w-4" />
                <span className="flex-1 text-left">{v.label}</span>
                {count ? (
                  <span className={cn('rounded px-1.5 text-[11px] tabular-nums', v.key === 'review' ? 'bg-amber-400/90 text-amber-950' : 'bg-sidebar-foreground/10 text-sidebar-foreground')}>
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
        <RunningBrands brands={workspaces.brands} activeRuns={state.activeRuns} currentId={workspaces.brandId} onSelect={(id) => openBrand(id)} />
        <div className="space-y-2 border-t border-sidebar-border p-4 text-xs">
          <div className="flex items-center gap-2 text-sidebar-muted" title={`Event stream: ${API_URL}/api/stream`}>
            <span className={cn('h-2 w-2 rounded-full', conn.dot)} />
            {conn.label}
          </div>
          {mode && <div className="text-sidebar-muted">{mode === 'DEMO' ? 'Demo mode: fictional authors' : 'Live mode'}</div>}
        </div>
      </aside>
      
      
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b bg-card/90 backdrop-blur supports-[backdrop-filter]:bg-card/75">
          <div className="flex h-[60px] items-center justify-between gap-4 px-4 sm:px-6">
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">
                {current.title}
                {view !== 'brands' && view !== 'smtp' && view !== 'whatsapp' && workspaces.brand && (
                  <span className="font-normal text-muted-foreground"> · {workspaces.brand.name}</span>
                )}
              </h1>
              <p className="hidden truncate text-xs text-muted-foreground sm:block">{current.hint}</p>
            </div>
            <div className="flex items-center gap-3">
              {mode && (
                <Badge variant={mode === 'DEMO' ? 'warning' : 'success'} className="hidden md:inline-flex">
                  {mode === 'DEMO' ? 'Demo mode' : 'Live mode'}
                </Badge>
              )}
              <RunControls key={workspaces.brandId ?? 'none'} brandId={workspaces.brandId} server={state.server} run={state.run} connection={state.connection} onError={onError} onPlanSources={() => go('sources')} />
              <ThemeToggle />
              <AccountMenu />
            </div>
          </div>
          {/* Navigation on small screens */}
          <div className="flex items-center gap-2 border-t px-3 py-1.5 lg:hidden">
            <label htmlFor="mobile-brand" className="sr-only">
              Brand
            </label>
            <select
              id="mobile-brand"
              value={workspaces.brandId ?? ''}
              onChange={(e) => openBrand(e.target.value)}
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-[13px]"
            >
              {(workspaces.data?.categories ?? []).map((c) => (
                <optgroup key={c.id} label={c.name}>
                  {c.brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                      {state.activeRuns[b.id] ? ' · running' : ''}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <nav className="flex gap-1 overflow-x-auto border-t px-3 py-1.5 lg:hidden" aria-label="Main">
            {VIEWS.map((v) => (
              <button
                key={v.key}
                type="button"
                onClick={() => go(v.key)}
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium',
                  v.key === view ? 'bg-accent text-foreground' : 'text-muted-foreground',
                )}
              >
                <v.icon className="h-3.5 w-3.5" />
                {v.label}
              </button>
            ))}
          </nav>
        </header>

        <main className="mx-auto w-full max-w-[1600px] flex-1 space-y-6 px-4 py-6 sm:px-6">
          {state.loadError && !state.loaded && (
            <Card className="border-red-200">
              <CardContent className="flex gap-3 p-4">
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <div className="text-[13px]">
                  <div className="font-medium text-red-700">Cannot reach the API at {API_URL}</div>
                  <p className="mt-1 text-muted-foreground">
                    Run <code className="rounded bg-muted px-1.5 py-0.5 text-[12px]">start-lead-agents.cmd</code> in the lead-agents folder. The page reconnects on
                    its own. ({state.loadError})
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {view === 'overview' && (
            <>
              <Orchestrator
                run={state.run}
                lastRun={state.lastRun}
                events={state.events}
                brandName={workspaces.brand?.name}
                pendingReview={pendingReview}
                onOpenReview={() => go('review')}
                onOpenLeads={() => go('leads')}
              />
              <KpiRow stats={state.stats} />
              <section aria-labelledby="team" className="space-y-3">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 id="team" className="text-[15px] font-semibold tracking-[-0.01em]">
                      Agent team
                    </h2>
                    <p className="mt-0.5 text-[13px] text-muted-foreground">{workspaces.brand?.name ?? 'This brand'}’s own team. Each lead moves left to right; sub-agents work in parallel, and other brands’ teams can run at the same time.</p>
                  </div>
                  {state.lastRun && !state.run && (
                    <span className="text-xs text-muted-foreground">
                      Last run {state.lastRun.status.toLowerCase()} ·{' '}
                      <span className="tabular-nums">
                        {state.lastRun.stats?.qualified ?? 0} qualified, {state.lastRun.stats?.needsContact ?? 0} need contact, {state.lastRun.stats?.duplicates ?? 0}{' '}
                        duplicates
                      </span>
                    </span>
                  )}
                </div>
                <AgentTeam agents={state.agents} />
              </section>
              <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
                <div className="min-w-0">{leadsPanel}</div>
                <ActivityFeed events={state.events} />
              </div>
            </>
          )}

          {view === 'leads' && leadsPanel}
          {view === 'review' && reviewQueue}
          {view === 'activity' && <ActivityFeed events={state.events} />}
          {view === 'sources' && workspaces.brandId && <LeadSources key={workspaces.brandId} brandId={workspaces.brandId} onChanged={workspaces.refresh} />}
          {view === 'marketing' && workspaces.brand && <Marketing key={workspaces.brand.id} brandId={workspaces.brand.id} websiteUrl={workspaces.brand.websiteUrl} />}
          {view === 'brands' && (
            <Workspaces
              data={workspaces.data}
              currentBrandId={workspaces.brandId}
              activeRuns={state.activeRuns}
              onOpenBrand={(id, next) => openBrand(id, next ?? 'overview')}
              onChanged={workspaces.refresh}
              addBrandOpen={addBrandOpen}
              setAddBrandOpen={setAddBrandOpen}
            />
          )}
          {view === 'smtp' && workspaces.brandId && <SmtpSettings key={workspaces.brandId} brandId={workspaces.brandId} />}
          {view === 'whatsapp' && workspaces.brandId && <WhatsAppSettings key={workspaces.brandId} brandId={workspaces.brandId} />}
        </main>
      </div>

      {view !== 'brands' && (
        <AddBrandDialog
          open={addBrandOpen}
          onOpenChange={setAddBrandOpen}
          categories={workspaces.data?.categories ?? []}
          onCreated={async (b) => {
            await workspaces.refresh();
            openBrand(b.id, 'sources');
          }}
        />
      )}

      <EvidenceDrawer
        leadId={openLead}
        live={openLead ? state.leads[openLead] : undefined}
        services={services}
        runActive={Boolean(state.run)}
        whatsappReady={state.server?.whatsapp?.ready ?? false}
        onClose={() => setOpenLead(null)}
        onReenrich={reenrich}
        onError={onError}
      />
    </div>
  );
}
