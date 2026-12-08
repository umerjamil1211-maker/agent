import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { logger } from '../lib/logger.js';
import { ProviderError } from '../providers/http.js';
import type { LeadEvent, FollowupEvent } from '../schemas/lead-event.js';
import type { DiscoveryRequest, ResearchSeed } from '../agents/contracts.js';
import { SendDeferred, type ReviewDecision } from '../agents/main.js';

export class WorkflowBlocked extends Error {
  constructor(public readonly code: string) { super(code); this.name = 'WorkflowBlocked'; }
}
export interface WorkflowTask {
  id: string; kind: 'lead' | 'discovery' | 'review'; event_id: string;
  payload: Record<string, unknown>; attempts: number; status: string;
}
export const workflowKey = (value: string) => createHash('sha256').update(value).digest('hex');

/** PostgreSQL owns work; Redis is a disposable, at-least-once wake-up channel. */
export class WorkflowStore {
  constructor(public readonly db: Pool) {}

  async acceptLead(event: LeadEvent) {
    const eventId = `lead-${workflowKey(event.eventId)}`;
    const taskId = eventId;
    const seed: ResearchSeed = { leadId: event.lead.id, name: event.lead.name, country: event.lead.country };
    const result = await this.db.query(`
      WITH accepted AS (
        INSERT INTO processed_events(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id
      ), run AS (
        INSERT INTO workflow_runs(event_id,seed,lead_id)
        SELECT $2,$3::jsonb,$4 FROM accepted ON CONFLICT DO NOTHING
      )
      INSERT INTO workflow_tasks(id,kind,event_id,payload)
      SELECT $2,'lead',$2,$3::jsonb FROM accepted ON CONFLICT DO NOTHING RETURNING id`,
    [event.eventId, eventId, JSON.stringify(seed), event.lead.id]);
    return { accepted: result.rowCount === 1, eventId, taskId };
  }

  async acceptFollowup(event: FollowupEvent) {
    const seed: ResearchSeed = { leadId: event.leadId, followup: { parentKey: event.parentKey, dueAt: event.dueAt } };
    const result = await this.db.query(`WITH accepted AS (
      INSERT INTO processed_events(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id
    ), run AS (
      INSERT INTO workflow_runs(event_id,seed,lead_id) SELECT event_id,$2::jsonb,$3 FROM accepted ON CONFLICT DO NOTHING
    ) INSERT INTO workflow_tasks(id,kind,event_id,payload)
      SELECT event_id,'lead',event_id,$2::jsonb FROM accepted ON CONFLICT DO NOTHING RETURNING id`,
    [event.eventId, JSON.stringify(seed), event.leadId]);
    return { accepted: result.rowCount === 1, eventId: event.eventId };
  }

  async enqueueSeed(eventId: string, seed: ResearchSeed) {
    await this.db.query(`WITH run AS (
      INSERT INTO workflow_runs(event_id,seed,lead_id) VALUES($1,$2::jsonb,$3) ON CONFLICT DO NOTHING
    ) INSERT INTO workflow_tasks(id,kind,event_id,payload) VALUES($1,'lead',$1,$2::jsonb) ON CONFLICT DO NOTHING`,
    [eventId, JSON.stringify(seed), seed.leadId ?? null]);
  }

  async enqueueDiscovery(input: DiscoveryRequest) {
    const id = `discovery-${workflowKey(input.requestId)}`;
    const result = await this.db.query("INSERT INTO workflow_tasks(id,kind,event_id,payload) VALUES($1,'discovery',$1,$2::jsonb) ON CONFLICT DO NOTHING RETURNING id", [id, JSON.stringify(input)]);
    return { accepted: result.rowCount === 1, taskId: id };
  }

  async enqueueReview(eventId: string, decision: ReviewDecision) {
    const id = `review-${workflowKey(`${eventId}:${decision.version}:${decision.contentHash}:${decision.decision}:${decision.by}`)}`;
    await this.db.query(`INSERT INTO workflow_tasks(id,kind,event_id,payload)
      SELECT $1,'review',event_id,$3::jsonb FROM workflow_runs
      WHERE event_id=$2 AND status IN ('awaiting_approval','running','failed')
      ON CONFLICT DO NOTHING`, [id, eventId, JSON.stringify(decision)]);
  }

  async pending(): Promise<Array<{ id: string }>> {
    return (await this.db.query("SELECT id FROM workflow_tasks WHERE status='pending' AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT 200")).rows;
  }

  async execute(id: string, handler: (task: WorkflowTask, connection: PoolClient) => Promise<void>): Promise<void> {
    const client = await this.db.connect();
    let lock: string | undefined;
    let lost = false;
    const onError = () => { lost = true; };
    client.on('error', onError);
    try {
      const initial = (await client.query('SELECT event_id FROM workflow_tasks WHERE id=$1', [id])).rows[0];
      if (!initial) return;
      // All start and review tasks for one thread share this lock across processes.
      const key = `workflow:${initial.event_id}`;
      const acquired = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', [key]);
      if (!acquired.rows[0].locked) return;
      lock = key;
      const found = await client.query("SELECT * FROM workflow_tasks WHERE id=$1 AND status='pending' AND next_attempt_at<=now()", [id]);
      const task = found.rows[0] as WorkflowTask | undefined;
      if (!task) return;
      if (task.attempts >= 5) {
        await this.failure(client, task, 'retry_limit', 'failed');
        return;
      }
      await client.query('UPDATE workflow_tasks SET attempts=attempts+1, updated_at=now() WHERE id=$1', [id]);
      task.attempts++;
      try {
        await handler(task, client);
        if (lost) throw new Error('Workflow lock connection was lost');
        await client.query("UPDATE workflow_tasks SET status='done', last_error=NULL,updated_at=now() WHERE id=$1", [id]);
      } catch (error) {
        if (lost) throw error;
        if (error instanceof SendDeferred) {
          await client.query(`WITH deferred AS (
            UPDATE workflow_tasks SET status='pending',attempts=GREATEST(attempts-1,0),last_error=$2,
              next_attempt_at=GREATEST($3::timestamptz,now()+interval '30 seconds'),updated_at=now()
            WHERE id=$1 RETURNING event_id
          ) UPDATE workflow_runs SET status='scheduled',last_error=$2,updated_at=now()
            WHERE event_id IN (SELECT event_id FROM deferred)`, [task.id, error.reason, error.retryAt]);
          return;
        }
        const reason = error instanceof WorkflowBlocked ? error.code : `dependency_or_validation_error${safeDetail(error)}`;
        const status = error instanceof WorkflowBlocked ? 'blocked' : task.attempts >= 5 ? 'failed' : 'pending';
        // The message stays out of the database, but the operator needs a way to learn
        // what actually broke: the worker log carries it, bounded to one line.
        logger.error({ taskId: task.id, eventId: task.event_id, reason, errorName: (error as Error)?.name,
          message: String((error as Error)?.message ?? error).slice(0, 300) }, 'workflow task failed; durable work retained');
        await this.failure(client, task, reason, status);
      }
    } finally {
      if (lock && !lost) await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [lock]);
      client.removeListener('error', onError);
      client.release(lost);
    }
  }

  private async failure(client: PoolClient, task: WorkflowTask, reason: string, status: string) {
    await client.query(`UPDATE workflow_tasks SET status=$2,last_error=$3,
      next_attempt_at=now()+($4::int * interval '1 second'),updated_at=now() WHERE id=$1`,
    [task.id, status, reason, Math.min(300, 2 ** task.attempts)]);
    await client.query(`UPDATE workflow_runs SET status=$2,last_error=$3,updated_at=now()
      WHERE event_id=$1 AND status NOT IN ('sent','test_sent','rejected','delivery_unknown')`,
    [task.event_id, status === 'pending' ? 'retrying' : status, reason]);
  }

  async reserve(bucket: string, amount: number, cap: number): Promise<void> {
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > cap) throw new WorkflowBlocked('budget_limit');
    const result = await this.db.query(`INSERT INTO workflow_budgets(bucket,reserved) VALUES($1,$2)
      ON CONFLICT(bucket) DO UPDATE SET reserved=workflow_budgets.reserved+EXCLUDED.reserved
      WHERE workflow_budgets.reserved+EXCLUDED.reserved <= $3 RETURNING reserved`, [bucket, amount, cap]);
    if (!result.rowCount) throw new WorkflowBlocked('budget_limit');
  }

  /**
   * A reservation is only an upper-bound estimate. Returning the unused part keeps a
   * retried or cheap call from being charged twice against the same daily budget.
   */
  async release(bucket: string, amount: number): Promise<void> {
    if (!Number.isSafeInteger(amount) || amount <= 0) return;
    await this.db.query('UPDATE workflow_budgets SET reserved=GREATEST(0, reserved-$2) WHERE bucket=$1', [bucket, amount]);
  }
}

/**
 * Only fields the error type declares, never its message: a provider error names the
 * host and status, while an arbitrary message can echo the candidate it rejected.
 */
function safeDetail(error: unknown): string {
  if (error instanceof ProviderError) return `(${error.provider}:${error.status})`;
  return '';
}
