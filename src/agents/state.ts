import { Annotation } from '@langchain/langgraph';
import type { CrmLead } from '../schemas/lead-event.js';
import type { QualificationOutcome, Verdict } from './qualification.js';
import type { SendClaimResult } from '../crm/client.js';

export type RunStatus =
  | 'running'
  | 'awaiting_approval'
  | 'sent'
  | 'rejected'
  | 'escalated'
  | 'delivery_unknown'
  | 'failed';

export interface OutreachDraft {
  subject: string;
  body: string;
  /** Chosen from sending_mail_configs; the secret itself never leaves the CRM. */
  senderConfigId?: number;
}

export interface ApprovalDecision {
  decision: 'approved' | 'rejected';
  /** CRM user id or name, so the timeline keeps a real human on the record. */
  by: string;
  note?: string;
  at: string;
}

export interface SendClaim {
  idempotencyKey: string;
  result: SendClaimResult | null;
}

/**
 * Graph state.
 *
 * Everything in here must be small and serialisable: the Postgres checkpointer
 * writes this object at every superstep, and a run may sit in `awaiting_approval`
 * for days. Never put an SMTP credential, a raw mailbox, or a live handle in it.
 */
export const LeadState = Annotation.Root({
  eventId: Annotation<string>(),
  leadId: Annotation<string>(),
  lead: Annotation<CrmLead>(),

  qualification: Annotation<QualificationOutcome | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  draft: Annotation<OutreachDraft | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  approval: Annotation<ApprovalDecision | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  sendClaim: Annotation<SendClaim | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),

  verdict: Annotation<Verdict | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  status: Annotation<RunStatus>({
    reducer: (_prev, next) => next,
    default: () => 'running',
  }),

  /** Append-only audit trail; every node adds a line instead of overwriting. */
  notes: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
});

export type LeadStateType = typeof LeadState.State;
