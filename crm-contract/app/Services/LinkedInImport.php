<?php

namespace App\Services;

use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;

/**
 * Turns durable inbox rows into CRM leads. Importing never qualifies a prospect,
 * never grants outreach consent and never publishes an automation event; ambiguous
 * records wait for an attributed staff decision.
 */
class LinkedInImport
{
    /** @var LinkedInMapper */
    private $mapper;

    public function __construct(LinkedInMapper $mapper)
    {
        $this->mapper = $mapper;
    }

    public function pending(int $limit = 50): array
    {
        $keys = DB::table('agent_linkedin_submissions')->where('outcome', 'inbox')->orderBy('id')->limit($limit)->pluck('submission_key');
        $processed = 0; $imported = 0;
        foreach ($keys as $key) {
            $result = $this->process($key);
            ++$processed;
            if ($result['outcome'] === 'imported') ++$imported;
        }
        return ['processed' => $processed, 'imported' => $imported];
    }

    public function process(string $key): array
    {
        return DB::transaction(function () use ($key) {
            $row = DB::table('agent_linkedin_submissions')->where('submission_key', $key)->lockForUpdate()->first();
            abort_unless($row, 404);
            if ($row->outcome !== 'inbox') return $this->result($row);
            if ($row->test_lead) return $this->finish($row, 'test_only', null, null);
            $snapshot = $this->snapshot($row);
            if (!$snapshot) return $this->finish($row, 'needs_review', 'snapshot_unavailable', null);
            $mapped = $this->mapper->map(json_decode($snapshot->snapshot, true), $this->element($row));
            if ($mapped['reason'] !== null) return $this->finish($row, 'needs_review', $mapped['reason'], null);
            // The same lock the research workflow uses, so identity checks and creation
            // cannot interleave with another importer.
            DB::table('agent_workflow_locks')->where('name', 'identity_match')->lockForUpdate()->first();
            if ($this->collides($mapped['fields'])) return $this->finish($row, 'needs_review', 'possible_existing_lead', null);
            $leadId = DB::table('leads')->insertGetId($this->leadRow($mapped['fields']));
            return $this->finish($row, 'imported', null, $leadId, $mapped['provenance']);
        });
    }

    public function resolve(string $key, array $input, string $actor): array
    {
        $this->authorize($actor, (string) ($input['note'] ?? ''));
        $action = $input['action'] ?? null;
        abort_unless(in_array($action, ['link', 'create', 'dismiss'], true), 422);

        return DB::transaction(function () use ($key, $input, $actor, $action) {
            $row = DB::table('agent_linkedin_submissions')->where('submission_key', $key)->lockForUpdate()->first();
            abort_unless($row, 404);
            abort_unless($row->outcome === 'needs_review', 409, 'This submission is already resolved.');

            if ($action === 'dismiss') {
                $this->update($row, ['outcome' => 'dismissed', 'outcome_reason' => null, 'lead_id' => null,
                    'resolved_by' => $actor, 'resolved_at' => now()]);
                $this->audit($key, $actor, 'dismiss', $input['note'], ['outcome' => 'dismissed']);
                return ['outcome' => 'dismissed', 'leadId' => null];
            }

            if ($action === 'link') {
                $leadId = (int) ($input['leadId'] ?? 0);
                abort_unless(DB::table('leads')->where('id', $leadId)->exists(), 404, 'Lead not found');
                // Linking records the decision only. Existing fields, opt-outs, replies,
                // status history and introductions are never rewritten.
                $this->update($row, ['outcome' => 'linked', 'outcome_reason' => null, 'lead_id' => $leadId,
                    'resolved_by' => $actor, 'resolved_at' => now()]);
                $this->audit($key, $actor, 'link', $input['note'], ['outcome' => 'linked', 'leadId' => $leadId]);
                return ['outcome' => 'linked', 'leadId' => (string) $leadId];
            }

            $snapshot = $this->snapshot($row);
            abort_unless($snapshot, 422, 'The exact form version is no longer available.');
            $mapped = $this->mapper->map(json_decode($snapshot->snapshot, true), $this->element($row));
            abort_if($mapped['reason'] !== null, 422, 'This submission cannot be imported: ' . $mapped['reason']);
            DB::table('agent_workflow_locks')->where('name', 'identity_match')->lockForUpdate()->first();
            $duplicates = $this->collides($mapped['fields']);
            abort_if($duplicates && empty($input['acknowledgeDuplicates']), 422,
                'Possible duplicates exist. Acknowledge them explicitly to create this lead.');
            $leadId = DB::table('leads')->insertGetId($this->leadRow($mapped['fields']));
            $this->update($row, ['outcome' => 'imported', 'outcome_reason' => null, 'lead_id' => $leadId,
                'resolved_by' => $actor, 'resolved_at' => now(),
                'restricted_payload' => Crypt::encryptString(json_encode($mapped['provenance']))]);
            $this->audit($key, $actor, 'create', $input['note'], ['outcome' => 'imported', 'leadId' => $leadId,
                'duplicatesAcknowledged' => $duplicates]);
            return ['outcome' => 'imported', 'leadId' => (string) $leadId];
        });
    }

    private function authorize(string $actor, string $note): void
    {
        abort_unless(in_array($actor, array_map('strval', config('macwill.reviewer_ids', [])), true), 403,
            'A configured Macwill reviewer account is required.');
        abort_unless(trim($note) !== '' && mb_strlen($note) <= 1000, 422, 'A reason is required.');
    }

    private function audit(string $key, string $actor, string $action, string $note, array $snapshot): void
    {
        // Snapshots carry decisions and ids only, never answers or contact details.
        DB::table('agent_review_audit')->insert(['entity_type' => 'linkedin_submission', 'entity_key' => $key,
            'actor' => $actor, 'action' => $action, 'note' => $note,
            'snapshot' => json_encode($snapshot), 'created_at' => now()]);
    }

    private function snapshot($row)
    {
        return DB::table('agent_linkedin_forms')->where('organization_urn', $row->organization_urn)
            ->where('form_urn', $row->form_urn)->first();
    }

    private function element($row): array
    {
        $element = json_decode(Crypt::decryptString($row->restricted_payload), true);
        return is_array($element) ? $element : [];
    }

    private function result($row): array
    {
        return ['outcome' => $row->outcome, 'reason' => $row->outcome_reason,
            'leadId' => $row->lead_id ? (string) $row->lead_id : null];
    }

    private function update($row, array $values): void
    {
        DB::table('agent_linkedin_submissions')->where('id', $row->id)->update($values + ['updated_at' => now()]);
    }

    private function finish($row, string $outcome, ?string $reason, ?int $leadId, array $provenance = []): array
    {
        $values = ['outcome' => $outcome, 'outcome_reason' => $reason, 'lead_id' => $leadId];
        if ($provenance) $values['restricted_payload'] = Crypt::encryptString(json_encode($provenance));
        $this->update($row, $values);
        return ['outcome' => $outcome, 'reason' => $reason, 'leadId' => $leadId ? (string) $leadId : null];
    }

    private function collides(array $fields): bool
    {
        $name = mb_strtolower(trim($fields['name']));
        return DB::table('leads')->where(function ($q) use ($fields, $name) {
            $q->whereRaw('LOWER(TRIM(name)) = ?', [$name]);
            if (!empty($fields['email'])) $q->orWhereRaw('LOWER(TRIM(email)) = ?', [mb_strtolower(trim($fields['email']))]);
            if (!empty($fields['phone'])) $q->orWhere('phone', $fields['phone']);
        })->exists();
    }

    private function leadRow(array $f): array
    {
        // Only what the form actually collected. No invented roles, languages or consent.
        return ['name' => $f['name'], 'email' => $f['email'], 'phone' => $f['phone'], 'job_title' => $f['job_title'],
            'country' => $f['country'], 'medium' => $f['medium'], 'lead_status' => $f['lead_status'],
            'lead_date' => $f['lead_date'], 'created_at' => now(), 'updated_at' => now()];
    }
}
