<?php

namespace App\Services;

use Carbon\Carbon;
use Illuminate\Contracts\Session\Session;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;

/**
 * Owns the LinkedIn authorization handshake and the single installation connection.
 * The state is random, bound to the reviewer who started it, single use and short
 * lived; the stored token is encrypted and never leaves this class in clear text
 * except to the transport that must present it.
 */
class LinkedInOAuth
{
    private const KEY = 'macwill.linkedin.oauth';
    private const LIFETIME_SECONDS = 600;
    private const EXPIRY_SKEW_MS = 60000;

    public function begin(Session $session, string $actor): string
    {
        $state = bin2hex(random_bytes(32));
        $session->put(self::KEY, ['state' => $state, 'actor' => $actor,
            'expires' => Carbon::now()->addSeconds(self::LIFETIME_SECONDS)->getTimestamp()]);
        return $state;
    }

    public function consume(Session $session, string $state, string $actor): void
    {
        $stored = $session->get(self::KEY);
        $valid = is_array($stored) && isset($stored['state'], $stored['actor'], $stored['expires'])
            && hash_equals((string) $stored['state'], $state)
            && (int) $stored['expires'] >= Carbon::now()->getTimestamp();
        abort_unless($valid, 422, 'The LinkedIn authorization request is no longer valid. Start the connection again.');
        abort_unless(hash_equals((string) $stored['actor'], $actor), 403, 'The LinkedIn authorization request belongs to another reviewer.');
        // Consumed only by a valid attempt, so a rejected request cannot invalidate it.
        $session->forget(self::KEY);
    }

    private function authorize(string $actor): void
    {
        abort_unless(in_array($actor, array_map('strval', config('macwill.reviewer_ids', [])), true), 403,
            'A configured Macwill reviewer account is required.');
    }

    private function audit(string $action, string $actor, array $snapshot): void
    {
        DB::table('agent_review_audit')->insert(['entity_type' => 'linkedin_connection', 'entity_key' => 'installation',
            'actor' => $actor, 'action' => $action, 'note' => 'LinkedIn connection ' . $action,
            'snapshot' => json_encode($snapshot), 'created_at' => now()]);
    }

    public function connection()
    {
        return DB::table('agent_linkedin_connection')->orderBy('id')->first();
    }

    public function generation(): int
    {
        return (int) (DB::table('agent_linkedin_connection')->value('generation') ?? 0);
    }

    public function connect(string $actor, array $token): void
    {
        $this->authorize($actor);
        abort_unless(!empty($token['access_token']) && is_string($token['access_token']), 422, 'LinkedIn did not return an access token.');
        $expires = time() * 1000 + max(0, (int) ($token['expires_in'] ?? 0)) * 1000 - self::EXPIRY_SKEW_MS;
        DB::transaction(function () use ($actor, $token, $expires) {
            $row = DB::table('agent_linkedin_connection')->lockForUpdate()->first();
            $values = ['status' => 'connected', 'access_token' => Crypt::encryptString($token['access_token']),
                'expires_at_ms' => $expires, 'scopes' => (string) ($token['scope'] ?? ''),
                'generation' => (int) ($row->generation ?? 0) + 1, 'connected_by' => $actor, 'connected_at' => now(),
                'disconnected_by' => null, 'disconnected_at' => null, 'updated_at' => now()];
            if ($row) {
                DB::table('agent_linkedin_connection')->where('id', $row->id)->update($values);
            } else {
                DB::table('agent_linkedin_connection')->insert($values + ['singleton' => 1, 'created_at' => now()]);
            }
            $this->audit('connect', $actor, ['status' => 'connected', 'scopes' => $values['scopes']]);
        });
    }

    public function disconnect(string $actor): void
    {
        $this->authorize($actor);
        DB::transaction(function () use ($actor) {
            $row = DB::table('agent_linkedin_connection')->lockForUpdate()->first();
            abort_unless($row, 404, 'There is no LinkedIn connection to remove.');
            DB::table('agent_linkedin_connection')->where('id', $row->id)->update([
                'status' => 'disconnected', 'access_token' => null, 'expires_at_ms' => null, 'scopes' => null,
                'generation' => (int) $row->generation + 1, 'disconnected_by' => $actor, 'disconnected_at' => now(),
                'updated_at' => now()]);
            $this->audit('disconnect', $actor, ['status' => 'disconnected']);
        });
    }

    /** Reconnection is requested instead of guessing at refresh-token access. */
    public function requireReconnect(): void
    {
        DB::table('agent_linkedin_connection')->update(['status' => 'reconnect_required', 'updated_at' => now()]);
    }

    public function token(): ?string
    {
        $row = $this->connection();
        if (!$row || $row->status !== 'connected' || empty($row->access_token)) return null;
        if ((int) $row->expires_at_ms <= time() * 1000) {
            DB::table('agent_linkedin_connection')->where('id', $row->id)
                ->update(['status' => 'reconnect_required', 'updated_at' => now()]);
            return null;
        }
        return Crypt::decryptString($row->access_token);
    }
}
