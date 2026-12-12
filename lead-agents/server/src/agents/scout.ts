import { updateAgent } from '../events/agents.js';
import { classifyEmailDomain, isGenericEmail, verifyMx } from '../lib/contact.js';
import { surnameOf } from '../lib/util.js';
import type { RunContext, Prospect, EmailFinding } from '../orchestrator/types.js';
import { WorkerPool } from '../orchestrator/workers.js';
import { searchSource, SOURCES, type DiscoveryParams } from './researcher/discovery.js';

/**
 * Agent 0: the Lead scout.
 *
 * It replaces the one-search-at-a-time discovery: every topic × source search of a page runs on
 * its own scout sub-agent in parallel (each source is a different host, so the polite per-host
 * rate limit is not the bottleneck). It then
 *  - merges records of the same paper + author found by several sources (keeping the richest data),
 *  - turns emails printed in the paper record (PubMed affiliations) into verified contacts, so
 *    those authors skip the researcher's slow open-web email search entirely ("fast lane"),
 *  - orders the page: fast-lane authors first, then confirmed corresponding authors.
 */
export class LeadScout {
  readonly pool: WorkerPool;
  private readonly seen = new Set<string>();
  totals = { authors: 0, fastLane: 0 };
  private cancelled = false;

  constructor(
    private readonly params: Omit<DiscoveryParams, 'page'>,
    private readonly ctx: RunContext,
    size: number,
  ) {
    this.pool = new WorkerPool('scout', Math.max(1, size));
  }

  /** Authors of one result page, new to this run, merged, harvested and ordered. */
  async page(page: number): Promise<Prospect[]> {
    const { topics } = this.params;
    updateAgent('scout', {
      status: 'running',
      currentTask: `Page ${page}: ${topics.length * SOURCES.length} searches across OpenAlex, Crossref and PubMed, ${this.pool.size} at a time`,
      active: null,
      queued: [],
    });
    const batches: Prospect[][] = [];
    for (const topic of topics) {
      for (const source of SOURCES) {
        if (this.cancelled) break;
        await this.pool.run(`${source.label} · ${topic}`, `Searching ${source.label} for “${topic}”`, async (worker) => {
          if (this.cancelled) return;
          batches.push(await searchSource(source, topic, { ...this.params, page }, this.ctx, this.seen, { agent: 'scout', worker }));
        });
      }
    }
    await this.pool.drain();

    const merged = mergeProspects(batches.flat());
    const fast = await harvestContacts(merged);
    const ordered = orderProspects(merged);
    this.totals.authors += ordered.length;
    this.totals.fastLane += fast;
    updateAgent('scout', {
      status: 'waiting',
      currentTask: `Page ${page} done: ${ordered.length} new authors, ${fast} with a verified email from the paper record`,
      processed: this.totals.authors,
    });
    await this.ctx.emit(
      'scout',
      'scout_page_done',
      `Page ${page}: ${ordered.length} new authors${fast ? `, ${fast} go straight to the Phone hunter with an email printed in PubMed` : ''}`,
      { level: fast ? 'success' : 'info', data: { page, authors: ordered.length, fastLane: fast } },
    );
    return ordered;
  }

  /** No new searches start; the ones already running finish. */
  cancel(): void {
    this.cancelled = true;
  }

  done(): void {
    updateAgent('scout', {
      status: 'idle',
      currentTask: `Scouted ${this.totals.authors} authors · ${this.totals.fastLane} fast-lane leads`,
      active: null,
      queued: [],
    });
  }
}

function mergeKey(p: Prospect): string | null {
  return p.paper.doi ? `${p.paper.doi}|${surnameOf(p.author.name)}` : null;
}

/**
 * The same author of the same paper, found by more than one source: keep one record, preferring
 * the one with a harvested email, and fill its gaps (ORCID, OpenAlex ID, domain, country) from the others.
 */
export function mergeProspects(list: Prospect[]): Prospect[] {
  const byKey = new Map<string, Prospect>();
  const out: Prospect[] = [];
  for (const p of list) {
    const key = mergeKey(p);
    if (!key) {
      out.push(p);
      continue;
    }
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, p);
      out.push(p);
      continue;
    }
    const [keep, other] = !existing.harvested && p.harvested ? [p, existing] : [existing, p];
    keep.author.orcid ??= other.author.orcid;
    keep.author.openalexId ??= other.author.openalexId;
    keep.author.institutionDomain ??= other.author.institutionDomain;
    keep.author.country ??= other.author.country;
    keep.author.institution ??= other.author.institution;
    keep.author.correspondingConfirmed ||= other.author.correspondingConfirmed;
    keep.paper.pmid ??= other.paper.pmid;
    keep.paper.journal ??= other.paper.journal;
    if (!keep.paper.topics.length) keep.paper.topics = other.paper.topics;
    for (const s of other.sources) if (!keep.sources.some((k) => k.url === s.url)) keep.sources.push(s);
    if (keep !== existing) {
      out[out.indexOf(existing)] = keep;
      byKey.set(key, keep);
    }
  }
  return out;
}

/**
 * Verifies each harvested email (domain has MX, not a generic mailbox) and records it as the author's
 * contact, sourced to the paper record. Returns how many authors are now on the fast lane.
 */
export async function harvestContacts(list: Prospect[], mx: (email: string) => Promise<boolean> = verifyMx): Promise<number> {
  const candidates = list.filter((p) => p.harvested && !p.email);
  const checks = await Promise.all(candidates.map((p) => mx(p.harvested!.email)));
  let fast = 0;
  candidates.forEach((p, i) => {
    const h = p.harvested!;
    if (!checks[i] || isGenericEmail(h.email)) return;
    const { mismatch } = classifyEmailDomain(h.email, p.author.institutionDomain);
    const finding: EmailFinding = {
      value: h.email,
      raw: h.raw,
      sourceUrl: h.sourceUrl,
      sourceType: 'PUBMED',
      isGeneric: false,
      method: 'text',
      verified: true,
      domainMismatch: mismatch,
    };
    p.email = finding;
    p.emails = [finding];
    p.fastLane = true;
    fast += 1;
  });
  return fast;
}

/** Fast-lane authors first (they need no researcher), then confirmed corresponding authors. */
export function orderProspects(list: Prospect[]): Prospect[] {
  const rank = (p: Prospect) => (p.fastLane ? 0 : p.author.correspondingConfirmed ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b));
}
