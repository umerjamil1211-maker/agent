import { Command } from '@langchain/langgraph';
import { buildLeadAgent, threadFor } from './graph.js';
import { getCheckpointer, setupCheckpointer } from './checkpointer.js';
import { createCrmClient, type CrmClient } from '../crm/client.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { pool } from '../db/pool.js';
import type { LeadEvent } from '../schemas/lead-event.js';
import type { ApprovalDecision, RunStatus } from './state.js';

/**
 * Runtime glue between the queue and the graph.
 *
 * The graph holds the control flow; this module holds the row the operators
 * look at. Both are written from the same values so they cannot disagree for
 * long, and a run that is parked for approval is visible in `runs` even though
 * no process is holding it open.
 */

let injectedClient: CrmClient | undefined;

/** Tests and the local harness substitute a fake CRM here. */
export function setCrmClient(client: CrmClient | undefined): void {
  injectedClient = client;
}

function resolveCrmClient(): CrmClient {
  if (injectedClient !== undefined) return injectedClient;
  if (!env.CRM_BASE_URL) {
    throw new Error(
      'CRM_BASE_URL is not set. The agent cannot qualify or email leads without the CRM; ' +
        'refusing to run rather than pretending to.',
    );
  }
  return createCrmClient();
}

async function upsertRun(
  eventId: string,
  leadId: string,
  patch: Partial<{
    status: RunStatus;
    verdict: string | null;
    approvedBy: string | null;
    approvedAt: Date | null;
    mailSentConfigId: number | null;
    mailSentRecordId: number | null;
    notes: string[];
    finished: boolean;
  }>,
): Promise<void> {
  await pool.query(
    `
    INSERT INTO runs (
      event_id, lead_key, status, current_step, verdict, approved_by, approved_at,
      mail_sent_config_id, mail_sent_record_id, notes, finished_at, updated_at
    )
    VALUES (
      $1, $2, COALESCE($3, 'running'), $4, $5, $6, $7, $8, $9,
      COALESCE($10::text[], '{}'::text[]),
      CASE WHEN $11::boolean THEN now() ELSE NULL END, now()
    )
    ON CONFLICT (event_id) DO UPDATE SET
      status               = COALESCE(EXCLUDED.status, runs.status),
      current_step         = COALESCE(EXCLUDED.current_step, runs.current_step),
      verdict              = COALESCE(EXCLUDED.verdict, runs.verdict),
      approved_by          = COALESCE(EXCLUDED.approved_by, runs.approved_by),
      approved_at          = COALESCE(EXCLUDED.approved_at, runs.approved_at),
      mail_sent_config_id  = COALESCE(EXCLUDED.mail_sent_config_id, runs.mail_sent_config_id),
      mail_sent_record_id  = COALESCE(EXCLUDED.mail_sent_record_id, runs.mail_sent_record_id),
      -- The state's note list is authoritative and already complete, so it
      -- replaces rather than appends; concatenating duplicated every entry.
      notes = CASE WHEN $10::text[] IS NULL THEN runs.notes ELSE EXCLUDED.notes END,
      finished_at          = CASE WHEN $11::boolean THEN now() ELSE runs.finished_at END,
      updated_at           = now()
    `,
    [
      eventId,
      leadId,
      patch.status ?? null,
      patch.status ?? 'running',
      patch.verdict ?? null,
      patch.approvedBy ?? null,
      patch.approvedAt ?? null,
      patch.mailSentConfigId ?? null,
      patch.mailSentRecordId ?? null,
      patch.notes ?? null,
      patch.finished ?? false,
    ],
  );
}

const TERMINAL: readonly RunStatus[] = ['sent', 'rejected', 'escalated', 'failed'];

let checkpointerReady: Promise<void> | undefined;

/**
 * setup() is idempotent but costs a round trip, so run it once per process.
 * Doing it here rather than only in prepareAgentRuntime means a harness or a
 * script cannot start a graph against missing checkpoint tables.
 */
function ensureCheckpointerReady(): Promise<void> {
  checkpointerReady ??= setupCheckpointer();
  return checkpointerReady;
}

function isTerminal(status: RunStatus): boolean {
  return TERMINAL.includes(status);
}

async function persistOutcome(eventId: string, leadId: string, state: Record<string, unknown>): Promise<void> {
  const claim = state.sendClaim as
    | { idempotencyKey: string; result: { mail_sent_config_id: number; mail_sent_record_id: number } | null }
    | null;
  const approval = state.approval as ApprovalDecision | null;

  await upsertRun(eventId, leadId, {
    status: (state.status as RunStatus) ?? 'running',
    verdict: (state.verdict as string | null) ?? null,
    approvedBy: approval?.by ?? null,
    approvedAt: approval ? new Date(approval.at) : null,
    mailSentConfigId: claim?.result?.mail_sent_config_id ?? null,
    mailSentRecordId: claim?.result?.mail_sent_record_id ?? null,
    notes: (state.notes as string[]) ?? [],
    finished: isTerminal((state.status as RunStatus) ?? 'running'),
  });
}

export async function startLeadRun(
  event: LeadEvent,
  options: { crm?: CrmClient } = {},
): Promise<{ status: RunStatus }> {
  const crm = options.crm ?? resolveCrmClient();
  await ensureCheckpointerReady();
  const agent = buildLeadAgent({ crm, checkpointer: getCheckpointer() });
  const config = threadFor(event.eventId);
  const leadId = event.lead.id;

  await upsertRun(event.eventId, leadId, { status: 'running' });

  const result = await agent.invoke(
    { eventId: event.eventId, leadId, lead: event.lead, notes: [] },
    config,
  );

  await persistOutcome(event.eventId, leadId, result);

  const status = (result.status as RunStatus) ?? 'running';
  logger.info({ eventId: event.eventId, leadId, status }, 'agent run stopped');
  return { status };
}

/** Resuming is what the approval endpoint does. The node restarts from its top. */
export async function resumeLeadRun(
  eventId: string,
  decision: ApprovalDecision,
  options: { crm?: CrmClient } = {},
): Promise<{ status: RunStatus }> {
  const crm = options.crm ?? resolveCrmClient();
  await ensureCheckpointerReady();
  const agent = buildLeadAgent({ crm, checkpointer: getCheckpointer() });
  const config = threadFor(eventId);

  const rows = await pool.query('SELECT lead_key, status FROM runs WHERE event_id = $1', [eventId]);
  const row = rows.rows[0] as { lead_key: string; status: string } | undefined;
  if (row === undefined) {
    throw new Error(`cannot resume ${eventId}: no run row`);
  }

  /*
   * Only a run actually sitting at the gate may be resumed. Feeding a Command to
   * a finished thread replays qualify and compose_draft from START, which
   * duplicates audit notes and, once Claude is drafting, re-spends tokens and can
   * produce a message different from the one a human approved.
   */
  if (row.status !== 'awaiting_approval') {
    logger.warn({ eventId, status: row.status }, 'resume refused, run is not awaiting approval');
    return { status: row.status as RunStatus };
  }

  const result = await agent.invoke(new Command({ resume: decision }), config);
  await persistOutcome(eventId, row.lead_key, result);

  const status = (result.status as RunStatus) ?? 'running';
  logger.info({ eventId, leadId: row.lead_key, status, decision: decision.decision }, 'agent run resumed');
  return { status };
}

export async function prepareAgentRuntime(): Promise<void> {
  await ensureCheckpointerReady();
}
