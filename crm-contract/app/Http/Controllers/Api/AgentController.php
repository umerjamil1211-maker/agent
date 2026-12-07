<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Swift_TransportException;

/**
 * Endpoints for the Macwill automation service.
 *
 * Deliberately keyed on the integer lead id: the rest of this CRM passes lead ids
 * through Crypt::encrypt, and an internal server-to-server caller has no reason to
 * carry an opaque token around. All queries use bound parameters — the existing
 * LeadController history query interpolates strings, do not copy that.
 *
 * There is no route here that sends email directly. Sending only happens through
 * a claim, which is recorded before SMTP is attempted. That ordering is the whole
 * recovery story: if the process dies mid-send, the claim says "unknown" and the
 * automation service reconciles instead of sending twice.
 */
class AgentController extends Controller
{
    /** Statuses the automation is allowed to write. Keep this list short. */
    const ALLOWED_STATUSES = ['Follow up', 'Email Sent', 'General Comments', 'Invalid Lead', 'Paid Lead'];

    public function show($id)
    {
        $lead = DB::table('leads')
            ->select('id', 'name', 'email', 'phone', 'country', 'occupation', 'job_title',
                'area_of_research', 'type_of_research', 'title_of_research', 'target_journal',
                'target_indexing', 'target_quartile', 'budget', 'brand', 'medium', 'domain',
                'lead_status', 'invalid_lead', 'created_at')
            ->where('id', (int) $id)
            ->first();

        if ($lead === null) {
            return response()->json(['error' => 'lead_not_found'], 404);
        }
        return response()->json(['lead' => $lead]);
    }

    /**
     * Append a status to the timeline. Idempotent on the key so a restarted
     * worker cannot leave two identical rows, which would break the last_record
     * bookkeeping the history view depends on.
     */
    public function updateStatus(Request $request, $id)
    {
        $data = $request->validate([
            'status' => 'required|string|in:' . implode(',', self::ALLOWED_STATUSES),
            'comments' => 'nullable|string|max:5000',
            'idempotencyKey' => 'required|string|max:190',
        ]);

        $lead = DB::table('leads')->where('id', (int) $id)->first();
        if ($lead === null) {
            return response()->json(['error' => 'lead_not_found'], 404);
        }

        $marker = 'agent:' . $data['idempotencyKey'];
        if ($this->alreadyApplied($marker)) {
            return response()->json(['status' => 'duplicate', 'lead_status_id' => null]);
        }

        $statusId = DB::transaction(function () use ($id, $lead, $data, $marker) {
            DB::table('lead_statuses')
                ->where('lead_id', (int) $id)
                ->where('last_record', 1)
                ->update(['last_record' => 0, 'updated_at' => now()]);

            $statusId = DB::table('lead_statuses')->insertGetId([
                'lead_id' => (int) $id,
                'lead_name' => (string) $lead->name,
                'lead_status' => $data['status'],
                'status_comments' => ($data['comments'] ?? '') . ' ' . $marker,
                'user_id' => 0,
                'user_name' => 'macwill-agent',
                'last_record' => 1,
                'created_at' => now(),
                'updated_at' => now(),
            ]);

            DB::table('leads')->where('id', (int) $id)->update([
                'lead_status' => $data['status'],
                'last_leadStatus_id' => $statusId,
                'lastStatusUpdate' => now(),
                'updated_at' => now(),
            ]);

            return $statusId;
        });

        return response()->json(['lead_status_id' => $statusId]);
    }

    /** Route a lead to a human with a reason; never sends anything. */
    public function flag(Request $request, $id)
    {
        $data = $request->validate([
            'reason' => 'required|string|max:5000',
            'idempotencyKey' => 'required|string|max:190',
        ]);

        $marker = 'agent:' . $data['idempotencyKey'];
        if ($this->alreadyApplied($marker)) {
            return response()->json(['status' => 'duplicate', 'queued_for' => 'human']);
        }

        DB::table('lead_statuses')->insert([
            'lead_id' => (int) $id,
            'lead_name' => (string) DB::table('leads')->where('id', (int) $id)->value('name'),
            'lead_status' => 'General Comments',
            'status_comments' => 'needs human review — ' . $data['reason'] . ' ' . $marker,
            'user_id' => 0,
            'user_name' => 'macwill-agent',
            'last_record' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        return response()->json(['queued_for' => 'human']);
    }

    /**
     * The send claim. This is the only code path in the CRM that the automation
     * service can use to cause an email.
     */
    public function send(Request $request, $id)
    {
        $data = $request->validate([
            'idempotencyKey' => 'required|string|max:190',
            'subject' => 'required|string|max:500',
            'body' => 'required|string|max:100000',
            'senderConfigId' => 'nullable|integer',
            'approvedBy' => 'required|string|max:190',
        ]);

        $lead = DB::table('leads')->where('id', (int) $id)->first();
        if ($lead === null || empty($lead->email)) {
            return response()->json(['error' => 'lead_not_emailable'], 422);
        }

        $existing = DB::table('agent_claims')->where('idempotency_key', $data['idempotencyKey'])->first();
        if ($existing !== null) {
            if ($existing->state === 'sent' || $existing->state === 'unknown') {
                // A replayed claim never sends again, even in state 'unknown'.
                return response()->json([
                    'mail_sent_config_id' => $existing->mail_sent_config_id,
                    'mail_sent_record_id' => $existing->mail_sent_record_id,
                    'already_sent' => true,
                    'state' => $existing->state,
                ]);
            }
        }

        $config = $this->pickSenderConfig($data['senderConfigId'] ?? null);
        if ($config === null) {
            return response()->json(['error' => 'no_sender_configured'], 503);
        }

        if ($existing === null) {
            DB::table('agent_claims')->insert([
                'idempotency_key' => $data['idempotencyKey'],
                'lead_id' => (int) $id,
                'mail_sent_config_id' => $config->id,
                'state' => 'pending',
                'subject' => $data['subject'],
                'body' => $data['body'],
                'approved_by' => $data['approvedBy'],
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        // Recorded before the attempt: if we die here, the state stays visible.
        DB::table('agent_claims')->where('idempotency_key', $data['idempotencyKey'])
            ->update(['state' => 'unknown', 'updated_at' => now()]);

        $this->configureTransport($config);

        try {
            Mail::raw($data['body'], function ($message) use ($data, $lead, $config) {
                $message->to($lead->email, $lead->name)
                    ->subject($data['subject'])
                    ->from($config->sender_email, $config->display_name ?: config('app.name'));
            });
        } catch (Swift_TransportException $e) {
            // Nothing left the building, so a later retry is safe.
            DB::table('agent_claims')->where('idempotency_key', $data['idempotencyKey'])->update([
                'state' => 'failed',
                'error' => substr($e->getMessage(), 0, 2000),
                'updated_at' => now(),
            ]);
            return response()->json(['error' => 'send_failed', 'detail' => $e->getMessage()], 502);
        }

        $statusId = DB::transaction(function () use ($id, $lead, $data, $config) {
            DB::table('lead_statuses')->where('lead_id', (int) $id)->where('last_record', 1)
                ->update(['last_record' => 0, 'updated_at' => now()]);

            $statusId = DB::table('lead_statuses')->insertGetId([
                'lead_id' => (int) $id,
                'lead_name' => (string) $lead->name,
                'lead_status' => 'Email Sent',
                'status_comments' => mb_substr($data['subject'], 0, 250) . ' agent:' . $data['idempotencyKey'],
                'user_id' => 0,
                'user_name' => 'macwill-agent',
                'last_record' => 1,
                'created_at' => now(),
                'updated_at' => now(),
                // Mirrors CreatermailController; confirm the exact semantics there.
                'mail_sent_config_id' => $config->id,
                'mail_sent_record_id' => null,
            ]);

            DB::table('leads')->where('id', (int) $id)->update([
                'lead_status' => 'Email Sent',
                'last_leadStatus_id' => $statusId,
                'lastStatusUpdate' => now(),
                'updated_at' => now(),
            ]);

            return $statusId;
        });

        DB::table('agent_claims')->where('idempotency_key', $data['idempotencyKey'])->update([
            'state' => 'sent',
            'lead_status_id' => $statusId,
            'mail_sent_config_id' => $config->id,
            'mail_sent_record_id' => $statusId,
            'updated_at' => now(),
        ]);

        return response()->json([
            'mail_sent_config_id' => $config->id,
            'mail_sent_record_id' => $statusId,
            'already_sent' => false,
        ]);
    }

    /** Reconciliation probe after a delivery-unknown outcome. Read-only. */
    public function lookup(Request $request)
    {
        $data = $request->validate(['idempotencyKey' => 'required|string|max:190']);

        $claim = DB::table('agent_claims')->where('idempotency_key', $data['idempotencyKey'])->first();

        if ($claim === null || $claim->state === 'failed') {
            return response()->json(['sent' => null]);
        }

        return response()->json(['sent' => [
            'mail_sent_config_id' => $claim->mail_sent_config_id,
            'mail_sent_record_id' => $claim->mail_sent_record_id,
            'already_sent' => true,
            'state' => $claim->state,
        ]]);
    }

    private function alreadyApplied(string $marker): bool
    {
        return DB::table('lead_statuses')->where('status_comments', 'like', '%' . $marker . '%')->exists();
    }

    private function pickSenderConfig($configId)
    {
        $query = DB::table('sending_mail_configs');
        if ($configId !== null) {
            $query->where('id', (int) $configId);
        }
        return $query->orderBy('id')->first();
    }

    /**
     * Applies a sending_mail_configs row to the mailer for this request only.
     * The password is never logged and never leaves this process.
     */
    private function configureTransport($config): void
    {
        config(['mail.driver' => $config->sender_driver ?: 'smtp']);
        config(['mail.host' => $config->sender_host]);
        config(['mail.port' => $config->sender_port ?: 587]);
        config(['mail.username' => $config->sender_email]);
        config(['mail.password' => $config->sender_password]);
        config(['mail.encryption' => $config->sender_encryption ?: 'tls']);
        config(['mail.from.address' => $config->sender_email]);
        config(['mail.from.name' => $config->display_name ?: config('app.name')]);

        // Rebuild the SwiftMailer instance so the new settings take effect.
        app('swift.transport')->purgeInstances();
    }
}
