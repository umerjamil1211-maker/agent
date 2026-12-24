'use client';

import { useEffect, useRef, useState } from 'react';
import { Compass, Link2, Minus, Plus, ScrollText, Search } from 'lucide-react';
import { post } from '@/lib/api';
import type { Connection } from '@/lib/useLive';
import type { RunInfo, ServerState, SocialNetwork } from '@/lib/types';
import { IconChevronDown, IconInstagram, IconLinkedIn, IconPause, IconPlay, IconStop } from './icons';
import { DEFAULT_NETWORKS, SocialNetworkPicker, networkList } from './SocialNetworkPicker';
import { Button, cx } from './shared';

interface Props {
  brandId: string | null;
  server: ServerState | null;
  run: RunInfo | null;
  connection: Connection;
  onError: (message: string) => void;
  /** Open the Lead sources page (a web brand with no planned searches yet). */
  onPlanSources: () => void;
}

const SINCE_OPTIONS = [30, 60, 90, 180];

type WebSource = 'web' | 'linkedin' | 'social';
/** The order a web brand's sources run in when several are picked. */
const WEB_SOURCES: WebSource[] = ['web', 'linkedin', 'social'];
const SOURCE_LABEL: Record<WebSource, string> = { web: 'Web search', linkedin: 'LinkedIn', social: 'Social media' };

/** "amazon.com/s?k=kindle+ebooks…" from a long link. */
function shortLink(url: string): string {
  try {
    const u = new URL(url);
    const k = u.searchParams.get('k') ?? u.searchParams.get('q');
    const path = u.pathname.replace(/\/$/, '');
    return `${u.hostname.replace(/^www\./, '')}${path}${k ? ` · “${k}”` : ''}`;
  } catch {
    return url;
  }
}

// The search is limited to the Gulf states; the server enforces the same list.
const GULF_COUNTRIES = [
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'AE', name: 'UAE' },
  { code: 'QA', name: 'Qatar' },
  { code: 'BH', name: 'Bahrain' },
  { code: 'OM', name: 'Oman' },
  { code: 'KW', name: 'Kuwait' },
];

export function RunControls({ brandId, server, run, connection, onError, onPlanSources }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'live' | 'demo'>('demo');
  const [topics, setTopics] = useState('');
  const [countries, setCountries] = useState<string[]>(GULF_COUNTRIES.map((c) => c.code));
  const [maxLeads, setMaxLeads] = useState(10);
  const [sinceDays, setSinceDays] = useState(60);
  const [researchers, setResearchers] = useState(4);
  const [scouts, setScouts] = useState(4);
  const [phoneHunters, setPhoneHunters] = useState(3);
  const [source, setSource] = useState<'papers' | 'linkedin'>('papers');
  // A web brand's sources, run one after another (web search, then LinkedIn, then social media).
  const [picked, setPicked] = useState<WebSource[]>(['web']);
  const [networks, setNetworks] = useState<SocialNetwork[]>(DEFAULT_NETWORKS);
  // Posts asking for the brand's service, business pages, or both.
  const [find, setFind] = useState<'both' | 'posts' | 'pages'>('both');
  const [niches, setNiches] = useState('');
  const [sources, setSources] = useState<string[]>([]);
  const catalog = server?.sourceCatalog ?? [];
  const linkedinReady = Boolean(server?.linkedin?.enabled);
  // A web brand finds businesses with the searches its Source strategist planned.
  const web = server?.brand?.engine === 'web';
  // Web search switched off for the brand (Edit brand): every run is a social media run.
  const socialOnly = web && server?.brand?.webSearch === false;
  const queries = server?.defaults.queries ?? [];
  // The brand's links, and whether its instructions (or the switch) say to search only them.
  const links = server?.brand?.sourceLinks ?? [];
  const linksOnly = web && !socialOnly && Boolean(server?.brand?.linksOnly) && links.length > 0;
  const linkedinOk = Boolean(server?.linkedin?.search ?? linkedinReady);
  /** Why a source cannot run for this brand, or null. */
  const offReason = (s: WebSource): string | null => {
    if (s === 'web') return socialOnly ? 'Web search is off for this brand: turn it on in Edit brand' : null;
    if (linksOnly) return 'The brand’s instructions say: only its links';
    if (s === 'linkedin') return socialOnly ? 'Web search is off for this brand' : !linkedinOk ? 'Needs web search: set SEARCH_API_KEY in server/.env' : null;
    return null;
  };
  const order = WEB_SOURCES.filter((s) => picked.includes(s) && !offReason(s));
  // The brand's own countries when the team set them (a papers brand: the Gulf ones among them).
  const locked = Boolean(server?.defaults.countriesLocked);
  const marketCountries = web || locked ? (server?.defaults.countries ?? []) : GULF_COUNTRIES;
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!server) return;
    setMode(server.live.ready || server.brand?.engine === 'web' ? 'live' : 'demo');
    if (server.brand?.engine === 'web') setCountries(server.defaults.selectedCountries ?? []);
    else if (server.defaults.countriesLocked) setCountries((server.defaults.countries ?? []).map((c) => c.code));
    setTopics((t) => t || server.defaults.topics.join(', '));
    setSources((list) => (list.length ? list : (server.defaults.sources ?? [])));
    setMaxLeads(server.defaults.maxLeads);
    setSinceDays(server.defaults.sinceDays);
    if (server.defaults.team) {
      setResearchers(server.defaults.team.researchers);
      if (server.defaults.team.scouts) setScouts(server.defaults.team.scouts);
      setPhoneHunters(server.defaults.team.phoneHunters);
    }
  }, [server]);

  // The networks the brand picked (Add / Edit brand), each time another brand is opened.
  const brandSocials = (server?.brand?.socials ?? []).join(',');
  useEffect(() => {
    setNetworks(brandSocials ? (brandSocials.split(',') as SocialNetwork[]) : DEFAULT_NETWORKS);
  }, [server?.brand?.id, brandSocials]);
  // Each brand opens with the sources its settings allow: only its links, social only, or web search.
  const brandKey = `${server?.brand?.id ?? ''}|${socialOnly}|${linksOnly}`;
  useEffect(() => {
    setPicked(socialOnly ? ['social'] : ['web']);
  }, [brandKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // A plan applied on the Lead sources page replaces the run's topics and sources.
  const defaultTopics = server?.defaults.topics.join(', ') ?? '';
  const defaultSources = server?.defaults.sources?.join(',') ?? '';
  useEffect(() => {
    if (defaultTopics) setTopics(defaultTopics);
  }, [defaultTopics]);
  useEffect(() => {
    if (defaultSources) setSources(defaultSources.split(','));
  }, [defaultSources]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const act = async (path: string, body?: Record<string, unknown>) => {
    setBusy(true);
    try {
      await post(path, { brandId, ...body });
      setOpen(false);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const needsPlan = web && order[0] === 'web' && !queries.length && !links.length;
  const start = () => {
    if (web) {
      if (!order.length) return onError('Pick at least one place to find customers on');
      if (needsPlan) {
        onPlanSources();
        setOpen(false);
        return;
      }
      // The first source runs now; the others follow, each after the leads still missing.
      return act('/api/runs/start', {
        mode: 'live',
        source: order[0],
        then: order.slice(1),
        networks,
        find,
        topics: niches.split(',').map((t) => t.trim()).filter((t) => t.length >= 2).slice(0, 10),
        countries,
        maxLeads,
        researchers,
        scouts,
        phoneHunters,
      });
    }
    return act('/api/runs/start', {
      mode,
      topics: topics.split(',').map((t) => t.trim()).filter((t) => t.length >= 2).slice(0, 10),
      countries,
      maxLeads,
      sinceDays,
      ...(mode === 'live' ? { source, researchers, phoneHunters, ...(source === 'papers' && sources.length ? { sources } : {}) } : {}),
    });
  };

  const offline = connection === 'offline' || !server;

  if (run?.stopping) {
    return (
      <div className="flex items-center gap-2">
        <span className="hidden text-xs text-ink-muted sm:inline">Agents are finishing their current step</span>
        <Button variant="danger" disabled>
          <IconStop size={12} /> Stopping…
        </Button>
      </div>
    );
  }

  if (run) {
    const paused = run.status === 'PAUSED' || run.paused;
    return (
      <div className="flex items-center gap-2">
        <div className="hidden text-right text-xs leading-tight text-ink-muted sm:block">
          <div className="font-medium text-ink">
            {paused ? 'Paused' : 'Running'} · {run.mode === 'DEMO' ? 'demo' : run.params?.source === 'linkedin' ? 'LinkedIn' : run.params?.source === 'social' ? 'social media' : run.params?.source === 'web' ? 'web search' : 'live'}
            {Array.isArray(run.params?.then) && (run.params.then as WebSource[]).length > 0 && (
              <span className="font-normal text-ink-muted"> → then {(run.params.then as WebSource[]).map((x) => SOURCE_LABEL[x] ?? x).join(' → ')}</span>
            )}
          </div>
          <div className="tabular-nums">
            {run.stats?.target ? (
              <>
                <span className="font-medium text-brand-700">
                  {Math.min((run.stats.qualified ?? 0) + (run.stats.needsContact ?? 0), run.stats.target)} / {run.stats.target} leads
                </span>{' '}
                · {run.stats.rejected ?? 0} rejected · {run.stats.enriched ?? 0} {run.params?.source === 'web' || web ? 'businesses' : 'authors'} checked
              </>
            ) : (
              <>
                {run.stats?.qualified ?? 0} qualified · {run.stats?.rejected ?? 0} rejected · {run.stats?.needsContact ?? 0} need contact
              </>
            )}
          </div>
        </div>
        {paused ? (
          <Button variant="primary" disabled={busy} onClick={() => act('/api/runs/resume')}>
            <IconPlay size={14} /> Resume
          </Button>
        ) : (
          <Button disabled={busy} onClick={() => act('/api/runs/pause')}>
            <IconPause size={14} /> Pause
          </Button>
        )}
        <Button variant="danger" disabled={busy} onClick={() => act('/api/runs/stop')}>
          <IconStop size={12} /> Stop
        </Button>
      </div>
    );
  }

  return (
    <div className="relative" ref={panel}>
      <div className="flex">
        <Button variant="primary" className="rounded-r-none" disabled={busy || offline} onClick={start} title={offline ? 'API not reachable' : undefined}>
          <IconPlay size={13} /> Start run
        </Button>
        <Button
          variant="primary"
          className="rounded-l-none border-l border-brand-700/40 px-2"
          disabled={offline}
          aria-label="Run settings"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <IconChevronDown size={15} />
        </Button>
      </div>

      {open && server && (
        <div className="absolute right-0 top-11 z-30 flex max-h-[calc(100vh-5.5rem)] w-[420px] max-w-[calc(100vw-1.5rem)] animate-fadein flex-col overflow-hidden rounded-xl bg-card shadow-pop ring-1 ring-line">
          <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
            <div className="text-sm font-semibold text-ink">Run settings</div>
            {server.brand && <div className="truncate text-xs text-ink-muted">{server.brand.name}</div>}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">

          {web && (
            <>
              <BrandBrief
                name={server.brand?.name ?? 'This brand'}
                instructions={server.brand?.instructions ?? ''}
                links={links}
                linksOnly={linksOnly}
                socialOnly={socialOnly}
                networks={networks}
              />

              <span className="mt-4 block text-xs font-medium text-ink-soft" id="web-source-label">
                Find customers on <span className="font-normal text-ink-muted">(pick one or more)</span>
              </span>
              <div className="mt-1.5 space-y-1.5" role="group" aria-labelledby="web-source-label">
                {WEB_SOURCES.map((s) => {
                  const off = offReason(s);
                  const on = !off && picked.includes(s);
                  const step = order.indexOf(s);
                  const sub =
                    off ??
                    (s === 'web'
                      ? linksOnly
                        ? `Only your ${links.length} link${links.length === 1 ? '' : 's'}, read page by page. No other searches.`
                        : `${links.length ? `Your ${links.length} link${links.length === 1 ? '' : 's'} first, then ` : ''}${queries.length ? `${queries.length} AI-planned searches` : links.length ? 'no AI searches planned yet' : 'no searches planned yet'}`
                      : s === 'linkedin'
                        ? 'Public profiles of the people who buy (founders, owners, heads of teams)'
                        : `Posts asking for the service and business pages on ${networkList(networks)}`);
                  return (
                    <button
                      key={s}
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      disabled={Boolean(off)}
                      onClick={() => setPicked((list) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]))}
                      title={off ?? undefined}
                      className={cx(
                        'flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left ring-1 ring-inset transition-colors',
                        on ? 'bg-brand-50 ring-brand-400 dark:bg-brand-500/10' : 'ring-line hover:bg-canvas',
                        off && 'cursor-not-allowed opacity-55 hover:bg-transparent',
                      )}
                    >
                      <span
                        className={cx(
                          'mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border text-[10px] font-bold',
                          on ? 'border-brand-600 bg-brand-600 text-white' : 'border-line bg-card',
                        )}
                        aria-hidden
                      >
                        {on ? (order.length > 1 ? step + 1 : '✓') : ''}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                          {s === 'linkedin' ? <IconLinkedIn size={13} className="text-[#0a66c2]" /> : s === 'social' ? <IconInstagram size={13} className="text-[#d62976]" /> : <Search className="h-3 w-3" />}
                          {SOURCE_LABEL[s]}
                        </span>
                        <span className={cx('mt-0.5 block text-[11.5px] leading-snug', off ? 'text-amber-700 dark:text-amber-400' : 'text-ink-muted')}>{sub}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {order.length > 1 && (
                <p className="mt-1.5 text-[11.5px] leading-snug text-ink-muted">
                  One after another: {order.map((s) => SOURCE_LABEL[s]).join(' → ')}. When one ends short of {maxLeads} leads, the next looks for the ones still missing.
                </p>
              )}

              {order.includes('web') && (
                <div className="mt-4">
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs font-medium text-ink-soft">{linksOnly ? 'Your links (only these)' : 'Web search'}</span>
                    {!linksOnly && (
                      <button type="button" onClick={() => { setOpen(false); onPlanSources(); }} className="text-xs text-brand-600 hover:underline">
                        {queries.length ? 'Edit searches' : 'Plan with AI'}
                      </button>
                    )}
                  </div>
                  <ul className="mt-1.5 space-y-1 rounded-lg bg-canvas px-3 py-2 ring-1 ring-inset ring-line">
                    {links.slice(0, 3).map((l) => (
                      <li key={l} className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-soft" title={l}>
                        <Link2 className="h-3 w-3 shrink-0 text-brand-600" />
                        <span className="truncate">{shortLink(l)}</span>
                      </li>
                    ))}
                    {links.length > 3 && <li className="text-[11.5px] text-ink-muted">and {links.length - 3} more links</li>}
                    {!linksOnly &&
                      queries.slice(0, links.length ? 3 : 4).map((q) => (
                        <li key={q} className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-soft">
                          <Search className="h-3 w-3 shrink-0 text-ink-muted" />
                          <span className="truncate">{q}</span>
                        </li>
                      ))}
                    {!linksOnly && queries.length > (links.length ? 3 : 4) && <li className="text-[11.5px] text-ink-muted">and {queries.length - (links.length ? 3 : 4)} more searches</li>}
                    {!links.length && !queries.length && (
                      <li className="text-[12.5px] leading-relaxed text-ink-soft">No searches planned yet. The Source strategist reads the website and plans the Google searches that find its customers.</li>
                    )}
                  </ul>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-muted">
                    {linksOnly
                      ? 'The brand’s instructions say to search only these links: the scouts read every page of them and nothing else. A broken or wrong link stops the run with an error. Each lead’s email and phone is then looked up on the wider web.'
                      : 'Searches are checked against the brand’s instructions before they run; one that does not follow them is replaced.'}
                  </p>
                </div>
              )}
            </>
          )}

          {web && (order.includes('linkedin') || order.includes('social')) && (
            <div className="mt-4">
              <label className="block text-xs font-medium text-ink-soft" htmlFor="niches">
                {order.includes('social') ? 'Niches, or what buyers ask for' : 'Niches'} <span className="font-normal text-ink-muted">(optional, comma separated)</span>
              </label>
              <textarea
                id="niches"
                rows={2}
                value={niches}
                onChange={(e) => setNiches(e.target.value)}
                placeholder="e.g. dental clinics, logo designer, e-commerce brands"
                className="mt-1 w-full resize-none rounded-lg border-0 bg-card px-3 py-2 text-[13px] text-ink ring-1 ring-inset ring-line placeholder:text-ink-muted focus:ring-2 focus:ring-brand-400"
              />
              <p className="mt-1 text-[11.5px] leading-relaxed text-ink-muted">Leave empty to let the AI choose from the website analysis and the brand’s instructions.</p>
            </div>
          )}

          {web && order.includes('social') && (
            <div className="mt-4">
              <span className="block text-xs font-medium text-ink-soft" id="find-label">
                On social media, look for
              </span>
              <div className="mt-1 grid grid-cols-3 gap-1 rounded-lg bg-canvas p-1 ring-1 ring-inset ring-line" role="group" aria-labelledby="find-label">
                {(
                  [
                    ['both', 'Both'],
                    ['posts', 'Buyer posts'],
                    ['pages', 'Business pages'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={find === k}
                    onClick={() => setFind(k)}
                    className={cx(
                      'h-7 rounded-md text-[13px] font-medium transition-colors',
                      find === k ? 'bg-card text-ink shadow-card ring-1 ring-line' : 'text-ink-muted hover:text-ink',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="mt-3 block text-xs font-medium text-ink-soft" id="networks-label">
                Networks <span className="font-normal text-ink-muted">(the brand’s, from Edit brand)</span>
              </span>
              <div className="mt-1">
                <SocialNetworkPicker labelledBy="networks-label" value={networks} onChange={setNetworks} required />
              </div>
              {find === 'pages' && networks.every((n) => n === 'linkedin' || n === 'reddit') && (
                <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">LinkedIn and Reddit have no business pages to search: add Instagram, Facebook, X or TikTok.</p>
              )}
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-muted">Everything is read through Google: it never logs in to the networks.</p>
            </div>
          )}

          <div className={cx('mt-3 grid grid-cols-2 gap-1 rounded-lg bg-canvas p-1 ring-1 ring-inset ring-line', web && 'hidden')}>
            {(['live', 'demo'] as const).map((m) => {
              const disabled = m === 'live' && !server.live.ready;
              return (
                <button
                  key={m}
                  type="button"
                  disabled={disabled}
                  onClick={() => setMode(m)}
                  title={disabled ? `Missing: ${server.live.missing.join(', ')}` : undefined}
                  className={cx(
                    'h-8 rounded-md text-[13px] font-medium transition-colors',
                    mode === m ? 'bg-card text-ink shadow-card ring-1 ring-line' : 'text-ink-muted hover:text-ink',
                    disabled && 'cursor-not-allowed opacity-50 hover:text-ink-muted',
                  )}
                >
                  {m === 'live' ? 'Live data' : 'Demo replay'}
                </button>
              );
            })}
          </div>
          {!server.live.ready && !web && (
            <p className="mt-2 text-xs leading-relaxed text-ink-muted">
              Live mode needs <span className="font-medium text-ink-soft">{server.live.missing.filter((m) => !m.startsWith('DEMO')).join(', ') || 'DEMO_MODE=false'}</span> in
              server/.env. Demo replays fictional authors through the real pipeline.
            </p>
          )}

          {mode === 'live' && !web && (
            <>
              <span className="mt-4 block text-xs font-medium text-ink-soft" id="source-label">
                Find authors on
              </span>
              <div className="mt-1 grid grid-cols-2 gap-1 rounded-lg bg-canvas p-1 ring-1 ring-inset ring-line" role="group" aria-labelledby="source-label">
                {(['papers', 'linkedin'] as const).map((s) => {
                  const disabled = s === 'linkedin' && !linkedinReady;
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={source === s}
                      disabled={disabled}
                      onClick={() => setSource(s)}
                      title={disabled ? 'Needs web search: set OPENAI_API_KEY (or SEARCH_API_KEY) in server/.env' : undefined}
                      className={cx(
                        'inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-[13px] font-medium transition-colors',
                        source === s ? 'bg-card text-ink shadow-card ring-1 ring-line' : 'text-ink-muted hover:text-ink',
                        disabled && 'cursor-not-allowed opacity-50 hover:text-ink-muted',
                      )}
                    >
                      {s === 'linkedin' && <IconLinkedIn size={13} className="text-[#0a66c2]" />}
                      {s === 'papers' ? 'Recent papers' : 'LinkedIn'}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
                {source === 'papers'
                  ? 'OpenAlex, Crossref and PubMed, then the open web for contacts. LinkedIn is not used.'
                  : 'The LinkedIn agent searches public profiles for your niche, keeps authors it can tie to a publication record, and the team finds their contacts.'}
              </p>
            </>
          )}

          {!web && (
          <>
          <label className="mt-4 block text-xs font-medium text-ink-soft" htmlFor="topics">
            {source === 'linkedin' && mode === 'live' ? 'Niches' : 'Topics'} <span className="font-normal text-ink-muted">(comma separated)</span>
          </label>
          <textarea
            id="topics"
            rows={3}
            value={topics}
            onChange={(e) => setTopics(e.target.value)}
            disabled={mode === 'demo'}
            className="mt-1 w-full resize-none rounded-lg border-0 px-3 py-2 text-[13px] text-ink ring-1 ring-inset ring-line placeholder:text-ink-muted focus:ring-2 focus:ring-brand-400 disabled:bg-canvas disabled:text-ink-muted"
          />

          </>
          )}

          {!web && source === 'papers' && catalog.length > 0 && (
            <>
              <div className="mt-3 flex items-baseline justify-between">
                <span className="block text-xs font-medium text-ink-soft" id="sources-label">
                  Lead sources {server?.defaults.strategyApplied && <span className="font-normal text-ink-muted">(AI plan)</span>}
                </span>
                <button
                  type="button"
                  onClick={() => setSources(catalog.map((c) => c.key))}
                  disabled={mode === 'demo' || sources.length === catalog.length}
                  className="text-xs text-brand-600 hover:underline disabled:text-ink-muted disabled:no-underline"
                >
                  Select all
                </button>
              </div>
              <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-labelledby="sources-label">
                {catalog.map((c) => {
                  const on = sources.includes(c.key);
                  return (
                    <button
                      key={c.key}
                      type="button"
                      title={c.description}
                      aria-pressed={on}
                      disabled={mode === 'demo'}
                      onClick={() => setSources((list) => (on ? (list.length > 1 ? list.filter((x) => x !== c.key) : list) : [...list, c.key]))}
                      className={cx(
                        'h-7 rounded-full px-3 text-xs ring-1 ring-inset transition-colors disabled:opacity-60',
                        on ? 'bg-brand-50 font-medium text-brand-700 ring-brand-400' : 'text-ink-soft ring-line hover:bg-canvas',
                      )}
                    >
                      {c.label}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          <div className="mt-3 flex items-baseline justify-between">
            <span className="block text-xs font-medium text-ink-soft" id="countries-label">
              Countries <span className="font-normal text-ink-muted">{locked ? '(set for this brand)' : web ? '(the brand’s markets)' : '(Gulf only)'}</span>
            </span>
            <button
              type="button"
              onClick={() => setCountries(marketCountries.map((c) => c.code))}
              disabled={mode === 'demo' || countries.length === marketCountries.length}
              className="text-xs text-brand-600 hover:underline disabled:text-ink-muted disabled:no-underline"
            >
              Select all
            </button>
          </div>
          {web && marketCountries.length === 0 && (
            <p className="mt-1 text-xs text-ink-muted">None: each search runs as the AI wrote it.</p>
          )}
          <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-labelledby="countries-label">
            {marketCountries.map((c) => {
              const on = countries.includes(c.code);
              return (
                <button
                  key={c.code}
                  type="button"
                  aria-pressed={on}
                  disabled={mode === 'demo'}
                  onClick={() =>
                    setCountries((list) =>
                      on ? (list.length > 1 || web ? list.filter((x) => x !== c.code) : list) : [...list, c.code],
                    )
                  }
                  className={cx(
                    'h-7 rounded-full px-3 text-xs ring-1 ring-inset transition-colors disabled:opacity-60',
                    on ? 'bg-brand-50 font-medium text-brand-700 ring-brand-400' : 'text-ink-soft ring-line hover:bg-canvas',
                  )}
                >
                  {c.name}
                </button>
              );
            })}
          </div>

          <div className={cx('mt-3 grid gap-3', web ? 'grid-cols-1' : 'grid-cols-2')}>
            <div>
              <label className="block text-xs font-medium text-ink-soft" htmlFor="maxLeads">
                {mode === 'live' ? 'Target leads' : 'Demo authors'}
              </label>
              <input
                id="maxLeads"
                type="number"
                min={1}
                max={100}
                value={maxLeads}
                onChange={(e) => setMaxLeads(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                className="mt-1 h-9 w-full rounded-lg border-0 px-3 text-[13px] tabular-nums text-ink ring-1 ring-inset ring-line focus:ring-2 focus:ring-brand-400"
              />
            </div>
            <div className={cx(web && 'hidden')}>
              <label className="block text-xs font-medium text-ink-soft" htmlFor="since">
                Published within
              </label>
              <select
                id="since"
                value={sinceDays}
                onChange={(e) => setSinceDays(Number(e.target.value))}
                disabled={mode === 'demo'}
                className="mt-1 h-9 w-full rounded-lg border-0 px-3 text-[13px] text-ink ring-1 ring-inset ring-line focus:ring-2 focus:ring-brand-400 disabled:bg-canvas"
              >
                {SINCE_OPTIONS.map((d) => (
                  <option key={d} value={d}>
                    Last {d} days
                  </option>
                ))}
              </select>
            </div>
          </div>

          {mode === 'live' && (
            <div className="mt-3">
              <div className="text-xs font-medium text-ink-soft">Sub-agents working in parallel</div>
              <div className={cx('mt-1.5 grid gap-1.5', web ? 'grid-cols-1' : 'grid-cols-2 gap-3')}>
                {web && (order.includes('web') || order.includes('social')) && <TeamStepper label="Lead scouts" hint="run searches" value={scouts} min={1} max={10} onChange={setScouts} />}
                <TeamStepper label="Researchers" hint={web ? 'read business sites' : 'find emails'} value={researchers} min={1} max={10} onChange={setResearchers} />
                <TeamStepper label={web ? 'Phone & email hunters' : 'Phone hunters'} hint={web ? 'search the web when a site has none' : 'find phones'} value={web ? Math.max(1, phoneHunters) : phoneHunters} min={web ? 1 : 0} max={10} onChange={setPhoneHunters} />
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-ink-muted">
                More sub-agents find leads faster but send more requests to the model and the search engine at once.{web ? ' When a business’s own site prints no phone or email, the phone & email hunters search the web and directory pages for them before the lead is dropped.' : ' With 0 phone hunters the researchers search phones themselves.'}
              </p>
            </div>
          )}

          {mode === 'live' && (
            <p className="mt-2 text-xs leading-relaxed text-ink-muted">
              The run stops by itself after <span className="font-medium text-ink-soft">{maxLeads}</span> leads that are qualified or need a contact (rejected leads still go to the CRM but do not count). Every lead has at least a
              published email or phone{web ? ', from its own pages or, when they print none, from the wider web.' : '. Every author is searched for a phone number; when none is published the lead goes on with its email.'}
            </p>
          )}

          {server.live.warnings.length > 0 && mode === 'live' && (
            <ul className="mt-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {server.live.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          </div>
          <div className="border-t border-line bg-card px-4 py-3">
            <Button variant="primary" className="w-full" disabled={busy || (web && !order.length)} onClick={start}>
              {needsPlan ? <Compass className="h-3.5 w-3.5" /> : <IconPlay size={13} />}
              {web
                ? !order.length
                  ? 'Pick where to find customers'
                  : needsPlan
                    ? 'Plan lead sources first'
                    : order.length > 1
                      ? `Start: ${order.map((s) => SOURCE_LABEL[s]).join(' → ')}`
                      : linksOnly && order[0] === 'web'
                        ? 'Start: only your links'
                        : `Start ${SOURCE_LABEL[order[0]!].toLowerCase()} lead hunt`
                : `Start ${mode === 'demo' ? 'demo' : source === 'linkedin' ? 'LinkedIn' : 'live'} run`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What the brand's own settings (Add / Edit brand) tell this run: its instructions, links and networks. */
function BrandBrief({ name, instructions, links, linksOnly, socialOnly, networks }: { name: string; instructions: string; links: string[]; linksOnly: boolean; socialOnly: boolean; networks: SocialNetwork[] }) {
  const text = instructions.replace(/https?:\/\/\S+/g, '(link)').replace(/\s+/g, ' ').trim();
  return (
    <div className="rounded-lg bg-canvas px-3 py-2.5 ring-1 ring-inset ring-line">
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
        <ScrollText className="h-3.5 w-3.5 text-ink-muted" />
        Follows {name}&apos;s settings <span className="font-normal text-ink-muted">· change them in Edit brand</span>
      </div>
      {text ? (
        <p className="mt-1 line-clamp-3 text-[12px] leading-snug text-ink" title={instructions}>
          “{text}”
        </p>
      ) : (
        <p className="mt-1 text-[12px] leading-snug text-ink-muted">No instructions: the agents follow the website analysis.</p>
      )}
      <div className="mt-2 flex flex-wrap gap-1">
        <Chip tone={socialOnly ? 'warn' : 'on'}>{socialOnly ? 'Web search off' : 'Web search on'}</Chip>
        {links.length > 0 && <Chip tone={linksOnly ? 'strong' : 'on'}>{linksOnly ? `Only ${links.length} link${links.length === 1 ? '' : 's'}` : `${links.length} link${links.length === 1 ? '' : 's'} first`}</Chip>}
        <Chip tone="on">{networkList(networks)}</Chip>
      </div>
    </div>
  );
}

function Chip({ tone, children }: { tone: 'on' | 'warn' | 'strong'; children: React.ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium ring-1 ring-inset',
        tone === 'strong' ? 'bg-brand-600 text-white ring-brand-600' : tone === 'warn' ? 'bg-amber-50 text-amber-800 ring-amber-300 dark:bg-amber-500/10 dark:text-amber-300' : 'bg-card text-ink-soft ring-line',
      )}
    >
      {children}
    </span>
  );
}

function TeamStepper({ label, hint, value, min, max, onChange }: { label: string; hint: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 ring-1 ring-inset ring-line">
      <div className="min-w-0">
        <div className="truncate text-[12.5px] font-medium text-ink">{label}</div>
        <div className="truncate text-[11px] text-ink-muted">{hint}</div>
      </div>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`Fewer ${label.toLowerCase()}`}
          disabled={value <= min}
          onClick={() => onChange(Math.max(min, value - 1))}
          className="grid h-6 w-6 place-items-center rounded-md text-ink-soft hover:bg-canvas hover:text-ink disabled:opacity-40"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <span className="w-5 text-center text-[13px] font-semibold tabular-nums text-ink" aria-live="polite">
          {value}
        </span>
        <button
          type="button"
          aria-label={`More ${label.toLowerCase()}`}
          disabled={value >= max}
          onClick={() => onChange(Math.min(max, value + 1))}
          className="grid h-6 w-6 place-items-center rounded-md text-ink-soft hover:bg-canvas hover:text-ink disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
