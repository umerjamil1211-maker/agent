import { END, START, StateGraph, interrupt } from '@langchain/langgraph';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import { qualifyLead } from './qualification.js';
import { LeadState, type ApprovalDecision, type LeadStateType, type OutreachDraft } from './state.js';
import type { CrmClient } from '../crm/client.js';
import { DeliveryUnknownError } from '../crm/client.js';

/**
 * The lead flow.
 *
 *   START -> qualify -+-> escalate ----------------> END     (disqualified / unreachable)
 *                     +-> compose_draft -> approval* -> send -> finalize -> END
 *                     |                    (interrupt)   ^
 *                     +---------------------------------+
 *
 *   * approval* pauses there, resumably for days, with no worker holding it open.
 *
 * Two invariants that make the pause safe:
 *
 * - `approval` performs no side effect before interrupt(). On resume LangGraph
 *   re-runs the node from the top, so anything done earlier would happen twice.
 * - `send` is the only node that can cause an email, and it is keyed on the run
 *   id, so re-entering it returns the CRM's original answer instead of resending.
 */

export interface AgentDeps {
  crm: CrmClient;
  checkpointer: BaseCheckpointSaver;
  /** Swap in a Claude-backed author in Phase 3; the graph shape does not change. */
  author?: (lead: LeadStateType['lead']) => Promise<OutreachDraft>;
}

const templateDraft = async (lead: LeadStateType['lead']): Promise<OutreachDraft> => {
  const focus = lead.area_of_research ?? lead.title_of_research ?? 'your current research';
  return {
    subject: `Support for ${focus}`,
    body:
      `Dear ${lead.name ?? 'Colleague'},\n\n` +
      `We noticed your work on ${focus}${lead.target_journal ? `, including your interest in ${lead.target_journal}` : ''}. ` +
      `Macwill supports researchers with editorial and publication assistance, and we would like to learn how we can help with your next project.\n\n` +
      `Would a short call this week suit you?\n\nKind regards,\nMacwill Research Support`,
  };
};

export function buildLeadAgent(deps: AgentDeps) {
  const { crm } = deps;
  const author = deps.author ?? templateDraft;

  const graph = new StateGraph(LeadState)
    .addNode('qualify', async (state) => {
      const outcome = qualifyLead(state.lead);
      return {
        qualification: outcome,
        verdict: outcome.verdict,
        notes: [
          `qualify: ${outcome.verdict} (score ${outcome.score}) — ${outcome.reasons.join('; ')}`,
        ],
      };
    })

    .addNode('escalate', async (state) => {
      const outcome = state.qualification;
      const reason =
        outcome === null
          ? 'qualification unavailable'
          : `${outcome.verdict}: ${outcome.reasons.join('; ')}${
              outcome.missingSignals.length > 0 ? `; missing ${outcome.missingSignals.join(', ')}` : ''
            }`;

      await crm.flagForHuman(state.leadId, {
        reason,
        idempotencyKey: `${state.eventId}:escalate`,
      });

      return { status: 'escalated' as const, notes: [`escalate: ${reason}`] };
    })

    .addNode('compose_draft', async (state) => {
      const draft = await author(state.lead);
      return {
        status: 'awaiting_approval' as const,
        notes: [`draft: "${draft.subject}" ready for approval`],
        draft,
      };
    })

    // Pure by contract: nothing above this line may touch the CRM.
    .addNode('request_approval', (state) => {
      const decision = interrupt({
        type: 'approval_required',
        eventId: state.eventId,
        leadId: state.leadId,
        draft: state.draft,
        qualification: state.qualification,
      }) as ApprovalDecision;

      return {
        approval: decision,
        // A rejection must land in a terminal status here. If it stayed
        // 'awaiting_approval' the run would still look parkable, and a later
        // click could release the send node for a lead a human already refused.
        status: decision.decision === 'approved' ? ('running' as const) : ('rejected' as const),
        notes: [`approval: ${decision.decision} by ${decision.by}`],
      };
    })

    .addNode('send', async (state) => {
      const decision = state.approval;
      const draft = state.draft;

      if (!decision || decision.decision !== 'approved' || draft === null) {
        return { status: 'rejected' as const, notes: ['send: skipped, no approval'] };
      }

      const idempotencyKey = `${state.eventId}:send`;

      try {
        const result = await crm.claimSend(state.leadId, {
          idempotencyKey,
          subject: draft.subject,
          body: draft.body,
          senderConfigId: draft.senderConfigId,
          approvedBy: decision.by,
        });

        if (result.state !== undefined && result.state !== 'sent') {
          return { status: 'delivery_unknown' as const, sendClaim: { idempotencyKey, result },
            notes: [`send: CRM claim is ${result.state}; not proof of delivery`] };
        }
        if (result.state === undefined && result.mail_sent_record_id === null) {
          return { status: 'delivery_unknown' as const, sendClaim: { idempotencyKey, result }, notes: ['send: no acceptance evidence'] };
        }
        return {
          status: 'sent' as const,
          sendClaim: { idempotencyKey, result },
          notes: [
            result.already_sent === true
              ? `send: claim replayed, CRM returned the original record ${result.mail_sent_record_id}`
              : `send: claimed record ${result.mail_sent_record_id} via config ${result.mail_sent_config_id}`,
          ],
        };
      } catch (error) {
        if (error instanceof DeliveryUnknownError) {
          // The request may have succeeded. Ask the CRM before touching SMTP again.
          const found = await crm.findSendByClaim(idempotencyKey).catch(() => null);
          if (found !== null && (found.state === 'sent' || (found.state === undefined && found.mail_sent_record_id !== null))) {
            return {
              status: 'sent' as const,
              sendClaim: { idempotencyKey, result: found },
              notes: [`send: outcome recovered by lookup, record ${found.mail_sent_record_id}`],
            };
          }
          return {
            status: 'delivery_unknown' as const,
            sendClaim: { idempotencyKey, result: null },
            notes: ['send: delivery unknown, left for reconciliation — not retried'],
          };
        }
        throw error;
      }
    })

    .addNode('finalize', async (state) => {
      // Laravel owns the business status written by the send. Finalization must
      // not replace it with the earlier qualification suggestion.
      return { notes: [`finalize: status ${state.status}`] };
    })

    .addEdge(START, 'qualify')
    .addConditionalEdges('qualify', (state) =>
      state.verdict === 'qualified' ? 'compose_draft' : 'escalate',
    )
    .addEdge('escalate', END)
    .addEdge('compose_draft', 'request_approval')
    .addConditionalEdges('request_approval', (state) =>
      state.approval?.decision === 'approved' ? 'send' : 'finalize',
    )
    .addEdge('send', 'finalize')
    .addEdge('finalize', END);

  return graph.compile({ checkpointer: deps.checkpointer });
}

export type LeadAgent = ReturnType<typeof buildLeadAgent>;

/** thread_id is the event id, so replaying an event resumes the same checkpoint. */
export function threadFor(eventId: string): { configurable: { thread_id: string } } {
  return { configurable: { thread_id: eventId } };
}
