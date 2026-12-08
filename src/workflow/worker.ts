import { pool } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { setupCheckpointer } from '../agents/checkpointer.js';
import { createWorkflowClient } from '../crm/workflow.js';
import { WorkflowStore } from './store.js';
import { createWorkflowRuntime } from './runtime.js';
import { productionDependencies } from './dependencies.js';
import { createWorkflowWorker } from './worker-system.js';
import { mailboxConfig, pollMailbox } from '../mail/replies.js';
import { createImapSource } from '../mail/imap.js';
import { createWorkerMonitor } from './monitor.js';

await pool.query('SELECT 1 FROM workflow_tasks LIMIT 1');
await setupCheckpointer();
const store = new WorkflowStore(pool);
const mailbox = mailboxConfig(env);
const crm = env.CRM_BASE_URL ? createWorkflowClient() : undefined;
if (mailbox && !crm) throw new Error('CRM_BASE_URL is required for mailbox handoff');
if (mailbox) await pool.query('SELECT 1 FROM mailbox_cursors LIMIT 1');
let nextMailboxPoll = 0;
const system = await createWorkflowWorker({ store,
  runtime: createWorkflowRuntime(store, productionDependencies(store)),
  crm,
});
const monitor = createWorkerMonitor(pool);
let stopping = false;
let timer: NodeJS.Timeout | undefined;
let active: Promise<void> | undefined;
function tick() {
  active = (async () => {
    if (mailbox && crm && Date.now() >= nextMailboxPoll) {
      nextMailboxPoll = Date.now() + 60000;
      await pollMailbox(pool, mailbox, createImapSource(mailbox), crm.recordReply)
        .catch(() => logger.error({ mailbox: mailbox.key }, 'mailbox handoff paused; inspect mailbox status; original messages retained'));
    }
    await system.tick();
    monitor.tick(true);
  })().catch(() => {
    monitor.tick(false);
    logger.error('workflow scheduler dependency unavailable; durable work retained');
  })
    .finally(() => { if (!stopping) timer = setTimeout(tick, 10000); });
}
tick();
logger.info('Main Agent worker started: durable discovery, four specialists, CRM review polling');
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  await active;
  await system.close();
  await monitor.close();
  await pool.end();
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
