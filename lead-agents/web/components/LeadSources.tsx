'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, CircleAlert, CircleCheck, ExternalLink, Globe, Lightbulb, Loader2, Plus, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { relative } from '@/lib/format';
import type { BrandEngine, SourcesResponse, SourceStrategyInfo } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Skeleton } from './ui/skeleton';
import { Switch } from './ui/switch';

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** What the run would use if applied now: the applied plan, else the AI's picks, else everything. */
function initialPick(s: SourceStrategyInfo, catalogKeys: string[]) {
  const planned = (s.queries ?? []).map((q) => q.query);
  if (s.applied) return { sources: s.appliedSources, topics: s.appliedTopics, queries: s.appliedQueries.length ? s.appliedQueries : planned };
  const aiSources = (s.sources ?? []).filter((v) => v.use).map((v) => v.key);
  return { sources: aiSources.length ? aiSources : catalogKeys, topics: s.topics, queries: planned };
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function LeadSources({ brandId, onChanged }: { brandId: string; onChanged?: () => void }) {
  const q = `brandId=${encodeURIComponent(brandId)}`;
  const [data, setData] = useState<SourcesResponse | null>(null);
  const [queries, setQueries] = useState<string[]>([]);
  const [newQuery, setNewQuery] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [website, setWebsite] = useState('');
  const [sources, setSources] = useState<string[]>([]);
  const [topics, setTopics] = useState<string[]>([]);
  const [newTopic, setNewTopic] = useState('');
  const [busy, setBusy] = useState<null | 'analyze' | 'apply' | 'reset'>(null);

  const accept = useCallback((next: SourcesResponse, resetPick: boolean) => {
    setData(next);
    if (resetPick) {
      const pick = initialPick(next.strategy, next.catalog.map((c) => c.key));
      setSources(pick.sources);
      setTopics(pick.topics);
      setQueries(pick.queries);
      setWebsite((w) => w || next.strategy.websiteUrl);
    }
  }, []);

  useEffect(() => {
    api<SourcesResponse>(`/api/sources?${q}`)
      .then((d) => accept(d, true))
      .catch((e) => setLoadError(message(e)));
  }, [accept, q]);

  // While the strategist works, follow its progress; take its plan when it is done.
  const running = data?.strategy.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      api<SourcesResponse>(`/api/sources?${q}`)
        .then((d) => {
          const done = d.strategy.status !== 'running';
          accept(d, done);
          if (done) onChanged?.();
          if (d.strategy.status === 'ready') toast.success('The plan is ready: check it and press “Use for next runs”');
          if (d.strategy.status === 'failed') toast.error(d.strategy.error ?? 'The analysis failed');
        })
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [running, accept, q, onChanged]);

  const analyze = async (engine?: BrandEngine) => {
    setBusy('analyze');
    try {
      accept(await api<SourcesResponse>('/api/sources/analyze', { method: 'POST', body: JSON.stringify({ brandId, website, engine }) }), false);
      onChanged?.();
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    setBusy('apply');
    try {
      accept(await api<SourcesResponse>('/api/sources/apply', { method: 'PUT', body: JSON.stringify({ brandId, sources, topics, queries }) }), true);
      toast.success(web ? 'Saved: the next runs use these web searches' : 'Saved: the next runs search these sources and topics');
      onChanged?.();
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(null);
    }
  };

  const reset = async () => {
    setBusy('reset');
    try {
      accept(await api<SourcesResponse>(`/api/sources/apply?${q}`, { method: 'DELETE' }), true);
      toast.success(web ? 'Plan cleared: analyse the website again to plan new searches' : 'Runs are back to every source and the default topics');
      onChanged?.();
    } catch (error) {
      toast.error(message(error));
    } finally {
      setBusy(null);
    }
  };

  const addTopic = () => {
    const t = newTopic.trim().toLowerCase();
    if (t.length < 2 || topics.includes(t) || topics.length >= 10) return;
    setTopics([...topics, t]);
    setNewTopic('');
  };

  const addQuery = () => {
    const t = newQuery.trim().replace(/\s+/g, ' ');
    if (t.length < 3 || queries.some((x) => x.toLowerCase() === t.toLowerCase()) || queries.length >= 20) return;
    setQueries([...queries, t]);
    setNewQuery('');
  };

  const web = data?.brand.engine === 'web';

  const verdicts = useMemo(() => new Map((data?.strategy.sources ?? []).map((v) => [v.key, v])), [data]);

  if (loadError) {
    return (
      <Alert variant="destructive">
        <CircleAlert />
        <AlertTitle>Could not load lead sources</AlertTitle>
        <AlertDescription>{loadError}</AlertDescription>
      </Alert>
    );
  }
  if (!data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const s = data.strategy;
  const profile = s.profile;
  const changed = web
    ? !s.applied || !sameSet(queries, s.appliedQueries)
    : !s.applied || !sameSet(sources, s.appliedSources) || !sameSet(topics, s.appliedTopics);
  const planned = new Map((s.queries ?? []).map((pq) => [pq.query, pq]));
  const shownQueries = [...new Set([...(s.queries ?? []).map((pq) => pq.query), ...queries])];
  const ordered = [...data.catalog].sort((a, b) => (verdicts.get(a.key)?.priority ?? 9) - (verdicts.get(b.key)?.priority ?? 9));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold tracking-[-0.01em]">Lead sources for {data.brand.name}</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            {web
              ? 'The Source strategist reads the brand’s website, works out who buys from it, and plans the Google searches that surface those customers. It tries every search first and keeps the ones that return pages. You check the plan, change anything, and use it for the next runs.'
              : 'The Source strategist reads the brand’s website, works out what the business sells and who buys it, and picks the public databases and search topics that find those people. You check the plan, change anything, and use it for the next runs.'}{' '}
            Only public pages and official APIs are used.
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          {s.applied ? (
            <Badge variant="success" className="gap-1">
              <CircleCheck className="h-3 w-3" /> Plan in use for runs
            </Badge>
          ) : (
            <Badge variant="muted">{web ? 'No plan in use: runs need one' : 'Runs use every source and the default topics'}</Badge>
          )}
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            {web ? <Search className="h-3.5 w-3.5" /> : <BookOpen className="h-3.5 w-3.5" />}
            Leads come from {web ? 'web search' : 'research papers'}
          </span>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">Brand website</CardTitle>
          <CardDescription>The home page and up to five service or about pages it links to are read. Takes about a minute with the local model.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (website.trim() && !running) void analyze();
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Globe className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Label htmlFor="client-website" className="sr-only">
                Client website
              </Label>
              <Input
                id="client-website"
                inputMode="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="example.com"
                className="pl-9"
                disabled={running}
              />
            </div>
            <Button type="submit" disabled={!website.trim() || running || busy !== null}>
              {running || busy === 'analyze' ? <Loader2 className="animate-spin" /> : <Sparkles />}
              {running ? 'Analysing…' : profile ? 'Analyse again' : 'Analyse with AI'}
            </Button>
          </form>

          {running && (
            <div className="rounded-lg border bg-muted/40 p-3 text-[13px]">
              <p className="font-medium">
                {(s.pagesRead?.length ?? 0) === 0
                  ? 'Opening the website…'
                  : `Read ${s.pagesRead!.length} page(s); the model is working out who buys and where to find them, then trying each search…`}
              </p>
              {(s.pagesRead?.length ?? 0) > 0 && (
                <ul className="mt-2 space-y-1 text-muted-foreground">
                  {s.pagesRead!.map((p) => (
                    <li key={p.url} className="flex min-w-0 items-center gap-2">
                      <CircleCheck className="h-3.5 w-3.5 shrink-0 text-brand-600" />
                      <span className="truncate">{p.title}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {s.status === 'failed' && s.error && (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>The analysis did not finish</AlertTitle>
              <AlertDescription>{s.error}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      {profile && (
        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">{profile.businessName || s.websiteUrl}</CardTitle>
            <CardDescription>
              Read from {s.pagesRead?.length ?? 0} page(s) of {s.websiteUrl}
              {s.analyzedAt ? ` · ${relative(s.analyzedAt)}` : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5 text-[13px]">
            <p className="leading-relaxed">{profile.summary}</p>
            {profile.engineReason && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3.5 py-2.5">
                <p className="min-w-0 flex-1 leading-relaxed">
                  <span className="font-medium">Leads come from {web ? 'web search' : 'research papers'}.</span>{' '}
                  <span className="text-muted-foreground">{profile.engineReason}</span>
                </p>
                <Button size="sm" variant="outline" disabled={running || busy !== null} onClick={() => void analyze(web ? 'papers' : 'web')}>
                  {web ? <BookOpen /> : <Search />} Plan for {web ? 'research papers' : 'web search'} instead
                </Button>
              </div>
            )}
            {profile.offerings.length > 0 && (
              <div>
                <h3 className="text-xs font-medium text-muted-foreground">What they sell</h3>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {profile.offerings.map((o) => (
                    <Badge key={o} variant="outline" className="font-normal">
                      {o}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            <div className="grid gap-5 md:grid-cols-2">
              <div>
                <h3 className="text-xs font-medium text-muted-foreground">Who buys</h3>
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  {profile.idealCustomers.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-xs font-medium text-muted-foreground">Signs they need it now</h3>
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  {profile.buyingSignals.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {web && (
        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Web searches</CardTitle>
            <CardDescription>
              {s.queries?.length
                ? `Planned by the AI and tried on the search engine: each one found pages. Runs use the ones switched on${s.countries.length ? `, in ${s.countries.map((c) => c.name).join(', ')}` : ''}.`
                : 'Analyse the website to get the AI’s searches, or add your own below.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y p-0">
            {shownQueries.map((query) => {
              const pq = planned.get(query);
              const on = queries.includes(query);
              return (
                <div key={query} className="flex items-start gap-3 px-6 py-3.5">
                  <Switch
                    className="mt-0.5"
                    checked={on}
                    onCheckedChange={(next) => setQueries((list) => (next ? [...list, query] : list.filter((x) => x !== query)))}
                    aria-label={`Run the search ${query}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn('text-[13px] font-medium', !on && 'text-muted-foreground')}>{query}</span>
                      {pq?.results != null ? (
                        <Badge variant="success" className="font-normal">
                          Connected · {pq.results} results
                        </Badge>
                      ) : (
                        <Badge variant="muted" className="font-normal">
                          {pq ? 'Not tried' : 'Added by you'}
                        </Badge>
                      )}
                      <SearchScore score={data?.searchScores?.[query.toLowerCase()]} />
                    </div>
                    {pq?.why && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{pq.why}</p>}
                    {(pq?.sample.length ?? 0) > 0 && (
                      <ul className="mt-1.5 space-y-0.5">
                        {pq!.sample.slice(0, 2).map((r) => (
                          <li key={r.url} className="min-w-0">
                            <a
                              href={r.url}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex max-w-full items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                            >
                              <span className="shrink-0 text-foreground/70">{hostOf(r.url)}</span>
                              <span className="truncate">{r.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              );
            })}
            <form
              className="flex gap-2 px-6 py-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                addQuery();
              }}
            >
              <Label htmlFor="new-query" className="sr-only">
                Add a search
              </Label>
              <Input id="new-query" value={newQuery} onChange={(e) => setNewQuery(e.target.value)} placeholder="Add your own search, e.g. new clinic opening Riyadh" maxLength={160} />
              <Button type="submit" variant="outline" disabled={newQuery.trim().length < 3 || queries.length >= 20}>
                <Plus /> Add
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <div className={cn('grid items-start gap-6 xl:grid-cols-[3fr_2fr]', web && 'hidden')}>
        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Databases to search</CardTitle>
            <CardDescription>{profile ? 'Ordered by the AI’s priority for this client. Switch any source on or off.' : 'Analyse the website to get the AI’s picks, or choose yourself.'}</CardDescription>
          </CardHeader>
          <CardContent className="divide-y p-0">
            {ordered.map((c) => {
              const v = verdicts.get(c.key);
              const on = sources.includes(c.key);
              return (
                <label key={c.key} className="flex cursor-pointer items-start gap-3 px-6 py-3.5 hover:bg-muted/40">
                  <Switch
                    className="mt-0.5"
                    checked={on}
                    onCheckedChange={(next) => setSources((list) => (next ? [...list, c.key] : list.length > 1 ? list.filter((k) => k !== c.key) : list))}
                    aria-label={`Search ${c.label}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium">{c.label}</span>
                      {v && (
                        <Badge variant={v.use ? 'success' : 'muted'} className="font-normal">
                          {v.use ? `AI pick · priority ${v.priority}` : 'AI: skip'}
                        </Badge>
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{v?.reason ?? c.description}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      <span className="font-medium text-foreground/80">Leads carry:</span> {c.contacts}
                    </span>
                  </span>
                </label>
              );
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Search topics</CardTitle>
            <CardDescription>Subjects searched in paper and trial titles, up to 10. {profile ? 'Chosen by the AI from the website.' : ''}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {topics.length === 0 && <p className="text-[13px] text-muted-foreground">No topics yet: the default topics are used.</p>}
              {topics.map((t) => (
                <span key={t} className="inline-flex h-7 items-center gap-1 rounded-full bg-brand-50 pl-3 pr-1 text-xs font-medium text-brand-700 ring-1 ring-inset ring-brand-200">
                  {t}
                  <button
                    type="button"
                    onClick={() => setTopics(topics.filter((x) => x !== t))}
                    className="grid h-5 w-5 place-items-center rounded-full hover:bg-brand-100"
                    aria-label={`Remove ${t}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                addTopic();
              }}
            >
              <Label htmlFor="new-topic" className="sr-only">
                Add a topic
              </Label>
              <Input id="new-topic" value={newTopic} onChange={(e) => setNewTopic(e.target.value)} placeholder="Add a topic, e.g. dentistry" maxLength={80} disabled={topics.length >= 10} />
              <Button type="submit" variant="outline" disabled={newTopic.trim().length < 2 || topics.length >= 10}>
                <Plus /> Add
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {s.applied && (
          <Button variant="ghost" onClick={() => void reset()} disabled={busy !== null}>
            {busy === 'reset' ? <Loader2 className="animate-spin" /> : <RotateCcw />} Back to defaults
          </Button>
        )}
        <Button onClick={() => void apply()} disabled={busy !== null || running || !changed || (web ? queries.length === 0 : sources.length === 0 || topics.length === 0)}>
          {busy === 'apply' ? <Loader2 className="animate-spin" /> : <CircleCheck />}
          {s.applied && !changed ? 'In use for runs' : 'Use for next runs'}
        </Button>
      </div>

      {(s.ideas?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[15px]">
              <Lightbulb className="h-4 w-4 text-amber-500" /> More sources the AI suggests
            </CardTitle>
            <CardDescription>Public sources the agents do not search yet. They are ideas to add, not searched by runs.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            {s.ideas!.map((idea) => (
              <div key={idea.name} className="min-w-0 rounded-lg border p-3.5 text-[13px]">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{idea.name}</span>
                  {idea.url && (
                    <a
                      href={idea.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className={cn('inline-flex shrink-0 items-center gap-1 text-xs text-brand-700 underline underline-offset-2')}
                    >
                      Open <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                <p className="mt-1 leading-relaxed text-muted-foreground">{idea.why}</p>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground/80">Leads carry:</span> {idea.leads}
                </p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/**
 * What a search has brought in so far. A search with several leads and none qualified is pointed
 * out, so the operator can switch it off; nothing is switched off by itself.
 */
function SearchScore({ score }: { score?: { leads: number; qualified: number; contacted: number } }) {
  if (!score?.leads) return null;
  const weak = score.leads >= 5 && score.qualified === 0;
  return (
    <span
      className={cn('text-xs tabular-nums', weak ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}
      title={weak ? 'Several leads, none qualified: this search may not find buyers. Consider switching it off.' : 'What this search has found in past runs'}
    >
      {score.leads} lead{score.leads === 1 ? '' : 's'} · <span className={cn(score.qualified > 0 && 'font-medium text-brand-700 dark:text-brand-400')}>{score.qualified} qualified</span>
      {score.contacted ? ` · ${score.contacted} emailed` : ''}
      {weak ? ' · none qualified yet' : ''}
    </span>
  );
}
