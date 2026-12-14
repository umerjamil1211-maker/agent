import { EventEmitter } from 'node:events';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { currentBrandId } from '../lib/brand-context.js';

export type AgentKey = 'linkedin' | 'scout' | 'researcher' | 'phone' | 'analyst' | 'qualifier' | 'outreach';
export type EventAgent = AgentKey | 'system';
export type EventLevel = 'info' | 'success' | 'warn' | 'error';

/**
 * One message on the live stream. `event` messages are persisted to agent_events. `brandId` says
 * which brand's dashboard it belongs to (null: every brand, e.g. a mailbox setting).
 */
export type StreamMessage = (
  | { kind: 'event'; id: string; payload: SerializedEvent }
  | { kind: 'agent'; payload: unknown }
  | { kind: 'run'; payload: unknown }
  | { kind: 'lead'; payload: unknown }
  | { kind: 'draft'; payload: unknown }
  | { kind: 'token'; payload: { draftId: string; leadId: string; token: string; reset?: boolean } }
  | { kind: 'stats'; payload: unknown }
  | { kind: 'linkedin'; payload: unknown }
  | { kind: 'brands'; payload: unknown }
) & { brandId?: string | null };

export interface SerializedEvent {
  id: string;
  brandId: string | null;
  runId: string | null;
  agent: string;
  type: string;
  level: string;
  message: string;
  leadId: string | null;
  data: unknown;
  createdAt: string;
}

export interface EmitInput {
  /** Default: the brand of the work running now, else the lead's brand. */
  brandId?: string | null;
  runId?: string | null;
  agent: EventAgent;
  type: string;
  message: string;
  level?: EventLevel;
  leadId?: string | null;
  data?: Record<string, unknown>;
}

export function serializeEvent(row: {
  id: bigint;
  brandId?: string | null;
  runId: string | null;
  agent: string;
  type: string;
  level: string;
  message: string;
  leadId: string | null;
  data: unknown;
  createdAt: Date;
}): SerializedEvent {
  return {
    id: row.id.toString(),
    brandId: row.brandId ?? null,
    runId: row.runId,
    agent: row.agent,
    type: row.type,
    level: row.level,
    message: row.message,
    leadId: row.leadId,
    data: row.data ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

class Bus extends EventEmitter {
  constructor() {
    super();
    // Every open dashboard tab is a listener.
    this.setMaxListeners(500);
  }

  /** Stream a message; it is tagged with the brand of the work running now unless it names one. */
  publish(message: StreamMessage): void {
    this.emit('message', message.brandId === undefined ? { ...message, brandId: currentBrandId() } : message);
  }

  private async brandOf(input: EmitInput): Promise<string | null> {
    if (input.brandId !== undefined) return input.brandId;
    const current = currentBrandId();
    if (current) return current;
    if (input.leadId) {
      const lead = await prisma.lead.findUnique({ where: { id: input.leadId }, select: { brandId: true } }).catch(() => null);
      return lead?.brandId ?? null;
    }
    return null;
  }

  /** Persist an agent action to agent_events, then stream it. */
  async event(input: EmitInput): Promise<SerializedEvent | null> {
    try {
      const brandId = await this.brandOf(input);
      const row = await prisma.agentEvent.create({
        data: {
          brandId,
          runId: input.runId ?? null,
          agent: input.agent,
          type: input.type,
          level: input.level ?? 'info',
          message: input.message,
          leadId: input.leadId ?? null,
          data: (input.data ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      const payload = serializeEvent(row);
      this.publish({ kind: 'event', id: payload.id, payload, brandId });
      return payload;
    } catch (error) {
      logger.error({ err: error, input }, 'failed to persist agent event');
      return null;
    }
  }
}

export const bus = new Bus();
