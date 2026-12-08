import { createHmac } from 'node:crypto';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

/**
 * Outbound client for the Laravel CRM.
 *
 * Two rules shape this file:
 *
 * 1. Every request is HMAC-signed with the same shared secret the CRM uses on
 *    the inbound path, so trust is symmetric and there is no token to rotate.
 *
 * 2. A send is never retried blindly. If the HTTP call fails after it may have
 *    reached Laravel, we cannot know whether SMTP accepted the message — that is
 *    "delivery unknown", and the only safe response is to reconcile against the
 *    CRM rather than send again. Hence DeliveryUnknownError instead of a retry.
 */

export class DeliveryUnknownError extends Error {
  readonly idempotencyKey: string;
  readonly leadId: string;

  constructor(message: string, leadId: string, idempotencyKey: string) {
    super(message);
    this.name = 'DeliveryUnknownError';
    this.leadId = leadId;
    this.idempotencyKey = idempotencyKey;
  }
}

export class CrmError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'CrmError';
    this.status = status;
    this.body = body;
  }
}

export interface SendClaimResult {
  mail_sent_config_id: number;
  mail_sent_record_id: number | null;
  state?: 'pending' | 'unknown' | 'sent' | 'failed' | 'test_sent';
  already_sent?: boolean;
}

export interface CrmClientOptions {
  baseUrl?: string;
  secret?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Lead id goes in the path as the integer; the CRM's Crypt::decrypt would reject it elsewhere. */
export function createCrmClient(options: CrmClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? env.CRM_BASE_URL ?? '').replace(/\/+$/, '');
  const secret = options.secret ?? env.CRM_EVENT_SECRET;
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  if (!baseUrl) {
    throw new Error('CRM_BASE_URL is not configured; the CRM client cannot be created.');
  }

  async function request<T>(method: string, path: string, payload?: unknown): Promise<T> {
    const rawBody = payload === undefined ? '' : JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');

    const response = await doFetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-macwill-timestamp': timestamp,
        'x-macwill-signature': signature,
        ...(env.CRM_API_TOKEN ? { authorization: `Bearer ${env.CRM_API_TOKEN}` } : {}),
      },
      body: method === 'GET' ? undefined : rawBody,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const parsed = await response.json().catch(() => null);

    if (!response.ok) {
      throw new CrmError(`CRM ${method} ${path} failed`, response.status, parsed);
    }
    return parsed as T;
  }

  return {
    /** Read model keyed on the integer id, which sidesteps Crypt::decrypt. */
    getLead(leadId: string): Promise<Record<string, unknown>> {
      return request('GET', `/api/agent/leads/${encodeURIComponent(leadId)}`);
    },

    /**
     * Status transition. Idempotent server-side on the key so a worker restart
     * cannot append the same timeline row twice.
     */
    updateStatus(
      leadId: string,
      input: { status: string; comments: string; idempotencyKey: string; userId?: number },
    ): Promise<{ lead_status_id: number }> {
      return request('POST', `/api/agent/leads/${encodeURIComponent(leadId)}/status`, input);
    },

    flagForHuman(
      leadId: string,
      input: { reason: string; idempotencyKey: string },
    ): Promise<{ queued_for: string }> {
      return request('POST', `/api/agent/leads/${encodeURIComponent(leadId)}/flag`, input);
    },

    /**
     * The send claim. Laravel performs, in one transaction: insert the
     * lead_statuses row, hand the message to the configured SMTP account, and
     * store the resulting mail_sent_config_id / mail_sent_record_id.
     *
     * The idempotency key is the run id, so a replayed claim returns the
     * original result with already_sent=true instead of a second email.
     */
    async claimSend(
      leadId: string,
      input: {
        idempotencyKey: string;
        subject: string;
        body: string;
        senderConfigId?: number;
        approvedBy: string;
      },
    ): Promise<SendClaimResult> {
      try {
        return await request<SendClaimResult>(
          'POST',
          `/api/agent/leads/${encodeURIComponent(leadId)}/outbox/send`,
          input,
        );
      } catch (error) {
        // A server error can occur after SMTP accepted the message. Only explicit
        // client-side refusals prove that no send attempt occurred.
        if (error instanceof CrmError && error.status < 500) {
          throw error;
        }
        // Timeout or connection drop: the request may have been handled already.
        logger.error(
          { leadId, idempotencyKey: input.idempotencyKey, err: error },
          'send claim outcome unknown; reconcile instead of resending',
        );
        throw new DeliveryUnknownError(
          'CRM send claim did not return; outcome must be reconciled, not retried',
          leadId,
          input.idempotencyKey,
        );
      }
    },

    /** Reconciliation probe used after a DeliveryUnknownError. */
    async findSendByClaim(idempotencyKey: string): Promise<SendClaimResult | null> {
      const result = await request<{ sent: SendClaimResult | null }>('POST', '/api/agent/outbox/lookup', {
        idempotencyKey,
      });
      return result.sent ?? null;
    },
  };
}

export type CrmClient = ReturnType<typeof createCrmClient>;
