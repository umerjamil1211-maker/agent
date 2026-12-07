<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Tells the automation service that a lead became eligible.
 *
 * Fire this AFTER the lead is committed, never inside the transaction: the agent
 * may read the lead immediately, and if it can see a half-written lead it will
 * act on the wrong data.
 *
 * A failure to deliver is not a failure of the sale. The CRM keeps the lead, the
 * publisher retries on a later tick, and the automation service deduplicates on
 * eventId — so it is always safe to send the same event twice.
 */
class MacwillEventPublisher
{
    /** Shared secret; must equal CRM_EVENT_SECRET on the automation service. */
    private $secret;

    /** Base URL of the automation service, e.g. http://127.0.0.1:3000 */
    private $endpoint;

    public function __construct()
    {
        $this->secret = (string) env('MACWILL_EVENT_SECRET', '');
        $this->endpoint = rtrim((string) env('MACWILL_AUTOMATION_URL', ''), '/');
    }

    /**
     * @param object $lead a row from the leads table
     */
    public function publishLeadEligible($lead, $eventId = null): array
    {
        if ($this->endpoint === '' || strlen($this->secret) < 16) {
            return ['ok' => false, 'reason' => 'not_configured'];
        }

        $event = [
            // Deterministic and unique per eligibility transition, so a retried
            // publish cannot open a second run.
            'eventId' => $eventId ?: ('lead-' . $lead->id . '-' . optional($lead)->updated_at),
            'eventType' => 'lead.eligible',
            'occurredAt' => gmdate('Y-m-d\TH:i:s\Z'),
            'lead' => array_filter([
                'id' => (string) $lead->id,
                'name' => $lead->name ?? null,
                'email' => $lead->email ?? null,
                'phone' => $lead->phone ?? null,
                'country' => $lead->country ?? null,
                'occupation' => $lead->occupation ?? null,
                'job_title' => $lead->job_title ?? null,
                'area_of_research' => $lead->area_of_research ?? null,
                'type_of_research' => $lead->type_of_research ?? null,
                'title_of_research' => $lead->title_of_research ?? null,
                'target_journal' => $lead->target_journal ?? null,
                'target_quartile' => $lead->target_quartile ?? null,
                'budget' => $lead->budget ?? null,
                'brand' => $lead->brand ?? null,
                'medium' => $lead->medium ?? null,
                'domain' => $lead->domain ?? null,
                'lead_status' => $lead->lead_status ?? null,
                'invalid_lead' => isset($lead->invalid_lead) ? (bool) $lead->invalid_lead : null,
            ], function ($value) {
                return $value !== null && $value !== '';
            }),
        ];

        // json_encode here and hash the same string: hashing the object and
        // sending a re-encoded body is the classic way to break an HMAC.
        $payload = json_encode($event, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $timestamp = (string) time();
        $signature = hash_hmac('sha256', $timestamp . '.' . $payload, $this->secret);

        try {
            // withBody sends these exact bytes. Passing $event to post() would make
            // Guzzle re-encode it, and any change in key order or escaping silently
            // breaks the signature.
            $response = Http::withHeaders([
                'X-Macwill-Timestamp' => $timestamp,
                'X-Macwill-Signature' => $signature,
            ])->timeout(5)->withBody($payload, 'application/json')
              ->post($this->endpoint . '/events/lead');

            $status = $response->status();
            if ($status >= 200 && $status < 300) {
                return ['ok' => true, 'status' => $status];
            }

            Log::warning('Macwill event rejected', [
                'eventId' => $event['eventId'],
                'status' => $status,
                'body' => mb_substr((string) $response->body(), 0, 500),
            ]);
            return ['ok' => false, 'status' => $status];
        } catch (\Throwable $e) {
            // Swallow on purpose: the lead is already saved and a human must not
            // lose work because an internal service is down.
            Log::warning('Macwill event delivery failed', [
                'eventId' => $event['eventId'],
                'error' => $e->getMessage(),
            ]);
            return ['ok' => false, 'reason' => 'delivery_failed'];
        }
    }
}
