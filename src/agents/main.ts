import { Annotation, END, START, StateGraph, interrupt, type BaseCheckpointSaver } from '@langchain/langgraph';
import { z } from 'zod';
import { candidateSchema, draftRecordSchema, qualifyCandidate, validateAnalysis, validateOutreach,
  type Candidate, type Analysis, type Qualification, type Outreach, type DraftRecord, type CompanyPolicy, type ResearchSeed, type Usage } from './contracts.js';

export class SendDeferred extends Error {
  constructor(public readonly reason: string, public readonly retryAt: string) { super(reason); this.name = 'SendDeferred'; }
}

export interface WorkflowCrm {
  saveProfile(input: { key: string; existingLeadId?: string; candidate: Candidate; analysis: Analysis; qualification: Qualification }): Promise<{ leadId: string | null; eligible: boolean; reason: string | null }>;
  saveDraft(input: { key: string; leadId: string; draft: Outreach; evidence: Candidate; analysis: Analysis; purpose?: 'followup'; dueAt?: string }): Promise<DraftRecord>;
  followupContext?(key: string): Promise<{ draft: DraftRecord; evidence: Candidate; analysis: Analysis }>;
  getDraft(key: string): Promise<DraftRecord>;
  sendDraft(input: { key: string; version: number; contentHash: string }): Promise<{ state: 'sent' | 'test_sent' | 'unknown' | 'blocked'; messageId: string | null; reason?: string; retryAt?: string }>;
}
export interface MainAgentDeps {
  onStage?(stage: string): Promise<void>;
  checkpointer: BaseCheckpointSaver; policy: CompanyPolicy; crm: WorkflowCrm;
  researcher(seed: ResearchSeed): Promise<Candidate>;
  analyst(candidate: Candidate, policy: CompanyPolicy): Promise<{ analysis: Analysis; usage: Usage }>;
  outreach(candidate: Candidate, analysis: Analysis, policy: CompanyPolicy, previous?: Outreach): Promise<{ draft: Outreach; usage: Usage }>;
}
const decisionVersion = z.object({ version: z.number().int().positive(), contentHash: z.string().min(1) });
export const reviewDecisionSchema = z.discriminatedUnion('decision', [
  decisionVersion.extend({ decision: z.enum(['approved', 'rejected']), by: z.string().min(1) }),
  decisionVersion.extend({ decision: z.literal('cancelled'), by: z.null() }),
]);
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>;
export type PipelineStatus = 'running' | 'awaiting_approval' | 'needs_review' | 'sent' | 'test_sent' | 'rejected' | 'delivery_unknown' | 'blocked';

const MainState = Annotation.Root({
  eventId: Annotation<string>(), seed: Annotation<ResearchSeed>(),
  candidate: Annotation<Candidate | null>({ reducer: (_, v) => v, default: () => null }),
  analysis: Annotation<Analysis | null>({ reducer: (_, v) => v, default: () => null }),
  qualification: Annotation<Qualification | null>({ reducer: (_, v) => v, default: () => null }),
  leadId: Annotation<string | null>({ reducer: (_, v) => v, default: () => null }),
  composed: Annotation<Outreach | null>({ reducer: (_, v) => v, default: () => null }),
  previous: Annotation<Outreach | null>({ reducer: (_, v) => v, default: () => null }),
  draft: Annotation<DraftRecord | null>({ reducer: (_, v) => v, default: () => null }),
  decision: Annotation<ReviewDecision | null>({ reducer: (_, v) => v, default: () => null }),
  status: Annotation<PipelineStatus>({ reducer: (_, v) => v, default: () => 'running' }),
  notes: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  usage: Annotation<Usage[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
});

/** Main Agent assigns specialist work; only deterministic code grants a send. */
export function buildMainAgent(deps: MainAgentDeps) {
  return new StateGraph(MainState)
    .addNode('followup_context', async (state) => {
      await deps.onStage?.('followup_context');
      if (!deps.crm.followupContext) throw new Error('Follow-up CRM contract unavailable');
      const context = await deps.crm.followupContext(state.seed.followup!.parentKey);
      const parent = draftRecordSchema.parse(context.draft);
      if (parent.leadId !== state.seed.leadId || !['sent', 'test_sent'].includes(parent.status)) {
        return { status: 'blocked' as const, notes: ['followup: parent delivery or lead mismatch'] };
      }
      const candidate = candidateSchema.parse(context.evidence);
      const analysis = validateAnalysis(context.analysis, candidate, deps.policy);
      const qualification = qualifyCandidate(candidate, analysis, deps.policy);
      return { candidate, analysis, qualification, previous: parent, leadId: parent.leadId,
        status: qualification.canDraft ? 'running' as const : 'needs_review' as const,
        notes: ['followup: confirmed parent evidence loaded; independent approval required'] };
    })
    .addNode('lead_researcher', async (state) => {
      await deps.onStage?.('lead_researcher');
      return { candidate: candidateSchema.parse(await deps.researcher(state.seed)), notes: ['lead_researcher: evidence collected'] };
    })
    .addNode('research_analyst', async (state) => {
      await deps.onStage?.('research_analyst');
      const candidate = state.candidate!;
      if (candidate.identityUncertain || !candidate.publications.length || !deps.policy.approved) {
        return { analysis: { summary: 'Human research review required', publicationId: null, service: null,
          reason: !deps.policy.approved ? 'Company policy not approved' : 'Identity or publication evidence is incomplete',
          weakEvidence: true, identityMismatch: candidate.identityUncertain, interestConfirmed: false as const },
          notes: ['research_analyst: evidence or policy requires review; no AI call'] };
      }
      const result = await deps.analyst(candidate, deps.policy);
      return { analysis: validateAnalysis(result.analysis, candidate, deps.policy), usage: [result.usage], notes: ['research_analyst: grounded analysis validated'] };
    })
    .addNode('crm_qualification', async (state) => {
      await deps.onStage?.('crm_qualification');
      const qualification = qualifyCandidate(state.candidate!, state.analysis!, deps.policy);
      const saved = await deps.crm.saveProfile({ key: state.eventId, existingLeadId: state.seed.leadId,
        candidate: state.candidate!, analysis: state.analysis!, qualification });
      return { qualification, leadId: saved.leadId,
        status: qualification.canDraft && saved.eligible && saved.leadId ? 'running' as const : 'needs_review' as const,
        notes: [`crm_qualification: score=${qualification.score}; ${saved.reason ?? qualification.reasons.join(',')}`] };
    })
    .addNode('outreach', async (state) => {
      await deps.onStage?.('outreach');
      const result = await deps.outreach(state.candidate!, state.analysis!, deps.policy, state.previous ?? undefined);
      const draft = validateOutreach(result.draft, state.candidate!, state.analysis!);
      return { composed: draft, usage: [result.usage], notes: ['outreach: grounded draft composed'] };
    })
    .addNode('persist_draft', async (state) => {
      await deps.onStage?.('persist_draft');
      const saved = draftRecordSchema.parse(await deps.crm.saveDraft({ key: state.eventId, leadId: state.leadId!, draft: state.composed!, evidence: state.candidate!, analysis: state.analysis!,
        ...(state.seed.followup ? { purpose: 'followup' as const, dueAt: state.seed.followup.dueAt } : {}) }));
      return { draft: saved, status: 'awaiting_approval' as const, notes: [`outreach: draft version ${saved.version} saved for human review`] };
    })
    .addNode('human_review', async (state) => {
      await deps.onStage?.('human_review');
      const decision = reviewDecisionSchema.parse(interrupt({ type: 'crm_draft_review', eventId: state.eventId,
        leadId: state.leadId, draft: state.draft, evidence: state.candidate, analysis: state.analysis }));
      if (decision.decision === 'cancelled') {
        const current = draftRecordSchema.parse(await deps.crm.getDraft(state.draft!.key));
        const confirmed = current.leadId === state.leadId && current.status === 'cancelled';
        return { draft: current, decision: null, status: confirmed ? 'blocked' as const : 'awaiting_approval' as const,
          notes: [confirmed ? 'human_review: CRM contact cancellation confirmed' : 'human_review: unconfirmed cancellation; fresh review required'] };
      }
      return { decision, status: decision.decision === 'rejected' ? 'rejected' as const : 'running' as const,
        notes: [`human_review: ${decision.decision}`] };
    })
    .addNode('approved_send', async (state) => {
      await deps.onStage?.('approved_send');
      const decision = state.decision!;
      const current = draftRecordSchema.parse(await deps.crm.getDraft(state.draft!.key));
      if (current.leadId === state.leadId && (current.status === 'sent' || current.status === 'test_sent' || current.status === 'unknown')) {
        return { draft: current, status: current.status === 'unknown' ? 'delivery_unknown' as const : current.status,
          notes: [`approved_send: recovered CRM claim state ${current.status}; no send attempted`] };
      }
      if (current.status !== 'approved' || current.version !== decision.version || current.contentHash !== decision.contentHash ||
          current.approvedBy !== decision.by || current.leadId !== state.leadId) {
        const reviewable = current.leadId === state.leadId && ['pending', 'approved'].includes(current.status);
        return { draft: current, decision: null, status: reviewable ? 'awaiting_approval' as const : 'blocked' as const,
          notes: ['approved_send: stale or unrecorded approval; no send attempted'] };
      }
      // No body or recipient comes from the decision. Laravel loads the immutable
      // approved version and checks restrictions again under its database lock.
      const result = await deps.crm.sendDraft({ key: current.key, version: current.version, contentHash: current.contentHash });
      if (result.state === 'blocked' && ['not_due', 'quiet_hours', 'daily_cap'].includes(result.reason ?? '') &&
          z.string().datetime({ offset: true }).safeParse(result.retryAt).success) {
        // Keep this node unfinished. The durable task waits without rerunning paid specialists.
        throw new SendDeferred(result.reason!, result.retryAt!);
      }
      if (result.state === 'blocked' && result.reason === 'approval_changed') {
        return { decision: null, status: 'awaiting_approval' as const, notes: ['approved_send: approval changed at claim; fresh review required'] };
      }
      const status: PipelineStatus = result.state === 'unknown' ? 'delivery_unknown' : result.state === 'blocked' ? 'blocked' : result.state;
      return { draft: current, status, notes: [`approved_send: ${result.state}${result.reason ? ` (${result.reason})` : ''}`] };
    })
    .addConditionalEdges(START, (state) => state.seed.followup ? 'followup_context' : 'lead_researcher')
    .addConditionalEdges('followup_context', (state) => state.status === 'running' ? 'outreach' : END)
    .addEdge('lead_researcher', 'research_analyst')
    .addEdge('research_analyst', 'crm_qualification')
    .addConditionalEdges('crm_qualification', (state) => state.status === 'running' ? 'outreach' : END)
    .addEdge('outreach', 'persist_draft')
    .addEdge('persist_draft', 'human_review')
    .addConditionalEdges('human_review', (state) => state.status === 'awaiting_approval' ? 'human_review' : state.status === 'running' ? 'approved_send' : END)
    .addConditionalEdges('approved_send', (state) => state.status === 'awaiting_approval' ? 'human_review' : END)
    .compile({ checkpointer: deps.checkpointer });
}
