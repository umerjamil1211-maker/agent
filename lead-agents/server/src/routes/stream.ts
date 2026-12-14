import type { FastifyInstance } from 'fastify';
import { bus, serializeEvent, type StreamMessage } from '../events/bus.js';
import { prisma } from '../lib/db.js';
import { runManager } from '../orchestrator/run-manager.js';

/**
 * GET /api/stream: Server-Sent Events. Named events: event | agent | run | lead | draft | token | hello.
 * Persisted agent events carry an id, so a reconnecting browser (Last-Event-ID) gets what it missed.
 */
export async function streamRoutes(app: FastifyInstance) {
  app.get('/api/stream', async (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'access-control-allow-origin': String(request.headers.origin ?? '*'),
      'access-control-allow-credentials': 'true',
    });

    const write = (event: string, data: unknown, id?: string) => {
      res.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    res.write('retry: 3000\n\n');
    // Every brand's messages share one stream; each carries its brandId and the dashboard keeps the selected brand's.
    write('hello', { activeRuns: runManager.all(), serverTime: new Date().toISOString() });

    const lastEventId = request.headers['last-event-id'];
    if (typeof lastEventId === 'string' && /^\d+$/.test(lastEventId)) {
      const missed = await prisma.agentEvent.findMany({ where: { id: { gt: BigInt(lastEventId) } }, orderBy: { id: 'asc' }, take: 500 });
      for (const row of missed) {
        const payload = serializeEvent(row);
        write('event', payload, payload.id);
      }
    }

    const onMessage = (message: StreamMessage) => {
      if (message.kind === 'event') write('event', message.payload, message.id);
      else {
        const payload = message.payload;
        // Tag every object payload with its brand so the dashboard can tell brands apart.
        write(message.kind, payload && typeof payload === 'object' && !Array.isArray(payload) ? { brandId: message.brandId ?? null, ...payload } : payload);
      }
    };
    bus.on('message', onMessage);
    const heartbeat = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), 15_000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      bus.off('message', onMessage);
    });
  });
}
