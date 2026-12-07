import type { FastifyInstance } from 'fastify';
import { checkDatabase } from '../../db/pool.js';
import { checkRedis } from '../../queues/redis.js';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  // "Fastify reports that the service is ready" — so ready means both stores answer.
  app.get('/health', async (_request, reply) => {
    const [database, redis] = await Promise.all([checkDatabase(), checkRedis()]);
    const ready = database && redis;

    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ok' : 'degraded',
      checks: { database, redis },
    });
  });
}
