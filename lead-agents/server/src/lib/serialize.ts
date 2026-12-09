import type { Draft, Lead, Run } from '@prisma/client';

export function serializeLead(lead: Lead) {
  return {
    ...lead,
    publishedAt: lead.publishedAt?.toISOString() ?? null,
    contactedAt: lead.contactedAt?.toISOString() ?? null,
    repliedAt: lead.repliedAt?.toISOString() ?? null,
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
  };
}

export function serializeDraft(draft: Draft & { lead?: Pick<Lead, 'id' | 'name' | 'institution' | 'email' | 'paperTitle' | 'isDemo'> | null }) {
  return {
    ...draft,
    createdAt: draft.createdAt.toISOString(),
    updatedAt: draft.updatedAt.toISOString(),
    sentAt: draft.sentAt?.toISOString() ?? null,
  };
}

export function serializeRun(run: Run) {
  return {
    ...run,
    startedAt: run.startedAt.toISOString(),
    endedAt: run.endedAt?.toISOString() ?? null,
  };
}
