import cors from '@fastify/cors';
import Fastify, { LogController } from 'fastify';
import { config, liveReadiness } from './config.js';
import { closeBrowser } from './lib/browser.js';
import { prisma } from './lib/db.js';
import { logger } from './lib/logger.js';
import { runManager } from './orchestrator/run-manager.js';
import { apiRoutes } from './routes/api.js';
import { streamRoutes } from './routes/stream.js';

const app = Fastify({ loggerInstance: logger, logController: new LogController({ disableRequestLogging: true }) });

await app.register(cors, {
  origin: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
});
await app.register(streamRoutes);
await app.register(apiRoutes);

await runManager.recover();

const readiness = liveReadiness();
if (readiness.ready) logger.info('live mode available');
else logger.warn({ missing: readiness.missing }, 'live mode unavailable: runs will use demo mode');
for (const warning of readiness.warnings) logger.warn(warning);

await app.listen({ host: config.HOST, port: config.PORT });

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  runManager.shutdown();
  await app.close().catch(() => undefined);
  await closeBrowser();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
