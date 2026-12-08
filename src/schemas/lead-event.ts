import { z } from 'zod';

/**
 * Inbound event from the Laravel CRM, emitted after an eligible lead is committed.
 *
 * Field names mirror the real `publication_crm.leads` columns so the Laravel side
 * can send `$lead->only([...])` without a mapping layer. They are normalised to
 * camelCase for everything downstream.
 *
 * Nullable MySQL columns may arrive as null, "" or be absent — all three mean
 * "unknown" here, because the CRM stores empty varchar fields constantly.
 */

/** `varchar NULL` columns: null, "" and missing are equivalent. */
const optionalText = z
  .preprocess(
    (value) =>
      // A nullable column that no one filled in arrives as JSON null, and Laravel
      // hands that straight back from the database. Dropping the null here is what
      // makes the comment above true; leaving it rejects almost every real lead.
      value === null || (typeof value === 'string' && value.trim() === '')
        ? undefined
        : value,
    z.string().trim().min(1).optional(),
  );

/** `varchar(100) NULL` holding an email. Unusable values become undefined. */
const optionalEmail = z.preprocess((value) => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}, z.string().email().optional());

/** `bit(1)` arrives as 0/1, false/true or "\x00"/"\x01" depending on the driver. */
const optionalBool = z
  .preprocess((value) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') return value.length > 0 && value !== '\0' && value !== '0';
    return undefined;
  }, z.boolean().optional());

/** `int unsigned` primary key, sent as a number by Laravel. */
const leadId = z.union([z.string().trim().min(1), z.number().int().positive()]).transform(String);

/**
 * Statuses actually present in `lead_statuses.lead_status`, by frequency.
 * Exported as a set rather than a Zod enum on purpose: the CRM lets users type
 * free-form statuses, so an unrecognised value is worth logging, not rejecting.
 */
export const KNOWN_LEAD_STATUSES = [
  'No Answer',
  'General Comments',
  'Follow up',
  'No not in service',
  'Email Sent',
  'Invalid Number',
  'Invalid Lead',
  'Voicemail',
  'Language Barrier',
  'Paid Lead',
] as const;

export function isKnownLeadStatus(value: string | undefined): boolean {
  return value !== undefined && (KNOWN_LEAD_STATUSES as readonly string[]).includes(value);
}

export const crmLeadSchema = z.object({
  id: leadId,
  name: optionalText,
  email: optionalEmail,
  phone: optionalText,
  country: optionalText,

  // Position
  occupation: optionalText,
  job_title: optionalText,

  // Research profile — the qualification signals
  area_of_research: optionalText,
  type_of_research: optionalText,
  title_of_research: optionalText,
  status_of_research: optionalText,
  number_of_projects: optionalText,

  // Target
  target_journal: optionalText,
  target_indexing: optionalText,
  target_quartile: optionalText,
  domain: optionalText,

  // Commercial
  budget: optionalText,
  brand: optionalText,
  medium: optionalText,
  lead_date: optionalText,

  // Current state
  lead_status: optionalText,
  invalid_lead: optionalBool,
});

export type CrmLead = z.infer<typeof crmLeadSchema>;
export const leadEventSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.literal('lead.eligible'),
  occurredAt: z.string().min(1),
  lead: crmLeadSchema,
});


export type LeadEvent = z.infer<typeof leadEventSchema>;

export const followupEventSchema = z.object({
  eventId: z.string().regex(/^followup-[a-f0-9]{64}$/), eventType: z.literal('followup.requested'),
  occurredAt: z.string().datetime({ offset: true }), leadId: z.string().regex(/^[1-9]\d*$/),
  parentKey: z.string().min(1).max(150), dueAt: z.string().datetime({ offset: true }),
});


export type FollowupEvent = z.infer<typeof followupEventSchema>;
