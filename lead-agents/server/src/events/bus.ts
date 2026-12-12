import { EventEmitter } from 'node:events';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';

export type AgentKey = 'linkedin' | 'scout' | 'researcher' | 'phone' | 'analyst' | 'qualifier' | 'outreach';
export type EventAgent = AgentKey | 'system';
export type EventLevel = 'info' | 'success' | 'warn' | 'error';

/** One message on the live stream. `event` messages are persisted to agent_events. */
export type StreamMessage =
  | { kind: 'event'; id: string; payload: SerializedEvent }
  | { kind: 'agent'; payload: unknown }
  | { kind: 'run'; payload: unknown }
  | { kind: 'lead'; payload: unknown }
  | { kind: 'draft'; payload: unknown }
  | { kind: 'token'; payload: { draftId: string; leadId: string; token: string; reset?: boolean } }
  | { kind: 'stats'; payload: unknown }
  | { kind: 'linkedin'; payload: unknown };

export interface SerializedEvent {
  id: string;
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

  publish(message: StreamMessage): void {
    this.emit('message', message);
  }

  /** Persist an agent action to agent_events, then stream it. */
  async event(input: EmitInput): Promise<SerializedEvent | null> {
    try {
      const row = await prisma.agentEvent.create({
        data: {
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
      this.publish({ kind: 'event', id: payload.id, payload });
      return payload;
    } catch (error) {
      logger.error({ err: error, input }, 'failed to persist agent event');
      return null;
    }
  }
}

export const bus = new Bus();
