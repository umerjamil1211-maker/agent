import { planLinkSearches } from '../agents/link-scout.js';
import { candidateFromPost, isSellerAd, judgePosts, postLeadName, postsFromResults, reachablePost, type JudgedPost } from '../agents/social-posts.js';
import { hostname, readWebPage, spotCandidates, type WebCandidate, type WebPage } from '../agents/web-hunter.js';
import { updateAgent } from '../events/agents.js';
import { searchWeb } from '../lib/search.js';
import { classifySourceLink, type SourceLink } from '../lib/source-links.js';
import { NETWORK_LABEL } from '../lib/socials.js';
import { errorMessage, truncate } from '../lib/util.js';
import type { LeadTarget } from './target.js';
import { isFatalError, type RunContext } from './types.js';
import type { WorkerPool } from './workers.js';

/** Pages of one website link the scout reads (the link itself, then pages its searches find there). */
const MAX_PAGES_PER_LINK = 12;
const RESULTS_PER_SEARCH = 10;
const JUDGE_BATCH = 10;

export interface LinkHunt {
  scouts: WorkerPool;
  target: LeadTarget;
  pursue: (candidate: WebCandidate) => Promise<void>;
  /** Buyer posts found on social links, so the pursuer can attach the post to its prospect. */
  posts: Map<string, JudgedPost>;
  /** True once the run has enough leads; `answerByHand` = buyers found here to answer on their post (social runs count them). */
  goalMet?: (answerByHand: number) => boolean;
  /** Web search is off for the brand: only the social links are searched, websites are not read. */
  socialOnly?: boolean;
}

/**
 * The links the team gave the brand, searched before anything else: on each site the scout looks for
 * customers the way the team's instructions say. Returns how many buyers printed no email or phone
 * (kept as leads to answer on their post).
 */
export async function huntSourceLinks(ctx: RunContext, hunt: LinkHunt): Promise<number> {
  const links = ctx.brand.sourceLinks
    .map(classifySourceLink)
    .filter((l): l is SourceLink => Boolean(l))
    .filter((l) => !hunt.socialOnly || l.kind === 'social');
  if (!links.length) return 0;
  let answerByHand = 0;
  const done = () => hunt.goalMet?.(answerByHand) ?? hunt.target.reached;
  let spotted = 0;

  await ctx.emit('scout', 'links_started', `Looking on the ${links.length} link(s) the team gave first: ${links.map((l) => l.label).join(', ')}`, {
    data: { links: links.map((l) => ({ url: l.url, label: l.label, kind: l.kind })) },
  });
  updateAgent('scout', {
    status: 'running',
    currentTask: `Your links: ${links.length} site(s), ${hunt.scouts.size} scouts at a time`,
    queued: links.map((l, i) => ({ id: `link-${i}`, label: truncate(l.label, 80) })),
  });

  const searches = async (link: SourceLink, worker: string, pageTitle?: string) => {
    try {
      const planned = await planLinkSearches(ctx.brand, link, pageTitle);
      await ctx.emit('scout', 'link_plan', `${link.label}: searching for “${planned.join('”, “')}”`, { data: { url: link.url, searches: planned, worker } });
      return planned;
    } catch (error) {
      if (isFatalError(error)) throw error;
      ctx.stats.errors += 1;
      await ctx.emit('scout', 'plan_failed', `${link.label}: could not plan the searches (${errorMessage(error)}), searching for the brand's services`, { level: 'warn', data: { worker } });
      return ctx.brand.services.map((s) => s.name).slice(0, 3);
    }
  };

  /** A website: read the link, then the pages the searches find on the same site. */
  const huntWebsite = async (link: Extract<SourceLink, { kind: 'web' }>, worker: string) => {
    const seen = new Set<string>();
    const readPage = async (url: string, query: string) => {
      if (seen.size >= MAX_PAGES_PER_LINK || seen.has(url) || done() || ctx.control.stopped) return null;
      seen.add(url);
      await ctx.control.checkpoint();
      const page = await readWebPage(url).catch(() => null);
      if (!page || page.text.length < 200) return page;
      await ctx.emit('scout', 'page_fetched', `Reading “${truncate(page.title, 70)}”`, { data: { url: page.url, worker } });
      await spotOn(page, query, worker);
      return page;
    };
    const first = await readPage(link.url, `Your link: ${link.label}`);
    if (!first) {
      await ctx.emit('scout', 'link_unreadable', `${link.label}: the page could not be read (it may need a login or block robots), searching inside the site instead`, { level: 'warn', data: { url: link.url, worker } });
    }
    for (const search of await searches(link, worker, first?.title)) {
      if (done() || seen.size >= MAX_PAGES_PER_LINK) break;
      await ctx.emit('scout', 'search_started', `Searching ${link.site} for “${search}”`, { data: { query: search, site: link.site, worker } });
      let results;
      try {
        results = await searchWeb(search, { domain: link.site, max: RESULTS_PER_SEARCH });
      } catch (error) {
        if (isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('scout', 'search_failed', `Search failed: ${errorMessage(error)}`, { level: 'warn', data: { query: search, worker } });
        continue;
      }
      const onSite = results.filter((r) => {
        const host = hostname(r.url);
        return host === link.host || host.endsWith(`.${link.host}`);
      });
      await ctx.emit('scout', 'search_results', `${link.site} · “${search}”: ${onSite.length} pages to read`, {
        data: { query: search, results: onSite.slice(0, 10).map((r) => ({ title: r.title, url: r.url })), worker },
      });
      for (const result of onSite) {
        if (done() || seen.size >= MAX_PAGES_PER_LINK) break;
        await readPage(result.url, `Your link: ${link.label} · “${search}”`);
      }
    }
  };

  const spotOn = async (page: WebPage, query: string, worker: string) => {
    let candidates: WebCandidate[];
    try {
      candidates = await spotCandidates(page, ctx.brand);
    } catch (error) {
      if (isFatalError(error)) throw error;
      ctx.stats.errors += 1;
      await ctx.emit('scout', 'agent_error', `Could not read leads from ${hostname(page.url)}: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
      return;
    }
    if (!candidates.length) return;
    spotted += candidates.length;
    await ctx.emit('scout', 'leads_spotted', `${candidates.length} possible customer(s) on ${hostname(page.url)}: ${candidates.slice(0, 4).map((c) => c.company).join(', ')}`, {
      level: 'success',
      data: { url: page.url, companies: candidates.map((c) => ({ company: c.company, signal: c.signal })), worker },
    });
    for (const c of candidates) {
      if (done()) break;
      c.query = query;
      await hunt.pursue(c);
    }
  };

  /** A group, page, hashtag or account on a social network: only its posts in the search engine's index. */
  const huntSocial = async (link: Extract<SourceLink, { kind: 'social' }>, worker: string) => {
    const seen = new Set<string>();
    const network = NETWORK_LABEL[link.network];
    for (const search of await searches(link, worker)) {
      if (done()) break;
      const query = link.term ? `${search} ${link.term}` : search;
      await ctx.emit('scout', 'search_started', `Searching ${link.label} for “${search}”`, { data: { query, site: link.site, network: link.network, worker } });
      let results;
      try {
        results = await searchWeb(query, { domain: link.site, max: RESULTS_PER_SEARCH, recent: true });
      } catch (error) {
        if (isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('scout', 'search_failed', `${network} search failed: ${errorMessage(error)}`, { level: 'warn', data: { query, worker } });
        continue;
      }
      const posts = postsFromResults(results, query, undefined, link.network).filter((p) => !seen.has(p.url));
      posts.forEach((p) => seen.add(p.url));
      const fresh = posts.filter((p) => !isSellerAd(p));
      await ctx.emit('scout', 'search_results', `${link.label} · “${search}”: ${fresh.length} post(s)`, {
        data: { source: link.network, query, results: fresh.slice(0, 10).map((p) => ({ title: truncate(p.title, 100), url: p.url })), worker },
      });
      for (let i = 0; i < fresh.length && !done(); i += JUDGE_BATCH) {
        await ctx.control.checkpoint();
        const batch = fresh.slice(i, i + JUDGE_BATCH);
        await ctx.emit('scout', 'judging', `Reading ${batch.length} posts from ${link.label}: who wants to buy?`, { data: { worker } });
        let buyers: JudgedPost[];
        try {
          buyers = await judgePosts(batch, ctx.brand);
        } catch (error) {
          if (isFatalError(error)) throw error;
          ctx.stats.errors += 1;
          await ctx.emit('scout', 'agent_error', `Could not read ${network} posts: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
          continue;
        }
        if (batch.length > buyers.length) {
          await ctx.emit('scout', 'posts_dropped', `${batch.length - buyers.length} of ${batch.length} posts were sellers, job seekers or not about ${ctx.brand.name}'s services`, { data: { worker } });
        }
        // A post without a country is kept here: the team picked this group / page, so it is their market.
        for (const post of buyers) {
          if (done()) break;
          spotted += 1;
          const contactless = !reachablePost(post);
          if (contactless) answerByHand += 1;
          hunt.posts.set(post.url, post);
          const who = post.business || post.poster || (post.handle ? `@${post.handle}` : 'Someone');
          await ctx.emit('scout', 'leads_spotted', `${who} asked in ${link.label} for ${post.need} · fit ${post.fit}${contactless ? ' · no contact in the post: reply on it' : ''}`, {
            level: 'success',
            data: { company: postLeadName(post), url: post.url, network: post.network, fit: post.fit, need: post.need, reason: post.reason, worker },
          });
          const candidate = candidateFromPost(post);
          candidate.query = `Your link: ${link.label} · “${search}”`;
          await hunt.pursue(candidate);
        }
      }
    }
  };

  for (const link of links) {
    if (done() || !(await hunt.target.waitForRoom(ctx.control))) break;
    await hunt.scouts.run(link.label, `Looking on ${truncate(link.label, 60)}`, async (worker) => {
      if (done()) return;
      if (link.kind === 'web') await huntWebsite(link, worker);
      else await huntSocial(link, worker);
    });
  }
  await hunt.scouts.drain();
  updateAgent('scout', { queued: [] });
  await ctx.emit('scout', 'links_done', spotted ? `Your links gave ${spotted} possible customer(s)` : 'Your links gave no possible customers this time: the planned searches go on', {
    level: spotted ? 'success' : 'warn',
  });
  return answerByHand;
}
