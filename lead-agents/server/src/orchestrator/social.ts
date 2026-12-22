import { analyzeProspect } from '../agents/analyst.js';
import { writeDraft } from '../agents/outreach.js';
import {
  attachAccount,
  candidateFromAccount,
  judgeAccounts,
  planSocialSearches,
  searchAccounts,
  type JudgedAccount,
  type SocialAccount,
  type SocialPlan,
} from '../agents/social.js';
import {
  attachPost,
  candidateFromPost,
  isSellerAd,
  judgePosts,
  planIntentSearches,
  postLeadName,
  reachablePost,
  searchPosts,
  type IntentPlan,
  type JudgedPost,
  type SocialPost,
} from '../agents/social-posts.js';
import { findPosterLinkedIn, looksLikePersonName, searchBusinessContact } from '../agents/social-followup.js';
import { config } from '../config.js';
import { updateAgent } from '../events/agents.js';
import { isGenericEmail, verifyMx } from '../lib/contact.js';
import { linkedinEnabled } from '../lib/linkedin.js';
import { anyCountryName } from '../lib/regions.js';
import { DEFAULT_NETWORKS, NETWORK_LABEL, PAGE_NETWORKS, type SocialNetwork } from '../lib/socials.js';
import { errorMessage, truncate } from '../lib/util.js';
import { needsPhone, type PipelineHandlers } from './pipeline.js';
import { LeadTarget } from './target.js';
import { isFatalError, type Prospect, type RunContext } from './types.js';
import { huntSourceLinks } from './source-links.js';
import { businessPursuer } from './web.js';
import { WorkerPool } from './workers.js';

/** Search rounds per business type, network and country (each round adds another signal word). */
const MAX_ROUNDS = 3;
/** Rounds per topic, network and country (each round asks with other words). */
const POST_ROUNDS = 2;
/** Results the model judges in one call. */
const JUDGE_BATCH = 10;

/** What a social run looks for: posts asking for the brand's service, business pages, or both. */
export type SocialFind = 'posts' | 'pages' | 'both';

export interface SocialParams {
  /** Business types (pages) or what buyers ask for (posts) the operator typed; the model plans the rest. */
  niches: string[];
  networks: SocialNetwork[];
  find?: SocialFind;
  /** Market countries (ISO2); empty = worldwide. */
  countries: string[];
  /** The only countries the team takes leads from (ISO2); empty = no limit. */
  onlyCountries?: string[];
  maxLeads: number;
  researchers?: number;
  /** Web search is off for the brand: leads and contacts come only from what the posts and pages print. */
  socialOnly?: boolean;
}

const list = (networks: SocialNetwork[]) => networks.map((n) => NETWORK_LABEL[n]).join(', ').replace(/, ([^,]*)$/, ' and $1');

/**
 * Social media run for a service brand. The Lead scout:
 * 1. finds public posts where someone asks for what the brand sells ("need a website") and keeps
 *    the real buyers with the contact the post prints;
 * 2. finds the public pages of businesses that are likely customers.
 * Researchers find each business's website and published contacts; the analyst, qualifier and
 * outreach agent then work as in every run. Networks are only read through the search engine.
 */
export function socialHandlers(params: SocialParams): PipelineHandlers {
  const linkedin = linkedinFollowUp();
  return {
    // After the researcher every social lead goes to the follow-up stage: the LinkedIn agent looks
    // the poster up, the Phone hunter searches for a phone the business's own site did not print.
    phoneWorkers: 2,
    followUpAll: true,
    async findPhone(p, ctx, worker) {
      // Social only: the LinkedIn look-up runs when the brand picked LinkedIn; no open-web phone search.
      if (!params.socialOnly || params.networks.includes('linkedin')) await linkedin(p, ctx);
      if (needsPhone(p) && !params.socialOnly) await huntSocialContact(p, ctx, worker);
    },
    async research(ctx, handOff) {
      const target = ctx.target ?? new LeadTarget(params.maxLeads);
      const researchers = new WorkerPool('researcher', Math.max(1, Math.min(10, params.researchers ?? config.RESEARCH_CONCURRENCY)));
      // Scout sub-agents: each runs one search on one network, so the dashboard shows every one at work.
      const scouts = new WorkerPool('scout', Math.max(2, config.SCOUT_CONCURRENCY));
      const accounts = new Map<string, JudgedAccount>();
      const posts = new Map<string, JudgedPost>();
      const pursuer = businessPursuer(
        ctx,
        researchers,
        target,
        handOff,
        (p, c) => {
          const account = accounts.get(c.sourceUrl);
          if (account) attachAccount(p, account);
          const post = posts.get(c.sourceUrl);
          if (post) attachPost(p, post);
        },
        params.onlyCountries,
        params.socialOnly,
      );
      const countries: (string | undefined)[] = params.countries.length ? params.countries : [undefined];
      const networks = params.networks.length ? params.networks : DEFAULT_NETWORKS;
      const find = params.find ?? 'both';
      const on = list(networks);
      updateAgent('phone', { status: 'waiting', currentTask: 'Waiting for leads: searches the phone of each business named' });
      updateAgent('linkedin', {
        status: linkedinEnabled() ? 'waiting' : 'idle',
        currentTask: linkedinEnabled() ? 'Waiting for leads: finds the public LinkedIn profile of each person who posted' : 'Off: web search is not configured',
      });
      updateAgent('researcher', { status: 'waiting', currentTask: `Waiting for leads from ${on}` });
      if (!ctx.brand.summary && !ctx.brand.idealCustomers.length) {
        await ctx.emit('scout', 'plan_thin', `${ctx.brand.name}'s website has not been analysed yet, so the plan comes from the service names only. Run the Source strategist on Lead sources for a sharper plan.`, {
          level: 'warn',
        });
      }

      let answerByHand = 0;
      // The links the team gave come first, then the networks the brand picked.
      if (ctx.brand.sourceLinks.length) {
        answerByHand += await huntSourceLinks(ctx, { scouts, target, pursue: pursuer.pursue, posts, goalMet: (found) => target.reached || target.accepted + found >= target.goal, socialOnly: params.socialOnly });
      }
      if (find !== 'pages' && !target.reached && target.accepted + answerByHand < target.goal) {
        answerByHand += await huntPosts(ctx, scouts, target, networks, countries, params.niches, posts, pursuer.pursue, params.onlyCountries ?? []);
      }
      const pageNetworks = networks.filter((n) => PAGE_NETWORKS.includes(n));
      if (find !== 'posts' && !target.reached && target.accepted + answerByHand < target.goal) {
        if (pageNetworks.length) await huntPages(ctx, scouts, target, pageNetworks, countries, params.niches, accounts, pursuer.pursue);
        else if (find === 'pages') await ctx.emit('scout', 'no_results', `${on} has no business pages to search: pick Instagram, Facebook, X or TikTok`, { level: 'warn' });
      }

      updateAgent('scout', { status: 'waiting', currentTask: 'Done for this run', active: null, queued: [] });
      await researchers.drain();
      if (answerByHand) {
        await ctx.emit('scout', 'posts_to_answer', `${answerByHand} buyer(s) printed no email or phone in their post: saved as leads under “Needs contact” with the post’s link, so you can reply on the post`, { level: 'warn' });
      }
      if (pursuer.handed() === 0 && !target.reached) {
        await ctx.emit('scout', 'no_results', `No new leads with an email or phone on ${on} this time: try other topics, business types or more countries`, { level: 'warn' });
      }
    },
    analyze: analyzeProspect,
    async draft(lead, ctx) {
      await writeDraft(lead, ctx);
    },
  };
}

type Pursue = ReturnType<typeof businessPursuer>['pursue'];

/** Posts asking for the brand's service. Returns how many buyers printed no contact (kept to answer on the post). */
async function huntPosts(
  ctx: RunContext,
  scouts: WorkerPool,
  target: LeadTarget,
  networks: SocialNetwork[],
  countries: (string | undefined)[],
  hints: string[],
  judged: Map<string, JudgedPost>,
  pursue: Pursue,
  onlyCountries: readonly string[],
): Promise<number> {
  const on = list(networks);
  updateAgent('scout', { status: 'running', currentTask: `Listing what buyers of ${ctx.brand.name} ask for`, active: null });
  let plans: IntentPlan[];
  try {
    plans = await planIntentSearches(ctx.brand, hints);
  } catch (error) {
    if (isFatalError(error)) throw error;
    ctx.stats.errors += 1;
    await ctx.emit('scout', 'plan_failed', `Could not plan the buyer-post searches: ${errorMessage(error)}`, { level: 'error' });
    plans = hints.map((topic) => ({ topic, service: 'Chosen by the team' }));
  }
  if (!plans.length) {
    await ctx.emit('scout', 'no_results', 'Nothing to search for buyer posts: type a few things buyers ask for (like “website, logo designer”) in Run settings', { level: 'warn' });
    return 0;
  }
  await ctx.emit('scout', 'plan_ready', `Buyer posts on ${on}: people asking for “${plans.slice(0, 6).map((p) => p.topic).join('”, “')}”${plans.length > 6 ? ` and ${plans.length - 6} more` : ''}`, {
    level: 'success',
    data: { topics: plans, networks },
  });

  const seen = new Set<string>();
  let processed = 0;
  let answerByHand = 0;
  let unplaced = 0;
  // Buyers to answer on their post count toward the run's target too, so the hunt does not search on forever.
  const goalMet = () => target.reached || target.accepted + answerByHand >= target.goal;

  /** One search on one network, run by one scout sub-agent: search, drop adverts, judge, hand buyers on. */
  const runSearch = async (plan: IntentPlan, network: SocialNetwork, country: string | undefined, round: number, worker: string): Promise<number> => {
    const where = country ? ` in ${anyCountryName(country) ?? country}` : '';
    await ctx.emit('scout', 'search_started', `Searching ${NETWORK_LABEL[network]} for posts asking for “${plan.topic}”${where}`, { data: { topic: plan.topic, network, country, round, worker } });
    let found: { query: string; posts: SocialPost[] };
    try {
      found = await searchPosts(plan, network, country, round);
    } catch (error) {
      if (isFatalError(error)) throw error;
      ctx.stats.errors += 1;
      await ctx.emit('scout', 'search_failed', `${NETWORK_LABEL[network]} search failed: ${errorMessage(error)}`, { level: 'warn', data: { topic: plan.topic, country, worker } });
      return 0;
    }
    const unseen = found.posts.filter((p) => !seen.has(p.url));
    unseen.forEach((p) => seen.add(p.url));
    // Adverts ("Cisco switches available, call +971…") are sellers: dropped before the model reads them.
    const ads = unseen.filter((p) => isSellerAd(p));
    const fresh = unseen.filter((p) => !isSellerAd(p));
    if (ads.length) {
      await ctx.emit('scout', 'ads_dropped', `${ads.length} post(s) were adverts by sellers, not requests: left out · ${ads.slice(0, 3).map((p) => truncate(p.title, 60)).join(' · ')}`, {
        data: { source: network, ads: ads.slice(0, 10).map((p) => ({ title: truncate(p.title, 100), url: p.url })), worker },
      });
    }
    await ctx.emit('scout', 'search_results', `${found.query}: ${fresh.length} new post(s)`, {
      data: { source: network, query: found.query, round, results: fresh.slice(0, 10).map((p) => ({ title: truncate(p.title, 100), url: p.url })), worker },
    });
    for (let i = 0; i < fresh.length && !goalMet(); i += JUDGE_BATCH) {
      await ctx.control.checkpoint();
      const batch = fresh.slice(i, i + JUDGE_BATCH);
      await ctx.emit('scout', 'judging', `Reading ${batch.length} ${NETWORK_LABEL[network]} posts: who wants to buy?`, { data: { worker } });
      let buyers: JudgedPost[];
      try {
        buyers = await judgePosts(batch, ctx.brand);
      } catch (error) {
        if (isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('scout', 'agent_error', `Could not read ${NETWORK_LABEL[network]} posts: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
        continue;
      }
      processed += batch.length;
      updateAgent('scout', { processed });
      if (batch.length > buyers.length) {
        await ctx.emit('scout', 'posts_dropped', `${batch.length - buyers.length} of ${batch.length} posts were sellers, job seekers or not about ${ctx.brand.name}'s services`, { data: { worker } });
      }
      for (const post of buyers) {
        if (goalMet()) break;
        const name = postLeadName(post);
        // The brand only wants leads from its countries: a post that does not show where it is from is left out.
        if (onlyCountries.length && !post.country) {
          unplaced += 1;
          await ctx.emit('scout', 'country_unknown', `Left out ${name} (wants ${post.need}): the post does not show it is in ${onlyCountries.map((c) => anyCountryName(c) ?? c).join(', ')} · ${post.url}`, {
            data: { url: post.url, network: post.network, need: post.need, worker },
          });
          continue;
        }
        // Every buyer becomes a lead: with no email or phone in the post, it is kept under Needs contact to answer on the post.
        const contactless = !reachablePost(post);
        if (contactless) answerByHand += 1;
        judged.set(post.url, post);
        const who = post.business || post.poster || (post.handle ? `@${post.handle}` : 'Someone');
        await ctx.emit('scout', 'leads_spotted', `${who} asked on ${NETWORK_LABEL[post.network]} for ${post.need} · fit ${post.fit}${contactless ? ' · no contact in the post: reply on it' : ''}`, {
          level: 'success',
          data: { company: name, url: post.url, network: post.network, fit: post.fit, need: post.need, reason: post.reason, emails: post.emails, phones: post.phones, worker },
        });
        const candidate = candidateFromPost(post);
        candidate.query = `Asked for “${plan.topic}” (${NETWORK_LABEL[network]} posts)`;
        await pursue(candidate);
      }
    }
    return unseen.length;
  };

  const searches = plans.flatMap((plan) => networks.flatMap((network) => countries.map((country) => ({ plan, network, country }))));
  for (let round = 1; round <= POST_ROUNDS && !goalMet(); round++) {
    let fresh = 0;
    updateAgent('scout', {
      status: 'running',
      currentTask: `Buyer posts, round ${round}: ${searches.length} searches, ${scouts.size} scouts at a time · ${target.accepted}/${target.goal} leads`,
      active: null,
      queued: searches.slice(0, 12).map((s, i) => ({ id: `posts-${round}-${i}`, label: truncate(`${s.plan.topic} · ${NETWORK_LABEL[s.network]}${s.country ? ` · ${s.country}` : ''}`, 80) })),
    });
    for (const s of searches) {
      if (goalMet() || !(await target.waitForRoom(ctx.control))) break;
      await ctx.control.checkpoint();
      await scouts.run(`${s.plan.topic} · ${NETWORK_LABEL[s.network]}`, `Searching ${NETWORK_LABEL[s.network]} for “${truncate(s.plan.topic, 50)}”`, async (worker) => {
        if (goalMet()) return;
        fresh += await runSearch(s.plan, s.network, s.country, round, worker);
      });
    }
    await scouts.drain();
    updateAgent('scout', { queued: [] });
    if (fresh === 0) break;
  }
  if (!target.reached && target.accepted + answerByHand >= target.goal) {
    await ctx.emit('scout', 'target_reached', `${target.accepted + answerByHand} buyer leads found (${answerByHand} to answer on their post): the target of ${target.goal} is reached`, { level: 'success' });
  }
  if (unplaced) {
    await ctx.emit('scout', 'posts_unplaced', `${unplaced} buyer post(s) left out because they do not say they are in ${ctx.brand.name}'s countries`);
  }
  return answerByHand;
}

/** Public pages of businesses that are likely customers. */
async function huntPages(
  ctx: RunContext,
  scouts: WorkerPool,
  target: LeadTarget,
  networks: SocialNetwork[],
  countries: (string | undefined)[],
  hints: string[],
  judged: Map<string, JudgedAccount>,
  pursue: Pursue,
): Promise<void> {
  const on = list(networks);
  updateAgent('scout', { status: 'running', currentTask: `Planning ${on} page searches for ${ctx.brand.name}`, active: null });
  let plans: SocialPlan[];
  try {
    plans = await planSocialSearches(ctx.brand, hints);
  } catch (error) {
    if (isFatalError(error)) throw error;
    ctx.stats.errors += 1;
    await ctx.emit('scout', 'plan_failed', `Could not plan ${on} searches: ${errorMessage(error)}`, { level: 'error' });
    plans = hints.map((niche) => ({ niche, signals: ['now open', 'opening soon'], why: 'Business type chosen by the team' }));
  }
  if (!plans.length) {
    await ctx.emit('scout', 'no_results', `No ${on} searches could be planned: type a few business types in Run settings or analyse the website on Lead sources`, { level: 'warn' });
    return;
  }
  await ctx.emit('scout', 'plan_ready', `Business pages on ${on}: ${plans.length} business types · ${plans.slice(0, 5).map((p) => p.niche).join(', ')}${plans.length > 5 ? '…' : ''}`, {
    level: 'success',
    data: { plans, networks },
  });

  const seen = new Set<string>();
  let processed = 0;

  /** One search on one network, run by one scout sub-agent: search, rate the pages, hand good ones on. */
  const runSearch = async (plan: SocialPlan, network: SocialNetwork, country: string | undefined, round: number, worker: string): Promise<number> => {
    const where = country ? ` in ${anyCountryName(country) ?? country}` : '';
    await ctx.emit('scout', 'search_started', `Searching ${NETWORK_LABEL[network]} for ${plan.niche} pages${where}`, { data: { niche: plan.niche, network, country, round, worker } });
    let found: { query: string; accounts: SocialAccount[] };
    try {
      found = await searchAccounts(plan, network, country, round);
    } catch (error) {
      if (isFatalError(error)) throw error;
      ctx.stats.errors += 1;
      await ctx.emit('scout', 'search_failed', `${NETWORK_LABEL[network]} search failed: ${errorMessage(error)}`, { level: 'warn', data: { niche: plan.niche, country, worker } });
      return 0;
    }
    const fresh = found.accounts.filter((a) => !seen.has(a.url));
    fresh.forEach((a) => seen.add(a.url));
    await ctx.emit('scout', 'search_results', `${found.query}: ${fresh.length} new page(s)`, {
      data: { source: network, query: found.query, round, results: fresh.slice(0, 10).map((a) => ({ title: a.name, url: a.url })), worker },
    });
    for (let i = 0; i < fresh.length && !target.reached; i += JUDGE_BATCH) {
      await ctx.control.checkpoint();
      const batch = fresh.slice(i, i + JUDGE_BATCH);
      await ctx.emit('scout', 'judging', `Rating ${batch.length} ${NETWORK_LABEL[network]} pages against ${ctx.brand.name}`, { data: { worker } });
      let good: JudgedAccount[];
      try {
        good = await judgeAccounts(batch, ctx.brand);
      } catch (error) {
        if (isFatalError(error)) throw error;
        ctx.stats.errors += 1;
        await ctx.emit('scout', 'agent_error', `Could not rate ${NETWORK_LABEL[network]} pages: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
        continue;
      }
      processed += batch.length;
      updateAgent('scout', { processed });
      const kept = new Set(good.map((g) => g.url));
      const dropped = batch.filter((b) => !kept.has(b.url));
      if (dropped.length) {
        await ctx.emit('scout', 'pages_dropped', `Not a fit for ${ctx.brand.name}: ${dropped.slice(0, 5).map((d) => d.name).join(', ')}${dropped.length > 5 ? ` and ${dropped.length - 5} more` : ''}`, {
          data: { pages: dropped.map((d) => ({ name: d.name, url: d.url })), worker },
        });
      }
      for (const account of good) {
        if (target.reached) break;
        judged.set(account.url, account);
        await ctx.emit('scout', 'leads_spotted', `${account.business} on ${NETWORK_LABEL[account.network]} · fit ${account.fit}: ${truncate(account.reason, 110)}`, {
          level: 'success',
          data: { company: account.business, url: account.url, network: account.network, fit: account.fit, reason: account.reason, worker },
        });
        const candidate = candidateFromAccount(account);
        candidate.query = `${plan.niche} (${NETWORK_LABEL[network]})`;
        await pursue(candidate);
      }
    }
    return fresh.length;
  };

  const searches = plans.flatMap((plan) => networks.flatMap((network) => countries.map((country) => ({ plan, network, country }))));
  for (let round = 1; round <= MAX_ROUNDS && !target.reached; round++) {
    let fresh = 0;
    updateAgent('scout', {
      status: 'running',
      currentTask: `Business pages, round ${round}: ${searches.length} searches, ${scouts.size} scouts at a time · ${target.accepted}/${target.goal} leads`,
      active: null,
      queued: searches.slice(0, 12).map((s, i) => ({ id: `pages-${round}-${i}`, label: truncate(`${s.plan.niche} · ${NETWORK_LABEL[s.network]}${s.country ? ` · ${s.country}` : ''}`, 80) })),
    });
    for (const s of searches) {
      if (!(await target.waitForRoom(ctx.control))) break;
      await ctx.control.checkpoint();
      await scouts.run(`${s.plan.niche} · ${NETWORK_LABEL[s.network]}`, `Searching ${NETWORK_LABEL[s.network]} for ${truncate(s.plan.niche, 50)} pages`, async (worker) => {
        if (target.reached) return;
        fresh += await runSearch(s.plan, s.network, s.country, round, worker);
      });
    }
    await scouts.drain();
    updateAgent('scout', { queued: [] });
    if (fresh === 0) break; // the index has nothing new for these business types
  }
}

/**
 * LinkedIn agent in a social run: the public profile of the person who posted, from the search
 * engine's LinkedIn index (linkedin.com is never opened). Two sub-agents; one lookup per poster.
 */
function linkedinFollowUp() {
  let pool: WorkerPool | undefined;
  let checked = 0;
  let found = 0;
  return async (p: Prospect, ctx: RunContext): Promise<void> => {
    const poster = p.post?.poster;
    if (!poster || !looksLikePersonName(poster) || p.linkedinChecked || !linkedinEnabled()) return;
    pool ??= new WorkerPool('linkedin', 2);
    let failure: unknown;
    await new Promise<void>((resolve) => {
      void pool!.run(poster, `Looking up ${poster} on LinkedIn`, async (worker) => {
        try {
          updateAgent('linkedin', { status: 'running', currentTask: `Looking up ${poster} on LinkedIn` });
          const match = await findPosterLinkedIn({ name: poster, business: p.post?.business, country: p.author.country ?? undefined, network: p.post?.network, postUrl: p.post?.url });
          p.linkedinChecked = true;
          checked += 1;
          if (match) {
            found += 1;
            p.linkedin = match;
            await ctx.emit('linkedin', 'profile_found', `${poster}: LinkedIn ${match.url.replace(/^https?:\/\/(www\.)?/, '')}${match.headline ? ` · ${truncate(match.headline, 70)}` : ''}`, {
              level: 'success',
              data: { author: poster, url: match.url, confidence: match.confidence, worker },
            });
          } else {
            await ctx.emit('linkedin', 'profile_not_found', `${poster}: no public LinkedIn profile that clearly matches`, { data: { author: poster, worker } });
          }
        } catch (error) {
          if (isFatalError(error)) failure = error;
          else await ctx.emit('linkedin', 'agent_error', `LinkedIn lookup for ${poster} failed: ${errorMessage(error)}`, { level: 'warn', data: { worker } });
        } finally {
          updateAgent('linkedin', { status: 'waiting', currentTask: `${found} of ${checked} posters found on LinkedIn` });
          resolve();
        }
      });
    });
    if (failure) throw failure;
  };
}

/**
 * Phone hunter in a social run: one web search for the phone (and email) printed next to the
 * business's name. A person's post with no business named has nothing to search: reply on the post.
 */
async function huntSocialContact(p: Prospect, ctx: RunContext, worker: string): Promise<void> {
  const company = p.post ? p.post.business : p.author.institution ?? undefined;
  const w = { worker };
  if (!company) {
    await ctx.emit('phone', 'phone_skipped', `${p.author.name}: a person's post with no business named, nothing to search · reply on the post`, { data: { author: p.author.name, ...w } });
    return;
  }
  await ctx.emit('phone', 'phone_search', `Searching the phone of ${company}`, { data: { company, ...w } });
  const found = await searchBusinessContact(company, p.author.country ?? undefined);
  if (!found) {
    await ctx.emit('phone', 'phone_not_found', `${company}: no phone printed next to its name in search results`, { data: { company, ...w } });
    return;
  }
  p.sources.push({ url: found.sourceUrl, type: 'SEARCH', title: `Search: ${found.query} · ${truncate(found.sourceTitle, 80)}` });
  if (found.phone && needsPhone(p)) {
    p.phone = { value: found.phone, raw: found.phone, sourceUrl: found.sourceUrl, sourceType: 'WEB_PAGE', isGeneric: false };
    p.phones = [p.phone, ...(p.phones ?? []).filter((ph) => ph.value !== found.phone)].slice(0, 3);
    await ctx.emit('phone', 'phone_found', `${company}: phone ${found.phone}`, { level: 'success', data: { phone: found.phone, sourceUrl: found.sourceUrl, ...w } });
  }
  if (found.email && !p.email) {
    const verified = await verifyMx(found.email).catch(() => false);
    p.email = { value: found.email, raw: found.email, method: 'text', sourceUrl: found.sourceUrl, sourceType: 'WEB_PAGE', isGeneric: isGenericEmail(found.email), verified, domainMismatch: false };
    p.emails = [p.email];
    await ctx.emit('phone', 'email_found', `${company}: email ${found.email}`, { level: 'success', data: { email: found.email, sourceUrl: found.sourceUrl, ...w } });
  }
}
