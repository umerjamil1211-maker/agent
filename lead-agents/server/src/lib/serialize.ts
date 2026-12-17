import type { Draft, Lead, Run } from '@prisma/client';
import { leadCountry } from './country-gate.js';
import { whatsappEligibility } from './whatsapp.js';

/** Phones saved on a lead: [{value}] */
function savedPhones(value: unknown): string[] {
  return Array.isArray(value) ? value.map((p) => (p && typeof p === 'object' && 'value' in p ? String((p as { value: unknown }).value) : '')).filter(Boolean) : [];
}

export function serializeLead(lead: Lead) {
  // Leads saved before the country was worked out: read it from their phone, site or LinkedIn now.
  const guessed = lead.country ? undefined : leadCountry({ phones: [lead.phone, ...savedPhones(lead.phones)], website: lead.website, linkedinLocation: lead.linkedinLocation });
  return {
    ...lead,
    country: lead.country ?? guessed ?? null,
    publishedAt: lead.publishedAt?.toISOString() ?? null,
    contactedAt: lead.contactedAt?.toISOString() ?? null,
    repliedAt: lead.repliedAt?.toISOString() ?? null,
    whatsappSentAt: lead.whatsappSentAt?.toISOString() ?? null,
    whatsapp: whatsappEligibility(lead),
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
  };
}

/** The lead fields a draft card needs, including what decides WhatsApp eligibility. */
export const DRAFT_LEAD_SELECT = {
  id: true,
  brandId: true,
  leadType: true,
  name: true,
  institution: true,
  email: true,
  paperTitle: true,
  isDemo: true,
  phone: true,
  phones: true,
  phoneOptIn: true,
  repliedAt: true,
  whatsappSentAt: true,
} as const;

type DraftLead = Pick<Lead, 'id' | 'brandId' | 'leadType' | 'name' | 'institution' | 'email' | 'paperTitle' | 'isDemo' | 'phone' | 'phones' | 'phoneOptIn' | 'repliedAt' | 'whatsappSentAt'>;

export function serializeDraft(draft: Draft & { lead?: DraftLead | null }) {
  const { lead, ...rest } = draft;
  return {
    ...rest,
    brandId: lead?.brandId ?? null,
    lead: lead
      ? {
          id: lead.id,
          leadType: lead.leadType,
          name: lead.name,
          institution: lead.institution,
          email: lead.email,
          paperTitle: lead.paperTitle,
          isDemo: lead.isDemo,
          phone: lead.phone,
          whatsappSentAt: lead.whatsappSentAt?.toISOString() ?? null,
          whatsapp: whatsappEligibility(lead),
        }
      : lead,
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
