import { logger } from '../lib/logger.js';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { buildMainAgent, reviewDecisionSchema, type MainAgentDeps } from '../agents/main.js';
import { advanceMainAgent } from '../agents/advance.js';
import { discoverySchema, policySchema, followupSchema, type CompanyPolicy, type DiscoveryRequest, type ResearchSeed } from '../agents/contracts.js';
import { workflowKey, type WorkflowStore, type WorkflowTask } from './store.js';

const seedSchema = z.object({ authorId: z.string().optional(), leadId: z.string().optional(), name: z.string().optional(), country: z.string().optional(), followup: followupSchema.optional() });
export interface WorkflowRuntimeDeps {
  discover(request: DiscoveryRequest): Promise<ResearchSeed[]>;
  dependencies(eventId: string, policy?: CompanyPolicy): Promise<MainAgentDeps>;
}

export function createWorkflowRuntime(store: WorkflowStore, deps: WorkflowRuntimeDeps) {
  return {
    async handle(task: WorkflowTask, connection: PoolClient): Promise<void> {
      let stage = task.kind === 'discovery' ? 'discovery' : 'starting';
      let writes = Promise.resolve();
      const report = (next = stage, active = true): Promise<void> => {
        stage = next;
        writes = writes.then(async () => {
        try {
          await store.db.query(`INSERT INTO workflow_activity(event_id,stage,active,updated_at,stage_started_at) VALUES($1,$2,$3,now(),now())
            ON CONFLICT(event_id) DO UPDATE SET
              stage_started_at=CASE WHEN workflow_activity.stage IS DISTINCT FROM EXCLUDED.stage
                OR (NOT workflow_activity.active AND EXCLUDED.active) THEN now() ELSE workflow_activity.stage_started_at END,
              stage=EXCLUDED.stage,active=EXCLUDED.active,updated_at=now()`,
          [task.event_id, next, active]);
        } catch { logger.warn('Agent activity unavailable; workflow continues'); }
        });
        return writes;
      };
      await report();
      let heartbeatPending = false;
      const heartbeat = setInterval(() => {
        if (heartbeatPending) return;
        heartbeatPending = true;
        void report().finally(() => { heartbeatPending = false; });
      }, 15000);
      heartbeat.unref();
      try {
        if (task.kind === 'discovery') {
          const request = discoverySchema.parse(task.payload);
          let seeds = task.payload.seeds ? z.array(seedSchema).max(20).parse(task.payload.seeds) : undefined;
          if (!seeds) {
            seeds = (await deps.discover(request)).slice(0, request.limit);
            // Preserve discovery results before creating children so a restart is stable.
            await connection.query('UPDATE workflow_tasks SET payload=$2::jsonb WHERE id=$1', [task.id, JSON.stringify({ ...request, seeds })]);
          }
          for (const seed of seeds) {
            const id = `research-${workflowKey(`${request.requestId}:${seed.authorId}`)}`;
            await store.enqueueSeed(id, seed);
          }
          return;
        }
        const run = (await connection.query('SELECT * FROM workflow_runs WHERE event_id=$1', [task.event_id])).rows[0];
        if (!run) throw new Error('Workflow run is missing');
        const seed = seedSchema.parse(run.seed);
        const agentDeps = await deps.dependencies(task.event_id, run.policy ? policySchema.parse(run.policy) : undefined);
        await connection.query("UPDATE workflow_runs SET status='running',policy=COALESCE(policy,$2::jsonb),last_error=NULL,updated_at=now() WHERE event_id=$1", [task.event_id, JSON.stringify(agentDeps.policy)]);
        const state = await advanceMainAgent(buildMainAgent({ ...agentDeps, onStage: report }), { eventId: task.event_id, seed },
          task.kind === 'review' ? reviewDecisionSchema.parse(task.payload) : undefined);
        await connection.query(`UPDATE workflow_runs SET status=$2,lead_id=COALESCE($3,lead_id),notes=$4::text[],usage=$5::jsonb,
          last_error=NULL,updated_at=now() WHERE event_id=$1`,
        [task.event_id, state.status, state.leadId ?? null, state.notes ?? [], JSON.stringify(state.usage ?? [])]);
      } finally {
        clearInterval(heartbeat);
        await report(stage, false);
      }
    },
  };
}
