import type { Lead, Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { bus } from '../../events/bus.js';
import { prisma } from '../../lib/db.js';
import { findLinkedInProfile, linkedinEnabled, type LinkedInMatch } from '../../lib/linkedin.js';
import { logger } from '../../lib/logger.js';
import { serializeLead } from '../../lib/serialize.js';
import { errorMessage } from '../../lib/util.js';
import { isFatalError } from '../../orchestrator/types.js';

export class LinkedInNotConfigured extends Error {
  constructor() {
    super(
      config.LINKEDIN_LOOKUP
        ? config.SEARCH_PROVIDER === 'openai'
          ? 'LinkedIn lookup needs web search: set OPENAI_API_KEY and OPENAI_MODEL in server/.env'
          : 'LinkedIn lookup needs web search: set SEARCH_API_KEY in server/.env'
        : 'LinkedIn lookup is turned off (LINKEDIN_LOOKUP=false)',
    );
  }
}

function foundMessage(name: string, m: LinkedInMatch): string {
  return `LinkedIn profile for ${name} (${m.confidence} confidence)${m.headline ? `: ${m.headline}` : ''}`;
}

function leadUpdate(match: LinkedInMatch | null): Prisma.LeadUpdateInput {
  if (!match) return { linkedinCheckedAt: new Date() };
  return {
    linkedinUrl: match.url,
    linkedinHeadline: match.headline ?? null,
    linkedinLocation: match.location ?? null,
    linkedinConfidence: match.confidence,
    linkedinReasons: match.reasons,
    linkedinCheckedAt: new Date(),
  };
}

/** Look up one stored lead now, store the result and stream the updated lead. */
export async function lookupLeadLinkedIn(lead: Lead): Promise<{ lead: Lead; match: LinkedInMatch | null }> {
  if (!linkedinEnabled()) throw new LinkedInNotConfigured();
  const match = await findLinkedInProfile(lead);
  // A miss never erases a profile matched earlier.
  const updated = await prisma.lead.update({ where: { id: lead.id }, data: match || !lead.linkedinUrl ? leadUpdate(match) : { linkedinCheckedAt: new Date() } });
  bus.publish({ kind: 'lead', payload: serializeLead(updated) });
  await bus.event({
    agent: 'linkedin',
    type: match ? 'linkedin_found' : 'linkedin_not_found',
    level: match ? 'success' : 'info',
    leadId: lead.id,
    message: match ? foundMessage(lead.name, match) : `No LinkedIn profile could be matched to ${lead.name} with confidence`,
    data: match ? { url: match.url, headline: match.headline, location: match.location, confidence: match.confidence, reasons: match.reasons } : undefined,
  });
  return { lead: updated, match };
}

// ---------------------------------------------------------------- bulk lookup for leads already in the CRM

export interface LinkedInJobState {
  running: boolean;
  total: number;
  done: number;
  found: number;
  failed: number;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
}

const job: LinkedInJobState & { stop: boolean } = { running: false, total: 0, done: 0, found: 0, failed: 0, startedAt: null, endedAt: null, error: null, stop: false };

export function linkedinJobState(): LinkedInJobState {
  const { stop: _stop, ...state } = job;
  return state;
}

function publishJob(): void {
  bus.publish({ kind: 'linkedin', payload: linkedinJobState() });
}

export class LinkedInJobConflict extends Error {}

/**
 * Look up every lead that has not been checked yet (or `recheck` = all leads without a profile),
 * one at a time, in the background. Returns at once with the job state.
 */
export function startLinkedInBackfill(options: { recheck?: boolean; limit?: number; brandId?: string } = {}): Promise<LinkedInJobState> {
  if (job.running) throw new LinkedInJobConflict('A LinkedIn lookup is already running');
  if (!linkedinEnabled()) throw new LinkedInNotConfigured();
  const brand: Prisma.LeadWhereInput = options.brandId ? { brandId: options.brandId } : {};
  const where: Prisma.LeadWhereInput = options.recheck ? { ...brand, linkedinUrl: null, isDemo: false } : { ...brand, linkedinCheckedAt: null, isDemo: false };
  return (async () => {
    const leads = await prisma.lead.findMany({ where, orderBy: { updatedAt: 'desc' }, take: options.limit ?? 200 });
    Object.assign(job, { running: true, total: leads.length, done: 0, found: 0, failed: 0, startedAt: new Date().toISOString(), endedAt: null, error: null, stop: false });
    publishJob();
    await bus.event({ brandId: options.brandId ?? null, agent: 'linkedin', type: 'linkedin_backfill_started', message: `Looking up LinkedIn profiles for ${leads.length} leads` });

    void (async () => {
      try {
        for (const lead of leads) {
          if (job.stop) break;
          try {
            const { match } = await lookupLeadLinkedIn(lead);
            if (match) job.found += 1;
          } catch (error) {
            job.failed += 1;
            if (isFatalError(error)) {
              job.error = errorMessage(error);
              break;
            }
            logger.warn({ err: errorMessage(error), leadId: lead.id }, 'LinkedIn lookup failed');
          }
          job.done += 1;
          publishJob();
        }
      } finally {
        job.running = false;
        job.endedAt = new Date().toISOString();
        publishJob();
        await bus.event({
          brandId: options.brandId ?? null,
          agent: 'linkedin',
          type: 'linkedin_backfill_done',
          level: job.error ? 'error' : 'success',
          message: job.error
            ? `LinkedIn lookup stopped: ${job.error}`
            : `LinkedIn lookup finished: ${job.found} of ${job.done} leads matched${job.failed ? ` · ${job.failed} failed` : ''}`,
          data: linkedinJobState() as unknown as Record<string, unknown>,
        });
      }
    })();
    return linkedinJobState();
  })();
}

export function stopLinkedInBackfill(): LinkedInJobState {
  job.stop = true;
  return linkedinJobState();
}
