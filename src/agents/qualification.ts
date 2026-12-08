import type { CrmLead } from '../schemas/lead-event.js';

/**
 * Deterministic lead qualification.
 *
 * Deliberately rule-based: every input is a column the CRM already stores, so a
 * verdict is reproducible and auditable. Claude is used later for drafting and
 * for reasoning over free text, never as the gate that decides eligibility —
 * a model that cannot explain a decision cannot survive a compliance question.
 */

export type Verdict = 'qualified' | 'needs_review' | 'disqualified';

export interface QualificationOutcome {
  verdict: Verdict;
  score: number;
  reasons: string[];
  missingSignals: string[];
  /**
   * Status to write, chosen from the vocabulary already in lead_statuses so the
   * existing dashboards and access_controls filters keep working.
   */
  proposedStatus: string;
}

/** Signals that a lead is a real research prospect rather than a form-filler. */
const RESEARCH_SIGNALS: readonly (readonly [keyof CrmLead, string])[] = [
  ['area_of_research', 'area of research'],
  ['type_of_research', 'type of research'],
  ['title_of_research', 'research title'],
  ['target_journal', 'target journal'],
  ['target_quartile', 'target quartile'],
  ['budget', 'budget'],
];

const QUALIFY_THRESHOLD = 3;

export function qualifyLead(lead: CrmLead): QualificationOutcome {
  const reasons: string[] = [];
  const missingSignals: string[] = [];

  if (lead.invalid_lead === true) {
    return {
      verdict: 'disqualified',
      score: 0,
      reasons: ['CRM marks this lead invalid (leads.invalid_lead)'],
      missingSignals: [],
      proposedStatus: 'Invalid Lead',
    };
  }

  if (lead.lead_status === 'Paid Lead') {
    return {
      verdict: 'disqualified',
      score: 0,
      reasons: ['already converted'],
      missingSignals: [],
      proposedStatus: 'Paid Lead',
    };
  }

  // Terminal statuses that must not be re-worked automatically.
  if (lead.lead_status === 'No not in service' || lead.lead_status === 'Invalid Number') {
    return {
      verdict: 'disqualified',
      score: 0,
      reasons: [`current status is "${lead.lead_status}"`],
      missingSignals: [],
      proposedStatus: lead.lead_status,
    };
  }

  let score = 0;
  for (const [field, label] of RESEARCH_SIGNALS) {
    const value = lead[field];
    if (typeof value === 'string' && value.length > 0) {
      score += 1;
    } else {
      missingSignals.push(label);
    }
  }

  const hasEmail = typeof lead.email === 'string' && lead.email.length > 0;
  const hasPhone = typeof lead.phone === 'string' && lead.phone.length > 0;
  if (!hasEmail && !hasPhone) {
    return {
      verdict: 'needs_review',
      score,
      reasons: ['no reachable contact detail'],
      missingSignals: [...missingSignals, 'email or phone'],
      proposedStatus: 'General Comments',
    };
  }

  if (!hasEmail) {
    return { verdict: 'needs_review', score, reasons: ['email missing; a phone number is not WhatsApp consent'],
      missingSignals: [...missingSignals, 'verified professional email'], proposedStatus: 'General Comments' };
  }

  if (score >= QUALIFY_THRESHOLD) {
    reasons.push(`${score}/${RESEARCH_SIGNALS.length} research signals present`);
    if (hasEmail) reasons.push('email reachable');
    return { verdict: 'qualified', score, reasons, missingSignals, proposedStatus: 'Follow up' };
  }

  return {
    verdict: 'needs_review',
    score,
    reasons: [`only ${score}/${RESEARCH_SIGNALS.length} research signals present`],
    missingSignals,
    proposedStatus: 'General Comments',
  };
}
