<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;

/**
 * Staff decisions the automation must never make for itself: linking an
 * unmatched mailbox reply to a lead, closing it, or recording an opt-out that
 * arrived outside the mailbox. Every decision is attributed and audited.
 */
class MacwillReviewActions
{
    private function authorize(string $actor, string $note): void
    {
        abort_unless(in_array($actor, array_map('strval', config('macwill.reviewer_ids', [])), true), 403, 'A configured Macwill reviewer account is required.');
        abort_unless(trim($note) !== '' && mb_strlen($note) <= 1000, 422, 'A reason is required.');
    }

    private function audit(string $type, string $key, string $actor, string $action, string $note, $snapshot): void
    {
        DB::table('agent_review_audit')->insert(['entity_type' => $type, 'entity_key' => $key, 'actor' => $actor,
            'action' => $action, 'note' => $note,
            'snapshot' => json_encode($snapshot, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 'created_at' => now()]);
    }

    private function blockOutreach(int $leadId, bool $optOut): void
    {
        DB::table('agent_contact_controls')->insertOrIgnore(['lead_id' => $leadId, 'created_at' => now(), 'updated_at' => now()]);
        $changes = ['replied_at' => now(), 'updated_at' => now()];
        if ($optOut) $changes['opted_out'] = true;
        DB::table('agent_contact_controls')->where('lead_id', $leadId)->update($changes);
        DB::table('agent_drafts')->where('lead_id', $leadId)->whereIn('status', ['pending', 'approved'])
            ->update(['status' => 'cancelled', 'approved_by' => null, 'approved_at' => null, 'updated_at' => now()]);
    }

    public function resolveReply(string $hash, array $input, string $actor): array
    {
        $this->authorize($actor, (string) ($input['note'] ?? ''));
        abort_unless(preg_match('/^[a-f0-9]{64}$/', $hash), 422);
        $action = $input['action'] ?? null;
        abort_unless(in_array($action, ['link', 'dismiss'], true), 422);

        return DB::transaction(function () use ($hash, $input, $actor, $action) {
            $reply = DB::table('agent_replies')->where('message_hash', $hash)->lockForUpdate()->first();
            abort_unless($reply, 404);
            abort_unless($reply->kind === 'needs_review', 409, 'Reply is already resolved');
            if ($action === 'dismiss') {
                DB::table('agent_replies')->where('message_hash', $hash)->update(['kind' => 'dismissed']);
                $this->audit('reply', $hash, $actor, 'dismiss', $input['note'], $reply);
                return ['leadId' => null, 'kind' => 'dismissed'];
            }
            $leadId = (int) ($input['leadId'] ?? 0);
            $lead = DB::table('leads')->where('id', $leadId)->lockForUpdate()->first();
            abort_unless($lead, 404, 'Lead not found');
            $optOut = !empty($input['optOut']);
            $kind = $optOut ? 'opt_out' : 'reply';
            $this->blockOutreach($leadId, $optOut);
            DB::table('agent_replies')->where('message_hash', $hash)->update(['lead_id' => $leadId, 'kind' => $kind]);
            DB::table('lead_status_histories')->insert(['lead_id' => $leadId, 'lead_status' => 'General Comments',
                'chat_comments' => 'Macwill ' . $kind . ': sales handoff required', 'user_id' => 0, 'user_name' => 'macwill-agent',
                'created_at' => now(), 'updated_at' => now()]);
            $this->audit('reply', $hash, $actor, $optOut ? 'link_opt_out' : 'link', $input['note'], ['reply' => $reply, 'leadId' => $leadId]);
            return ['leadId' => (string) $leadId, 'kind' => $kind];
        });
    }

    public function optOut(int $leadId, string $note, string $actor): array
    {
        $this->authorize($actor, $note);
        return DB::transaction(function () use ($leadId, $note, $actor) {
            $lead = DB::table('leads')->where('id', $leadId)->lockForUpdate()->first();
            abort_unless($lead, 404, 'Lead not found');
            $this->blockOutreach($leadId, true);
            $this->audit('contact', (string) $leadId, $actor, 'opt_out', $note, ['leadId' => $leadId]);
            return ['leadId' => (string) $leadId, 'optedOut' => true];
        });
    }

    public function requestFollowup(string $parentKey, array $input, string $actor, MacwillEventPublisher $publisher): array
    {
        $this->authorize($actor, (string) ($input['note'] ?? ''));
        abort_unless(preg_match('/^[A-Za-z0-9_-]{1,100}$/', $input['requestId'] ?? ''), 422, 'Request ID required');
        abort_unless(preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/', $input['dueAt'] ?? ''), 422, 'Use an ISO timestamp with timezone');
        $due = \Carbon\Carbon::parse($input['dueAt'])->utc();
        return DB::transaction(function () use ($parentKey, $input, $actor, $publisher, $due) {
            // The parent lead lock serializes scheduling with reply/opt-out and duplicate requests.
            $context = (new MacwillWorkflow)->followupContext($parentKey);
            $eventId = 'followup-' . hash('sha256', $parentKey . ':' . $input['requestId']);
            $existing = DB::table('agent_event_outbox')->where('event_id', $eventId)->lockForUpdate()->first();
            if ($existing) {
                abort_unless(json_decode($existing->payload, true)['dueAt'] === $due->toIso8601String(), 409, 'Request already has a different schedule');
                return ['ok' => true, 'queued' => true, 'eventId' => $eventId];
            }
            abort_unless($due->isFuture() && $due->lte(now('UTC')->addDays(90)), 422, 'Choose a future time within 90 days');
            $event = ['eventId' => $eventId, 'eventType' => 'followup.requested', 'occurredAt' => gmdate('Y-m-d\TH:i:s\Z'),
                'leadId' => $context['draft']['leadId'], 'parentKey' => $parentKey, 'dueAt' => $due->toIso8601String()];
            $result = $publisher->publishFollowup($event);
            $this->audit('followup', $eventId, $actor, 'request_followup', $input['note'], $event);
            return $result;
        });
    }

    /**
     * Staff added or corrected a lead in the CRM and want research to start.
     * The event is committed with this decision, so an automation outage cannot
     * lose it, and its deterministic ID prevents a second introduction.
     */
    public function requestResearch(int $leadId, string $note, string $actor, MacwillEventPublisher $publisher): array
    {
        $this->authorize($actor, $note);
        return DB::transaction(function () use ($leadId, $note, $actor, $publisher) {
            $lead = DB::table('leads')->where('id', $leadId)->lockForUpdate()->first();
            abort_unless($lead, 404, 'Lead not found');
            $ineligible = in_array($lead->invalid_lead, [1, '1', "\x01", true], true) ||
                in_array($lead->lead_status, ['Paid Lead', 'Invalid Lead', 'No not in service', 'Invalid Number'], true);
            abort_if($ineligible, 409, 'This lead is marked ineligible in the CRM');
            abort_if(DB::table('agent_drafts')->where('lead_id', $leadId)->exists(), 409, 'This lead already has an introduction draft');
            $event = $publisher->publishLeadEligible($lead);
            $this->audit('lead', (string) $leadId, $actor, 'request_research', $note, $event);
            return $event;
        });
    }
}
