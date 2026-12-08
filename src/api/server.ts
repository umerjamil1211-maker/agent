import Fastify from 'fastify';
import { dashboardRoutes } from './routes/dashboard.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { pool } from '../db/pool.js';
import { workflowRoutes } from './routes/workflow.js';
import { approvalRoutes } from './routes/approvals.js';
import { eventsRoutes } from './routes/events.js';
import { healthRoutes } from './routes/health.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

const app = Fastify({ loggerInstance: logger });

// Keep the raw body so the HMAC signature is verified over exactly what was sent,
// not over a re-serialized object.
app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
  const raw = typeof body === 'string' ? body : body.toString('utf8');
  request.rawBody = raw;

  if (raw.length === 0) {
    done(null, {});
    return;
  }
  
  try {
    done(null, JSON.parse(raw));
  } catch (error) {
    done(error as Error, undefined);
  }
});

await pool.query('SELECT 1 FROM workflow_tasks LIMIT 1');

await app.register(healthRoutes);
await app.register(dashboardRoutes);
await app.register(eventsRoutes);
await app.register(approvalRoutes);
await app.register(workflowRoutes);

const shutdown = async (signal: string): Promise<void> => {
  app.log.info({ signal }, 'api shutting down');
  await app.close();
  await pool.end();
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ host: env.HOST, port: env.PORT });
} catch (error) {
  app.log.error({ err: error }, 'failed to start api');
  process.exit(1);
}
