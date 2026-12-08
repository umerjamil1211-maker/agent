<?php

namespace App\Services;

use GuzzleHttp\Client;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Tells the automation service that a lead became eligible.
 *
 * Call inside the business transaction. Only the outbox row is written here;
 * macwill:outbox delivers committed rows later. Both sides deduplicate eventId.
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
        $event = [
            // Deterministic and unique per eligibility transition, so a retried
            // publish cannot open a second run.
            'eventId' => $eventId ?: ('lead-' . $lead->id . '-introduction'),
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
                'invalid_lead' => in_array($lead->invalid_lead ?? null, [1, '1', "\x01", true], true),
            ], function ($value) {
                return $value !== null && $value !== '';
            }),
        ];

        $payload = json_encode($event, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        DB::table('agent_event_outbox')->insertOrIgnore(['event_id' => $event['eventId'], 'path' => '/events/lead',
            'payload' => $payload, 'attempts' => 0, 'created_at' => now(), 'updated_at' => now()]);
        return ['ok' => true, 'queued' => true, 'eventId' => $event['eventId']];
    }

    public function publishFollowup(array $event): array
    {
        DB::table('agent_event_outbox')->insertOrIgnore(['event_id' => $event['eventId'], 'path' => '/events/followup',
            'payload' => json_encode($event, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR),
            'attempts' => 0, 'created_at' => now(), 'updated_at' => now()]);
        return ['ok' => true, 'queued' => true, 'eventId' => $event['eventId']];
    }

    public function flush(int $limit = 50): int
    {
        if ($this->endpoint === '' || strlen($this->secret) < 16) throw new \RuntimeException('Automation event configuration is missing');
        $delivered = 0;
        for ($i = 0; $i < min(100, max(1, $limit)); $i++) {
            $result = DB::transaction(function () {
                $row = DB::table('agent_event_outbox')->whereNull('delivered_at')->where('attempts', '<', 10)
                    ->where(function ($q) { $q->where('attempts', 0)->orWhere('updated_at', '<=', now()->subMinutes(5)); })
                    ->orderBy('created_at')->lockForUpdate()->first();
                if (!$row) return null;
                $timestamp = (string) time();
                $ok = false;
                try {
                    $response = (new Client)->post($this->endpoint . $row->path, ['timeout' => 5, 'connect_timeout' => 3,
                        'allow_redirects' => false, 'http_errors' => false, 'body' => $row->payload,
                        'headers' => ['Content-Type' => 'application/json', 'Accept' => 'application/json',
                            'X-Macwill-Timestamp' => $timestamp, 'X-Macwill-Signature' => hash_hmac('sha256', $timestamp . '.' . $row->payload, $this->secret)]]);
                    $ok = $response->getStatusCode() >= 200 && $response->getStatusCode() < 300;
                } catch (\Throwable $e) { Log::warning('Macwill outbox delivery deferred', ['eventId' => $row->event_id, 'error_type' => get_class($e)]); }
                DB::table('agent_event_outbox')->where('event_id', $row->event_id)->update(['attempts' => $row->attempts + 1,
                    'delivered_at' => $ok ? now() : null, 'updated_at' => now()]);
                return $ok;
            });
            if ($result === null) break;
            if ($result) $delivered++;
        }
        return $delivered;
    }
}
