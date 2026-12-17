import cors from '@fastify/cors';
import Fastify, { LogController } from 'fastify';
import { config, liveReadiness } from './config.js';
import { closeBrowser } from './lib/browser.js';
import { prisma } from './lib/db.js';
import { logger } from './lib/logger.js';
import { errorMessage } from './lib/util.js';
import { runManager } from './orchestrator/run-manager.js';
import { apiRoutes } from './routes/api.js';
import { ensureAdminUser, installAuth } from './routes/auth.js';
import { smtpRoutes } from './routes/smtp.js';
import { whatsappRoutes } from './routes/whatsapp.js';
import { sourceRoutes } from './routes/sources.js';
import { brandRoutes } from './routes/brands.js';
import { marketingRoutes, startPostScheduler } from './routes/marketing.js';
import { socialRoutes } from './routes/social.js';
import { startInboxSync } from './orchestrator/social-inbox.js';
import { recoverStrategy } from './agents/strategist.js';
import { streamRoutes } from './routes/stream.js';
import { startAutopilot } from './orchestrator/autopilot.js';

const app = Fastify({ loggerInstance: logger, logController: new LogController({ disableRequestLogging: true }) });

const allowedOrigins = config.CORS_ORIGIN.split(',').map((o) => o.trim());
// The dashboard on port 3000 of this PC, opened by localhost or by its address on the local network.
const LOCAL_DASHBOARD = /^http:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+):3000$/i;

await app.register(cors, {
  origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin) || LOCAL_DASHBOARD.test(origin)),
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  // The session cookie rides along with the dashboard's requests.
  credentials: true,
});
// Every route below needs a signed-in session (except /api/health and /api/auth/login).
await installAuth(app);
await app.register(streamRoutes);
await app.register(apiRoutes);
await app.register(smtpRoutes);
await app.register(whatsappRoutes);
await app.register(sourceRoutes);
await app.register(brandRoutes);
await app.register(marketingRoutes);
await app.register(socialRoutes);

await ensureAdminUser();

const readiness = liveReadiness();
if (readiness.ready) logger.info('live mode available');
else logger.warn({ missing: readiness.missing }, 'live mode unavailable: runs will use demo mode');
for (const warning of readiness.warnings) logger.warn(warning);

await app.listen({ host: config.HOST, port: config.PORT });
// Only after the port is ours: a second copy that cannot bind (the API is already running) must
// exit without marking the running instance's active run as FAILED.
await runManager.recover();
await recoverStrategy();
// Approved content-calendar posts go out at their scheduled time.
const stopPosts = startPostScheduler();
// Brands on autopilot start their lead hunt at their scheduled hour (drafts still wait for review).
const stopAutopilot = startAutopilot();
// New comments and messages are fetched and their replies drafted (sent only when the operator approves).
const stopInbox = startInboxSync();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  runManager.shutdown();
  stopPosts();
  stopAutopilot();
  stopInbox();
  await app.close().catch(() => undefined);
  await closeBrowser();
  await prisma.$disconnect();
  process.exit(signal === 'uncaughtException' ? 1 : 0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGBREAK', () => void shutdown('SIGBREAK')); // Windows: console window closed / Ctrl+Break

// A stray rejected promise (a closed browser page, a dropped socket) must not kill the API and the
// run with it: log it and keep going.
process.on('unhandledRejection', (reason) => {
  logger.error({ err: errorMessage(reason) }, 'unhandled promise rejection (kept running)');
});
// A thrown error outside any handler leaves the process in an unknown state: log it and exit.
// The run keeps its status and is continued when the API starts again.
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'uncaught exception: restarting the API');
  void shutdown('uncaughtException');
});
