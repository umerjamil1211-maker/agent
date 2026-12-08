<?php

namespace App\Services;

use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

class MacwillWorkflow
{
    private function json($value): string { return json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR); }

    private function controls($leadId)
    {
        DB::table('agent_contact_controls')->insertOrIgnore(['lead_id' => $leadId, 'created_at' => now(), 'updated_at' => now()]);
        return DB::table('agent_contact_controls')->where('lead_id', $leadId)->lockForUpdate()->first();
    }

    private function restricted($lead, $control): bool
    {
        return !$lead || in_array($lead->invalid_lead, [1, '1', "\x01", true], true) ||
            in_array($lead->lead_status, ['Paid Lead', 'Invalid Lead', 'No not in service', 'Invalid Number'], true) ||
            $control->opted_out || $control->replied_at !== null;
    }

    public function saveProfile(array $data): array
    {
        return DB::transaction(function () use ($data) {
            // Serializes identity matching as well as creation across distinct request keys.
            DB::table('agent_workflow_locks')->where('name', 'identity_match')->lockForUpdate()->first();
            $c = $data['candidate']; $hash = hash('sha256', $c['identityKey']);
            $previous = DB::table('agent_profiles')->where('identity_hash', $hash)->first();
            $leadId = $previous->lead_id ?? ($data['existingLeadId'] ?? null);
            $reason = $c['identityUncertain'] ? 'identity_review_required' : null;
            $email = null;
            foreach ($c['contacts'] as $contact) if ($contact['kind'] === 'email') { $email = strtolower($contact['value']); break; }
            if (!$leadId && !$reason) {
                $matches = DB::table('leads')->where(function ($q) use ($email, $c) {
                    $q->where('name', $c['name']); if ($email) $q->orWhere('email', $email);
                })->limit(2)->get();
                // Names/emails are evidence, not author identities. Staff link uncertain matches.
                if ($matches->count()) $reason = 'possible_existing_lead_requires_identity_review';
                else $leadId = DB::table('leads')->insertGetId(['name' => $c['name'], 'email' => $email,
                    'country' => $c['country'], 'occupation' => $c['role'], 'medium' => 'Macwill research',
                    'lead_status' => 'General Comments', 'created_at' => now(), 'updated_at' => now()]);
            }
            $eligible = false;
            if ($leadId) {
                $lead = DB::table('leads')->where('id', $leadId)->lockForUpdate()->first();
                abort_unless($lead, 404);
                if (mb_strtolower(trim($lead->name)) !== mb_strtolower(trim($c['name']))) $reason = 'crm_identity_mismatch';
                $control = $this->controls($leadId);
                if ($this->restricted($lead, $control)) $reason = 'crm_contact_restricted';
                if ($control->introduction_key) $reason = 'introduction_already_exists';
                if ($email && strtolower(trim((string) $lead->email)) !== $email) $reason = 'crm_contact_differs_from_evidence';
                $eligible = !$reason && $data['qualification']['canDraft'];
            }
            DB::table('agent_profiles')->updateOrInsert(['identity_hash' => $hash], [
                'identity_key' => $c['identityKey'], 'lead_id' => $leadId, 'request_key' => $data['key'],
                'evidence' => $this->json($c), 'analysis' => $this->json($data['analysis']), 'qualification' => $this->json($data['qualification']),
                'review_reason' => $reason ?: (!$data['qualification']['canDraft'] ? implode(',', $data['qualification']['reasons']) : null),
                'created_at' => $previous->created_at ?? now(), 'updated_at' => now(),
            ]);
            return ['leadId' => $leadId ? (string) $leadId : null, 'eligible' => (bool) $eligible, 'reason' => $reason];
        });
    }

    private function contentHash(array $row): string
    {
        return hash('sha256', $this->json(array_intersect_key($row, array_flip([
            'recipient', 'channel', 'language', 'subject', 'body', 'citations', 'sender_config_id', 'purpose', 'due_at',
        ]))));
    }

    private function audit($row, string $actor, string $action): void
    {
        DB::table('agent_draft_audit')->insert(['draft_key' => $row->draft_key, 'version' => $row->version,
            'actor' => $actor, 'action' => $action, 'snapshot' => $this->json($row), 'created_at' => now()]);
    }

    public function saveDraft(array $data): array
    {
        return DB::transaction(function () use ($data) {
            $lead = DB::table('leads')->where('id', $data['leadId'])->lockForUpdate()->first();
            abort_unless($lead, 404);
            $control = $this->controls($lead->id);
            $existing = DB::table('agent_drafts')->where('draft_key', $data['key'])->first();
            if ($existing) { abort_unless($existing->lead_id == $lead->id, 409); return $this->draft($data['key']); }
            abort_if($this->restricted($lead, $control), 409, 'Contact restricted');
            $d = $data['draft'];
            abort_unless($d['channel'] === 'email' && strtolower($lead->email) === strtolower($d['recipient']), 409, 'Recipient differs from CRM');
            $purpose = $data['purpose'] ?? 'introduction';
            abort_unless(in_array($purpose, ['introduction', 'followup'], true), 422);
            abort_if($purpose === 'introduction' && $control->introduction_key, 409, 'Introduction already exists');
            if ($purpose === 'followup') {
                abort_unless($control->introduction_key && !empty($data['dueAt']), 409, 'Follow-up needs a prior introduction and due date');
                $intro = DB::table('agent_drafts')->where('draft_key', $control->introduction_key)->first();
                abort_unless($intro && in_array($intro->status, ['sent', 'test_sent']), 409);
            }
            $row = ['draft_key' => $data['key'], 'lead_id' => $lead->id, 'version' => 1,
                'recipient' => strtolower($d['recipient']), 'channel' => 'email', 'language' => $d['language'],
                'subject' => $d['subject'], 'body' => $d['body'], 'citations' => $this->json($d['citedPublicationIds']),
                'evidence' => $this->json($data['evidence']), 'analysis' => $this->json($data['analysis']),
                'sender_config_id' => null, 'purpose' => $purpose,
                'due_at' => isset($data['dueAt']) ? Carbon::parse($data['dueAt'])->utc()->format('Y-m-d H:i:s') : null,
                'status' => 'pending', 'approved_by' => null, 'approved_at' => null, 'created_at' => now(), 'updated_at' => now()];
            $row['content_hash'] = $this->contentHash($row);
            DB::table('agent_drafts')->insert($row);
            if ($purpose === 'introduction') DB::table('agent_contact_controls')->where('lead_id', $lead->id)->update(['introduction_key' => $data['key']]);
            $this->audit((object) $row, 'macwill-agent', 'created');
            return $this->draft($data['key']);
        });
    }

    public function draft(string $key): array
    {
        $d = DB::table('agent_drafts')->where('draft_key', $key)->first(); abort_unless($d, 404);
        return ['key' => $d->draft_key, 'leadId' => (string) $d->lead_id, 'version' => (int) $d->version,
            'contentHash' => $d->content_hash, 'recipient' => $d->recipient, 'channel' => $d->channel,
            'language' => $d->language, 'subject' => $d->subject, 'body' => $d->body,
            'citedPublicationIds' => json_decode($d->citations, true), 'status' => $d->status, 'approvedBy' => $d->approved_by];
    }

    public function followupContext(string $key): array
    {
        return DB::transaction(function () use ($key) {
            $parent = DB::table('agent_drafts')->where('draft_key', $key)->first(); abort_unless($parent, 404);
            $lead = DB::table('leads')->where('id', $parent->lead_id)->lockForUpdate()->first();
            $control = $this->controls($parent->lead_id);
            abort_if($this->restricted($lead, $control), 409, 'Contact restricted');
            abort_unless(in_array($parent->status, ['sent', 'test_sent'], true), 409, 'Parent delivery is not confirmed');
            return ['draft' => $this->draft($key), 'evidence' => json_decode($parent->evidence, true), 'analysis' => json_decode($parent->analysis, true)];
        });
    }

    public function review(string $key, array $input, string $actor): array
    {
        abort_unless(in_array($actor, array_map('strval', config('macwill.reviewer_ids', [])), true), 403);
        return DB::transaction(function () use ($key, $input, $actor) {
            $hint = DB::table('agent_drafts')->where('draft_key', $key)->first(); abort_unless($hint, 404);
            $lead = DB::table('leads')->where('id', $hint->lead_id)->lockForUpdate()->first();
            $control = $this->controls($hint->lead_id);
            $d = DB::table('agent_drafts')->where('draft_key', $key)->lockForUpdate()->first();
            abort_unless((int) $d->version === (int) $input['version'], 409, 'Draft changed; reload before deciding');
            abort_unless(in_array($d->status, ['pending', 'approved'], true), 409, 'Draft is closed');
            $action = $input['action']; $changes = ['updated_at' => now()];
            if ($action === 'edit') {
                $changes += ['subject' => $input['subject'], 'body' => $input['body'], 'version' => $d->version + 1,
                    'sender_config_id' => $input['senderConfigId'] ?? $d->sender_config_id,
                    'status' => 'pending', 'approved_by' => null, 'approved_at' => null];
                $changes['content_hash'] = $this->contentHash(array_replace((array) $d, $changes));
            } elseif ($action === 'approve') {
                abort_if($this->restricted($lead, $control), 409, 'Contact restricted');
                $changes += ['status' => 'approved', 'approved_by' => $actor, 'approved_at' => now()];
            } elseif ($action === 'reject') {
                $changes += ['status' => 'rejected', 'approved_by' => $actor, 'approved_at' => now()];
            } else abort(422);
            DB::table('agent_drafts')->where('draft_key', $key)->update($changes);
            $this->audit(DB::table('agent_drafts')->where('draft_key', $key)->first(), $actor, $action);
            return $this->draft($key);
        });
    }

    public function lookup(string $key): array
    {
        $d = DB::table('agent_drafts')->where('draft_key', $key)->first();
        $claim = DB::table('agent_claims')->where('idempotency_key', 'workflow:' . $key)->first();
        return ['state' => $claim ? (in_array($claim->state, ['sent', 'test_sent']) ? $claim->state : 'unknown') : 'blocked', 'messageId' => $d->message_id ?? null];
    }

    public function send(array $input): array
    {
        $key = $input['key'];
        $blocked = function ($reason) { return ['state' => 'blocked', 'messageId' => null, 'reason' => $reason]; };
        $claim = DB::transaction(function () use ($key, $input, $blocked) {
            $hint = DB::table('agent_drafts')->where('draft_key', $key)->first();
            if (!$hint) return $blocked('draft_missing');
            $lead = DB::table('leads')->where('id', $hint->lead_id)->lockForUpdate()->first();
            $control = $this->controls($hint->lead_id);
            $d = DB::table('agent_drafts')->where('draft_key', $key)->lockForUpdate()->first();
            if (DB::table('agent_claims')->where('idempotency_key', 'workflow:' . $key)->exists()) return $this->lookup($key);
            if ($d->status !== 'approved' || (int) $d->version !== (int) $input['version'] || !hash_equals($d->content_hash, $input['contentHash'])) return $blocked('approval_changed');
            if ($this->restricted($lead, $control)) return $blocked('contact_restricted');
            if (strtolower(trim($lead->email)) !== $d->recipient) return $blocked('recipient_changed');
            if ($d->due_at && Carbon::parse($d->due_at, 'UTC')->isFuture()) return $blocked('not_due') + ['retryAt' => Carbon::parse($d->due_at, 'UTC')->toIso8601String()];
            $mode = config('macwill.mail_mode', 'disabled');
            if (!in_array($mode, ['test', 'live'], true)) return $blocked('mail_disabled');
            $config = null;
            if ($mode === 'test') {
                if (!preg_match('/@[^@]+\.(invalid|test)$/i', $d->recipient)) return $blocked('test_recipient_required');
            } else {
                if (!in_array((string) $d->sender_config_id, array_map('strval', config('macwill.allowed_sender_ids', [])), true)) return $blocked('sender_not_authorized');
                $config = DB::table('sending_mail_configs')->where('id', $d->sender_config_id)->first();
                if (!$config || $config->sender_driver !== 'smtp' || !in_array($config->sender_encryption, ['tls', 'ssl'], true)) return $blocked('invalid_sender_transport');
                $hour = (int) now(config('macwill.timezone', 'UTC'))->format('G');
                $start = (int) config('macwill.send_hour_start', 9); $end = (int) config('macwill.send_hour_end', 17);
                if ($start < 0 || $end > 24 || $start >= $end) return $blocked('invalid_send_window');
                if ($hour < $start || $hour >= $end) {
                    $next = now(config('macwill.timezone', 'UTC'))->startOfDay()->addHours($start);
                    if ($hour >= $end) $next->addDay();
                    return $blocked('quiet_hours') + ['retryAt' => $next->utc()->toIso8601String()];
                }
                $caps = config('macwill.brand_caps', []);
                if (empty($lead->brand) || empty($caps[$lead->brand])) return $blocked('brand_cap_not_configured');
            }
            $buckets = ['all:' . gmdate('Y-m-d') => (int) config('macwill.daily_send_cap', 20)];
            if ($config) {
                $buckets['sender:' . $config->id . ':' . gmdate('Y-m-d')] = (int) config('macwill.sender_daily_cap', 20);
                $buckets['brand:' . hash('sha256', $lead->brand) . ':' . gmdate('Y-m-d')] = (int) config('macwill.brand_caps')[$lead->brand];
            }
            foreach ($buckets as $bucket => $cap) {
                DB::table('agent_send_limits')->insertOrIgnore(['bucket' => $bucket, 'attempts' => 0]);
                $limit = DB::table('agent_send_limits')->where('bucket', $bucket)->lockForUpdate()->first();
                if ($cap < 1 || $limit->attempts >= $cap) return $blocked('daily_cap') + ['retryAt' => now('UTC')->addDay()->startOfDay()->toIso8601String()];
            }
            foreach ($buckets as $bucket => $cap) DB::table('agent_send_limits')->where('bucket', $bucket)->increment('attempts');
            $domain = $config ? substr(strrchr($config->sender_email, '@'), 1) : 'example.invalid';
            $messageId = '<' . hash('sha256', $key) . '@' . $domain . '>';
            // A committed unknown claim precedes all external I/O. No failed/unknown replay sends again.
            DB::table('agent_claims')->insert(['idempotency_key' => 'workflow:' . $key, 'lead_id' => $lead->id,
                'mail_sent_config_id' => $config->id ?? null, 'state' => 'unknown', 'subject' => $d->subject,
                'body' => $d->body, 'approved_by' => $d->approved_by, 'created_at' => now(), 'updated_at' => now()]);
            DB::table('agent_drafts')->where('draft_key', $key)->update(['status' => 'unknown', 'message_id' => $messageId, 'updated_at' => now()]);
            return ['draft' => $d, 'config' => $config, 'mode' => $mode, 'messageId' => $messageId];
        });
        if (isset($claim['state'])) return $claim;
        $d = $claim['draft']; $config = $claim['config'];
        try {
            $message = new \Swift_Message($d->subject);
            $message->setId(trim($claim['messageId'], '<>'))->setTo([$d->recipient])->setBody($d->body, 'text/plain', 'utf-8')
                ->setFrom([$config->sender_email ?? 'macwill@example.invalid' => $config->user_name ?? 'Macwill Test']);
            if ($claim['mode'] === 'test') {
                DB::table('agent_test_messages')->insert(['draft_key' => $key, 'message_id' => $claim['messageId'], 'mime' => $message->toString(), 'created_at' => now()]);
                $state = 'test_sent';
            } else {
                $transport = new \Swift_SmtpTransport($config->sender_host, (int) $config->sender_port, $config->sender_encryption);
                $transport->setUsername($config->sender_email)->setPassword($config->sender_password)->setTimeout(15);
                $mailer = new \Swift_Mailer($transport);
                if ($mailer->send($message) !== 1) throw new \RuntimeException('SMTP acceptance not confirmed');
                $state = 'sent';
            }
            DB::transaction(function () use ($key, $d, $state, $config) {
                if ($state === 'sent') $this->recordAccepted($d, $config);
                DB::table('agent_claims')->where('idempotency_key', 'workflow:' . $key)->update(['state' => $state, 'updated_at' => now()]);
                DB::table('agent_drafts')->where('draft_key', $key)->update(['status' => $state, 'updated_at' => now()]);
                $this->audit(DB::table('agent_drafts')->where('draft_key', $key)->first(), 'mail-transport', $state);
            });
            return ['state' => $state, 'messageId' => $claim['messageId']];
        } catch (\Throwable $e) {
            Log::error('Macwill delivery requires reconciliation', ['draft_key' => $key, 'error_type' => get_class($e)]);
            return ['state' => 'unknown', 'messageId' => $claim['messageId']];
        }
    }

    private function recordAccepted($draft, $config): void
    {
        $recordId = null;
        try {
            if ($config->db_name) $recordId = DB::connection($config->db_name)->table('email_sents')->insertGetId([
                'subject' => $draft->subject, 'from_email_config_id' => $config->id, 'from_email' => $config->sender_email,
                'to_email' => $draft->recipient, 'sender' => explode('@', $config->sender_email)[0], 'lead_id' => $draft->lead_id,
                'uniqid_php' => uniqid(), 'created_by_id' => (int) $draft->approved_by]);
        } catch (\Throwable $e) { Log::warning('Macwill legacy mail archive unavailable', ['draft_key' => $draft->draft_key]); }
        $lead = DB::table('leads')->where('id', $draft->lead_id)->lockForUpdate()->first();
        $last = DB::table('lead_statuses')->where('lead_id', $draft->lead_id)->where('last_record', 1)->orderBy('id', 'desc')->first();
        $fields = ['lead_id' => $draft->lead_id, 'lead_status' => 'Email Sent', 'user_id' => (int) $draft->approved_by,
            'user_name' => 'Macwill reviewed outreach', 'mail_sent_config_id' => $config->id, 'mail_sent_record_id' => $recordId,
            'created_at' => now(), 'updated_at' => now()];
        $statusId = null;
        if ($last && $last->lead_status === 'Follow up') {
            DB::table('lead_status_histories')->insert($fields + ['chat_comments' => 'Agent draft ' . $draft->draft_key]);
        } else {
            DB::table('lead_statuses')->where('lead_id', $draft->lead_id)->where('last_record', 1)->update(['last_record' => 0]);
            $statusId = DB::table('lead_statuses')->insertGetId($fields + ['lead_name' => $lead->name, 'status_comments' => 'Agent draft ' . $draft->draft_key, 'last_record' => 1]);
            DB::table('leads')->where('id', $lead->id)->update(['lead_status' => 'Email Sent', 'last_leadStatus_id' => $statusId, 'lastStatusUpdate' => now()]);
        }
        DB::table('agent_claims')->where('idempotency_key', 'workflow:' . $draft->draft_key)->update(['mail_sent_record_id' => $recordId, 'lead_status_id' => $statusId]);
    }

    public function recordReply(array $input): array
    {
        return DB::transaction(function () use ($input) {
            $hash = hash('sha256', $input['messageId']);
            $references = array_slice($input['inReplyTo'], 0, 50);
            // Reserve the unique delivery before any side effect. Concurrent duplicates
            // wait for this transaction and then read its final linkage using a current read.
            $claimed = DB::table('agent_replies')->insertOrIgnore(['message_hash' => $hash, 'message_id' => $input['messageId'], 'lead_id' => null,
                'from_email' => strtolower($input['from']), 'subject' => mb_substr($input['subject'], 0, 250), 'body' => mb_substr($input['text'], 0, 10000),
                'reference_ids' => $this->json($references), 'kind' => 'needs_review', 'received_at' => Carbon::parse($input['receivedAt'])->utc(), 'created_at' => now()]);
            if (!$claimed) {
                $existing = DB::table('agent_replies')->where('message_hash', $hash)->lockForUpdate()->first();
                return ['leadId' => $existing->lead_id ? (string) $existing->lead_id : null, 'kind' => $existing->kind];
            }
            $matches = count($references) ? DB::table('agent_drafts')->whereIn('message_id', $references)->where('recipient', strtolower($input['from']))->pluck('lead_id')->unique() : collect();
            $leadId = $matches->count() === 1 ? $matches->first() : null;
            // Never guess by subject or display name. An unmatched message remains a staff task.
            $optOut = preg_match('/\b(unsubscribe|stop emailing|remove me|do not contact)\b|إلغاء الاشتراك|لا تتواصل/iu', $input['text']) === 1;
            $kind = $leadId ? ($optOut ? 'opt_out' : 'reply') : 'needs_review';
            if ($leadId) {
                DB::table('leads')->where('id', $leadId)->lockForUpdate()->first();
                $this->controls($leadId);
                $changes = ['replied_at' => now(), 'updated_at' => now()]; if ($optOut) $changes['opted_out'] = true;
                DB::table('agent_contact_controls')->where('lead_id', $leadId)->update($changes);
                DB::table('agent_drafts')->where('lead_id', $leadId)->whereIn('status', ['pending', 'approved'])->update(['status' => 'cancelled', 'approved_by' => null, 'approved_at' => null, 'updated_at' => now()]);
                DB::table('lead_status_histories')->insert(['lead_id' => $leadId, 'lead_status' => 'General Comments',
                    'chat_comments' => 'Macwill ' . $kind . ': sales handoff required', 'user_id' => 0, 'user_name' => 'macwill-agent', 'created_at' => now(), 'updated_at' => now()]);
            }
            DB::table('agent_replies')->where('message_hash', $hash)->update(['lead_id' => $leadId, 'kind' => $kind]);
            return ['leadId' => $leadId ? (string) $leadId : null, 'kind' => $kind];
        });
    }
}
