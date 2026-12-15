import { bus } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { errorMessage } from '../lib/util.js';
import { strategistBusy } from '../agents/strategist.js';
import { runManager } from './run-manager.js';

/**
 * Autopilot: starts a brand's lead hunt by itself on the weekdays and hour the operator chose, with the
 * brand's applied plan. It only finds, qualifies and drafts: every email still waits for a reviewer
 * to approve it in the review queue. A brand that is already running, being analysed, or has no
 * plan is skipped for the day with a note in its activity feed.
 */

export interface AutopilotSchedule {
  autoRun: boolean;
  autoRunDays: number[];
  autoRunHour: number;
  lastAutoRunAt: Date | null;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * Due when it is switched on, today is one of its days, its hour has come (a server that was off at
 * that hour catches up later the same day), and it has not started today yet.
 */
export function autopilotDue(schedule: AutopilotSchedule, now = new Date()): boolean {
  if (!schedule.autoRun) return false;
  if (!schedule.autoRunDays.includes(now.getDay())) return false;
  if (now.getHours() < schedule.autoRunHour) return false;
  return !(schedule.lastAutoRunAt && sameDay(schedule.lastAutoRunAt, now));
}

/** The next time the schedule starts a run, for the dashboard; null when it is off or has no days. */
export function nextAutoRun(schedule: AutopilotSchedule, now = new Date()): Date | null {
  if (!schedule.autoRun || !schedule.autoRunDays.length) return null;
  for (let offset = 0; offset < 8; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, schedule.autoRunHour, 0, 0, 0);
    if (!schedule.autoRunDays.includes(day.getDay())) continue;
    if (offset === 0 && (schedule.lastAutoRunAt && sameDay(schedule.lastAutoRunAt, now))) continue;
    // Today's hour already passed and it has not run: it starts at the next check.
    return offset === 0 && day < now ? now : day;
  }
  return null;
}

async function note(brandId: string, message: string, level: 'info' | 'success' | 'warn' = 'info') {
  await bus.event({ brandId, agent: 'system', type: 'autopilot', message, level, data: { autopilot: true } }).catch(() => undefined);
}

let ticking = false;

/** One check: starts every brand that is due. */
export async function autopilotTick(now = new Date()): Promise<string[]> {
  if (ticking) return [];
  ticking = true;
  const started: string[] = [];
  try {
    const brands = await prisma.brand.findMany({
      where: { autoRun: true },
      select: { id: true, name: true, autoRun: true, autoRunDays: true, autoRunHour: true, autoRunLeads: true, lastAutoRunAt: true },
    });
    for (const brand of brands) {
      if (!autopilotDue(brand, now)) continue;
      // Marked first, so a failing start is not retried every minute.
      await prisma.brand.update({ where: { id: brand.id }, data: { lastAutoRunAt: now } });
      if (runManager.current(brand.id)) {
        await note(brand.id, `Autopilot: ${brand.name} was already running, so today’s scheduled run was skipped`);
        continue;
      }
      if (strategistBusy(brand.id)) {
        await note(brand.id, `Autopilot: ${brand.name}’s website was being analysed, so today’s scheduled run was skipped`, 'warn');
        continue;
      }
      try {
        await runManager.start({ brandId: brand.id, mode: 'live', maxLeads: brand.autoRunLeads });
        started.push(brand.id);
        await note(brand.id, `Autopilot started ${brand.name}’s lead hunt for ${brand.autoRunLeads} leads. Drafts wait for your review; nothing is sent by itself.`, 'success');
      } catch (error) {
        await note(brand.id, `Autopilot could not start ${brand.name}’s run: ${errorMessage(error)}`, 'warn');
      }
    }
  } catch (error) {
    logger.warn({ err: errorMessage(error) }, 'autopilot check failed');
  } finally {
    ticking = false;
  }
  return started;
}

/** Checks every minute while the server runs. */
export function startAutopilot(intervalMs = 60_000): () => void {
  const timer = setInterval(() => void autopilotTick(), intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
