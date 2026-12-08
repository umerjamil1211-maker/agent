<?php

namespace App\Services;

use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;

/**
 * Durable, resumable Lead Sync polling.
 *
 * A window and its cursor are persisted before any request leaves the process, each
 * page commits its inbox rows together with the next cursor, and the watermark only
 * moves once every page of a window is durable. External I/O never runs inside a
 * database transaction, and a lease plus the connection generation stop a worker
 * whose connection changed while it was fetching.
 */
class LinkedInSync
{
    private const WINDOW_MS = 86400000;
    private const OVERLAP_MS = 600000;
    private const LEASE_MS = 300000;
    private const MAX_FAILURES = 5;
    private const LEAD_TYPES = ['EVENT', 'COMPANY', 'ORGANIZATION_PRODUCT'];
    private const TRANSIENT = ['timeout', 'upstream_unavailable', 'rate_limited'];
    private const ORG_URN = '/^urn:li:organization:\d{1,20}$/';
    private const FORM_URN = '/^urn:li:versionedLeadGenForm:\(urn:li:leadGenForm:(\d{1,20}),(\d{1,9})\)$/';

    /** @var LinkedInClient */
    private $client;
    /** @var LinkedInOAuth */
    private $oauth;
    /** @var LinkedInImport */
    private $import;

    public function __construct(LinkedInClient $client, LinkedInOAuth $oauth, LinkedInImport $import)
    {
        $this->client = $client;
        $this->oauth = $oauth;
        $this->import = $import;
    }

    private function nowMs(): int
    {
        return (int) round(microtime(true) * 1000);
    }

    private function authorize(string $actor): void
    {
        abort_unless(in_array($actor, array_map('strval', config('macwill.reviewer_ids', [])), true), 403,
            'A configured Macwill reviewer account is required.');
    }

    /** Snapshots carry identifiers and decisions only, never answers or contact details. */
    private function audit(string $entityKey, string $actor, string $action, string $note, array $snapshot): void
    {
        DB::table('agent_review_audit')->insert(['entity_type' => 'linkedin_source', 'entity_key' => $entityKey,
            'actor' => $actor, 'action' => $action, 'note' => $note,
            'snapshot' => json_encode($snapshot), 'created_at' => now()]);
    }

    // ---------------------------------------------------------------- discovery

    /**
     * Verifies the organization through LinkedIn and stores immutable snapshots of the
     * exact form versions it currently exposes. Nothing is enabled implicitly.
     */
    public function discoverForms(string $organizationUrn): array
    {
        abort_unless(LinkedInClient::isConfigured(), 422, 'The LinkedIn connector is not configured.');
        abort_unless(preg_match(self::ORG_URN, $organizationUrn) === 1, 422, 'Enter a valid organization URN.');
        $token = $this->oauth->token();
        abort_unless($token !== null, 422, 'Connect LinkedIn before listing its forms.');

        $forms = [];
        $start = 0;
        while (true) {
            $page = $this->client->forms($token, $organizationUrn, $start);
            abort_unless(is_array($page['elements'] ?? null) && is_array($page['paging'] ?? null)
                && isset($page['paging']['start'], $page['paging']['count']), 422, 'LinkedIn returned an unexpected form page.');
            foreach ($page['elements'] as $element) {
                if (!is_array($element) || ($element['owner']['organization'] ?? null) !== $organizationUrn) continue;
                $this->snapshot($organizationUrn, $element);
                $forms[] = $element;
            }
            $start = (int) $page['paging']['start'] + (int) $page['paging']['count'];
            $total = isset($page['paging']['total']) ? (int) $page['paging']['total'] : null;
            $more = $total !== null ? $start < $total : count($page['elements']) > 0;
            if (!$more || $start > 10000) break;
        }
        return $forms;
    }

    private function snapshot(string $organizationUrn, array $form): void
    {
        $id = (string) ($form['id'] ?? '');
        $version = (int) ($form['versionId'] ?? 0);
        if (!preg_match('/^\d{1,20}$/', $id) || $version < 1) return;
        DB::table('agent_linkedin_forms')->insertOrIgnore([
            'organization_urn' => $organizationUrn, 'form_id' => $id, 'version_id' => $version,
            'form_urn' => 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:' . $id . ',' . $version . ')',
            'snapshot' => json_encode($form), 'fetched_at' => now(),
            'created_at' => now(), 'updated_at' => now()]);
    }

    // --------------------------------------------------------- source selection

    /**
     * Records an explicit staff selection. Only lead types LinkedIn still exposes
     * organically are accepted, the form version must already have been verified
     * through LinkedIn, the import start must not be in the future and enablement
     * must be stated rather than inferred.
     */
    public function selectSource(array $input, string $actor): object
    {
        $this->authorize($actor);
        $organizationUrn = (string) ($input['organizationUrn'] ?? '');
        abort_unless(preg_match(self::ORG_URN, $organizationUrn) === 1, 422, 'Enter a valid organization URN.');
        $leadType = (string) ($input['leadType'] ?? '');
        abort_unless(in_array($leadType, self::LEAD_TYPES, true), 422, 'This lead type is not supported.');
        $formUrn = (string) ($input['formUrn'] ?? '');
        abort_unless(preg_match(self::FORM_URN, $formUrn, $parts) === 1, 422, 'Select an exact versioned form.');
        $formId = $parts[1];
        $formVersion = (int) $parts[2];
        abort_unless(DB::table('agent_linkedin_forms')->where('organization_urn', $organizationUrn)
            ->where('form_id', $formId)->where('version_id', $formVersion)->exists(), 422,
            'That exact form version has not been verified through LinkedIn.');
        $start = $this->importStart($input['importStartAt'] ?? null);
        abort_unless(is_bool($input['enabled'] ?? null), 422, 'State explicitly whether this source is enabled.');
        $testOnly = array_key_exists('testOnly', $input)
            ? $input['testOnly'] : (bool) config('macwill.linkedin.test_only', true);
        abort_unless(is_bool($testOnly), 422, 'State explicitly whether test leads only are requested.');

        return DB::transaction(function () use ($organizationUrn, $leadType, $formUrn, $formId, $formVersion,
            $start, $input, $testOnly, $actor) {
            $existing = DB::table('agent_linkedin_sources')->where('organization_urn', $organizationUrn)
                ->where('lead_type', $leadType)->where('form_urn', $formUrn)->lockForUpdate()->first();
            // Re-selecting is an explicit reconfiguration, so the durable cursor and the
            // retry state restart. Replayed responses stay deduplicated by submission key.
            $values = ['organization_urn' => $organizationUrn, 'lead_type' => $leadType, 'form_id' => $formId,
                'form_version' => $formVersion, 'form_urn' => $formUrn, 'import_start_ms' => $start,
                'enabled' => $input['enabled'], 'test_only' => $testOnly, 'state' => 'active', 'pause_reason' => null,
                'window_start_ms' => null, 'window_end_ms' => null, 'page_start' => 0, 'watermark_ms' => null,
                'consecutive_failures' => 0, 'next_attempt_ms' => null, 'last_success_at' => null,
                'lease_owner' => null, 'lease_expires_ms' => null, 'updated_at' => now()];
            if ($existing) {
                DB::table('agent_linkedin_sources')->where('id', $existing->id)->update($values);
                $id = (int) $existing->id;
            } else {
                $id = (int) DB::table('agent_linkedin_sources')->insertGetId($values + ['created_by' => $actor, 'created_at' => now()]);
            }
            $this->audit((string) $id, $actor, 'select', 'LinkedIn source selected',
                ['organizationUrn' => $organizationUrn, 'leadType' => $leadType, 'formUrn' => $formUrn,
                    'enabled' => (bool) $input['enabled'], 'testOnly' => (bool) $testOnly]);
            return DB::table('agent_linkedin_sources')->where('id', $id)->first();
        });
    }

    private function importStart($value): int
    {
        abort_unless(is_string($value) && $value !== '', 422, 'An import start date is required.');
        $at = strtotime($value);
        abort_unless($at !== false && $at > 0, 422, 'The import start must be a UTC timestamp.');
        $ms = $at * 1000;
        abort_unless($ms <= $this->nowMs(), 422, 'The import start cannot be in the future.');
        return $ms;
    }

    /** Manual sync only makes durable work due; the request never performs an import. */
    public function requestSync(string $actor): int
    {
        $this->authorize($actor);
        $ids = DB::table('agent_linkedin_sources')->where('enabled', true)->orderBy('id')->pluck('id');
        if ($ids->isEmpty()) return 0;
        $due = $this->nowMs() + 1000;
        DB::transaction(function () use ($ids, $due, $actor) {
            DB::table('agent_linkedin_sources')->whereIn('id', $ids)
                ->update(['next_attempt_ms' => $due, 'updated_at' => now()]);
            $this->audit(implode(',', $ids->all()), $actor, 'sync_requested',
                'Manual LinkedIn sync requested', ['sources' => $ids->all()]);
        });
        return $ids->count();
    }

    public function retry(int $sourceId, string $actor, string $note): void
    {
        $this->authorize($actor);
        abort_unless(trim($note) !== '' && mb_strlen($note) <= 1000, 422, 'A reason is required.');
        DB::transaction(function () use ($sourceId, $actor, $note) {
            $row = DB::table('agent_linkedin_sources')->where('id', $sourceId)->lockForUpdate()->first();
            abort_unless($row, 404, 'That LinkedIn source does not exist.');
            DB::table('agent_linkedin_sources')->where('id', $sourceId)->update(['state' => 'active',
                'pause_reason' => null, 'consecutive_failures' => 0, 'next_attempt_ms' => null,
                'lease_owner' => null, 'lease_expires_ms' => null, 'updated_at' => now()]);
            $this->audit((string) $sourceId, $actor, 'retry', $note, ['state' => 'active']);
        });
    }

    // ------------------------------------------------------------------ polling

    public function tick(int $maxPages = 10, int $maxSeconds = 60): array
    {
        $stats = ['sources' => 0, 'pages' => 0, 'ingested' => 0, 'imported' => 0];
        if (!LinkedInClient::isConfigured()) return $stats;
        if ($this->oauth->token() === null) return $stats;
        $generation = $this->oauth->generation();
        $deadline = microtime(true) + max(0, $maxSeconds);

        $due = DB::table('agent_linkedin_sources')->where('enabled', true)->where('state', 'active')
            ->where(function ($query) {
                $query->whereNull('next_attempt_ms')->orWhere('next_attempt_ms', '<=', $this->nowMs());
            })->orderBy('id')->pluck('id');

        foreach ($due as $id) {
            if ($stats['pages'] >= $maxPages || microtime(true) >= $deadline) break;
            $owner = $this->claim((int) $id);
            if ($owner === null) continue;
            ++$stats['sources'];
            try {
                $this->poll((int) $id, $owner, $generation, $maxPages, $deadline, $stats);
            } finally {
                $this->release((int) $id, $owner);
            }
        }

        $pending = $this->import->pending();
        $stats['imported'] = $pending['imported'];
        return $stats;
    }

    private function claim(int $id): ?string
    {
        $owner = bin2hex(random_bytes(16));
        $now = $this->nowMs();
        $claimed = DB::table('agent_linkedin_sources')->where('id', $id)->where('enabled', true)
            ->where('state', 'active')
            ->where(function ($query) use ($now) {
                $query->whereNull('lease_owner')->orWhere('lease_expires_ms', '<=', $now);
            })->update(['lease_owner' => $owner, 'lease_expires_ms' => $now + self::LEASE_MS, 'updated_at' => now()]);
        return $claimed === 1 ? $owner : null;
    }

    private function release(int $id, string $owner): void
    {
        DB::table('agent_linkedin_sources')->where('id', $id)->where('lease_owner', $owner)
            ->update(['lease_owner' => null, 'lease_expires_ms' => null, 'updated_at' => now()]);
    }

    private function poll(int $id, string $owner, int $generation, int $maxPages, float $deadline, array &$stats): void
    {
        while ($stats['pages'] < $maxPages && microtime(true) < $deadline) {
            $source = DB::table('agent_linkedin_sources')->where('id', $id)->first();
            if (!$source || !$source->enabled || $source->state !== 'active' || $source->lease_owner !== $owner) return;
            $token = $this->oauth->token();
            if ($token === null) return;
            $window = $this->window($source);
            if ($window === null) return;
            try {
                $page = $this->client->responses($token, $window);
            } catch (LinkedInFailure $failure) {
                $this->fail($id, $owner, $failure);
                return;
            }
            ++$stats['pages'];
            $commit = $this->commit($id, $owner, $generation, $page);
            if ($commit === null) return;
            $stats['ingested'] += $commit['ingested'];
            if (!$commit['more']) return;
        }
    }

    /** The window is durable before the first request, so an interrupted tick resumes. */
    private function window($source)
    {
        if ($source->window_start_ms === null) {
            $now = $this->nowMs();
            $start = $source->watermark_ms !== null
                ? max((int) $source->import_start_ms, (int) $source->watermark_ms - self::OVERLAP_MS)
                : (int) $source->import_start_ms;
            if ($start >= $now) return null;
            $end = min($start + self::WINDOW_MS, $now);
            DB::table('agent_linkedin_sources')->where('id', $source->id)
                ->update(['window_start_ms' => $start, 'window_end_ms' => $end, 'page_start' => 0, 'updated_at' => now()]);
            $source->window_start_ms = $start;
            $source->window_end_ms = $end;
            $source->page_start = 0;
        }
        return $source;
    }

    /**
     * Commits one page: inbox rows and the next cursor move together, or nothing moves.
     * A page that no longer matches the lease, the source state or the connection
     * generation is discarded so a disconnect cannot advance a cursor.
     */
    private function commit(int $id, string $owner, int $generation, array $page): ?array
    {
        $elements = $page['elements'] ?? null;
        $paging = $page['paging'] ?? null;
        if (!is_array($elements) || !is_array($paging) || !isset($paging['start'], $paging['count'])
            || !is_numeric($paging['start']) || !is_numeric($paging['count'])) {
            $this->pause($id, $owner, 'malformed_page', 'paused');
            return null;
        }
        $next = (int) $paging['start'] + (int) $paging['count'];
        $total = isset($paging['total']) && is_numeric($paging['total']) ? (int) $paging['total'] : null;
        $more = $total !== null ? $next < $total : (count($elements) > 0 && count($elements) >= (int) $paging['count']);

        return DB::transaction(function () use ($id, $owner, $generation, $elements, $next, $more) {
            $row = DB::table('agent_linkedin_sources')->where('id', $id)->lockForUpdate()->first();
            if (!$row || $row->lease_owner !== $owner || !$row->enabled || $row->state !== 'active'
                || $this->oauth->generation() !== $generation) return null;

            $ingested = 0;
            foreach ($elements as $element) {
                if (is_array($element)) $ingested += $this->ingest($row, $element);
            }
            $values = $more
                ? ['page_start' => $next]
                : ['watermark_ms' => (int) $row->window_end_ms, 'window_start_ms' => null, 'window_end_ms' => null,
                    'page_start' => 0, 'last_success_at' => now(), 'consecutive_failures' => 0,
                    'pause_reason' => null, 'next_attempt_ms' => null];
            DB::table('agent_linkedin_sources')->where('id', $id)->update($values + ['updated_at' => now()]);
            return ['ingested' => $ingested, 'more' => $more];
        });
    }

    /**
     * Identifiable but invalid submissions are held with a reason instead of being
     * dropped, and the key is derived from the organization plus the LinkedIn response
     * id so deduplication survives a disconnect and reconnect.
     */
    private function ingest($source, array $element): int
    {
        $responseId = isset($element['id']) && is_string($element['id']) && $element['id'] !== '' ? $element['id'] : null;
        $key = hash('sha256', $source->organization_urn . "\0" . ($responseId ?? json_encode($element)));

        $reason = null;
        if ($responseId === null) $reason = 'missing_response_id';
        elseif (($element['owner']['organization'] ?? null) !== $source->organization_urn) $reason = 'owner_mismatch';
        elseif (($element['leadType'] ?? null) !== $source->lead_type) $reason = 'lead_type_mismatch';
        elseif (($element['versionedLeadGenFormUrn'] ?? null) !== $source->form_urn) $reason = 'form_version_mismatch';
        elseif (!is_int($element['submittedAt'] ?? null) || $element['submittedAt'] < 0) $reason = 'invalid_timestamp';

        $submittedAt = is_int($element['submittedAt'] ?? null) && $element['submittedAt'] >= 0 ? $element['submittedAt'] : 0;
        return (int) DB::table('agent_linkedin_submissions')->insertOrIgnore([
            'submission_key' => $key,
            'organization_urn' => $source->organization_urn,
            'response_id' => $responseId ?? '',
            'source_id' => $source->id,
            'form_urn' => (string) ($element['versionedLeadGenFormUrn'] ?? $source->form_urn),
            'lead_type' => (string) ($element['leadType'] ?? $source->lead_type),
            'submitted_at_ms' => $submittedAt,
            'test_lead' => !empty($element['testLead']),
            'restricted_payload' => Crypt::encryptString(json_encode($element)),
            'outcome' => $reason === null ? 'inbox' : 'invalid',
            'outcome_reason' => $reason,
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    // ------------------------------------------------------------------ failure

    /** A failed fetch never advances a cursor; only the retry schedule may change. */
    private function fail(int $id, string $owner, LinkedInFailure $failure): void
    {
        if (!in_array($failure->reason, self::TRANSIENT, true)) {
            if ($failure->reason === 'reconnect_required') $this->oauth->requireReconnect();
            $this->pause($id, $owner, $failure->reason,
                $failure->reason === 'reconnect_required' ? 'needs_reconnect' : 'paused');
            return;
        }
        DB::transaction(function () use ($id, $owner, $failure) {
            $row = DB::table('agent_linkedin_sources')->where('id', $id)->lockForUpdate()->first();
            if (!$row || $row->lease_owner !== $owner) return;
            $failures = min(255, (int) $row->consecutive_failures + 1);
            if ($failures >= self::MAX_FAILURES) {
                DB::table('agent_linkedin_sources')->where('id', $id)->update(['state' => 'paused',
                    'pause_reason' => 'exhausted_transient_failures', 'consecutive_failures' => $failures,
                    'next_attempt_ms' => null, 'updated_at' => now()]);
                return;
            }
            $delay = $failure->retryAfter !== null
                ? $failure->retryAfter * 1000
                : min(3600000, 60000 * (2 ** ($failures - 1)));
            DB::table('agent_linkedin_sources')->where('id', $id)->update(['consecutive_failures' => $failures,
                'next_attempt_ms' => $this->nowMs() + $delay, 'updated_at' => now()]);
        });
    }

    /** Pausing leaves the durable window intact so staff can resume without re-polling. */
    private function pause(int $id, string $owner, string $reason, string $state): void
    {
        DB::transaction(function () use ($id, $owner, $reason, $state) {
            $row = DB::table('agent_linkedin_sources')->where('id', $id)->lockForUpdate()->first();
            if (!$row || $row->lease_owner !== $owner) return;
            DB::table('agent_linkedin_sources')->where('id', $id)->update(['state' => $state,
                'pause_reason' => $reason, 'next_attempt_ms' => null, 'updated_at' => now()]);
        });
    }
}
