<?php
// Real Laravel/MySQL contract checks. All synthetic records are rolled back.
$crm = $argv[1] ?? 'C:/wamp64/www/projects/publication-crm/crm';
require $crm . '/vendor/autoload.php';
$app = require $crm . '/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
if (!in_array(app()->environment(), ['local', 'testing'])) throw new RuntimeException('Local/test CRM only');
config(['macwill.mail_mode' => 'test', 'macwill.reviewer_ids' => ['local-test'], 'macwill.daily_send_cap' => 20]);
$service = new App\Services\MacwillWorkflow;
$key = 'contract-' . bin2hex(random_bytes(6));
$now = gmdate('Y-m-d\TH:i:s.000\Z');
$profile = ['identityKey' => $key, 'name' => 'Macwill Test ' . $key, 'country' => 'AE', 'institution' => 'Test University', 'role' => null,
    'profileUrl' => 'https://example.invalid/faculty', 'authorIds' => ['https://openalex.org/A1'], 'identityUncertain' => false,
    'language' => 'en', 'languageSource' => 'https://example.invalid/faculty', 'missing' => [],
    'contacts' => [['kind' => 'email', 'value' => $key . '@example.invalid', 'source' => 'https://example.invalid/faculty', 'observedAt' => $now]],
    'publications' => [['id' => 'W1', 'title' => 'Solar energy', 'url' => 'https://openalex.org/W1', 'year' => 2025, 'source' => 'openalex']], 'sources' => []];
$analysis = ['summary' => 'Solar research', 'publicationId' => 'W1', 'service' => 'editing', 'reason' => 'Possible fit', 'weakEvidence' => false, 'identityMismatch' => false, 'interestConfirmed' => false];
function check($condition, $label) { if (!$condition) throw new RuntimeException('FAIL ' . $label); echo 'PASS ' . $label . PHP_EOL; }
Illuminate\Support\Facades\DB::beginTransaction();
try {
    $input = ['key' => $key, 'candidate' => $profile, 'analysis' => $analysis, 'qualification' => ['score' => 4, 'qualified' => true, 'canDraft' => true, 'reasons' => []]];
    $saved = $service->saveProfile($input);
    check($saved['eligible'], 'candidate saved with eligibility');
    $publisher = new App\Services\MacwillEventPublisher;
    $lead = Illuminate\Support\Facades\DB::table('leads')->where('id', $saved['leadId'])->first();
    $publisher->publishLeadEligible($lead, $key . '-event');
    $publisher->publishLeadEligible($lead, $key . '-event');
    check(Illuminate\Support\Facades\DB::table('agent_event_outbox')->where('event_id', $key . '-event')->count() === 1, 'CRM event is durably queued once without network delivery');
    check($service->saveProfile($input)['leadId'] === $saved['leadId'], 'repeated profile returns one lead');
    $draftInput = ['key' => $key, 'leadId' => $saved['leadId'], 'draft' => ['recipient' => $key . '@example.invalid', 'channel' => 'email', 'language' => 'en', 'subject' => 'Solar research', 'body' => 'May we help? https://openalex.org/W1', 'citedPublicationIds' => ['W1']], 'evidence' => $profile, 'analysis' => $analysis];
    $draft = $service->saveDraft($draftInput);
    check($draft['status'] === 'pending', 'draft saved without approval');
    $controller = new App\Http\Controllers\AgentReviewController;
    $request = Illuminate\Http\Request::create('/agent-review/drafts/' . $key);
    $request->setUserResolver(function () { return new Illuminate\Auth\GenericUser(['id' => 'local-test']); });
    $page = $controller->show($request, $key)->render();
    check(strpos($page, 'Solar research') !== false && strpos($page, 'Approve this version') !== false, 'review screen renders the actual persisted draft');
    check(strpos($page, 'Record opt-out') !== false, 'draft screen offers a manual opt-out control');
    check(strpos($page, 'name="_token"') !== false, 'review forms include CSRF fields');
    $request->setUserResolver(function () { return new Illuminate\Auth\GenericUser(['id' => 'unauthorized-reviewer']); });
    try { $controller->show($request, $key); throw new RuntimeException('Unauthorized review was allowed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 403, 'review screen enforces reviewer allowlist'); }
    $send = ['key' => $key, 'version' => 1, 'contentHash' => $draft['contentHash']];
    check($service->send($send)['state'] === 'blocked', 'unapproved message blocked');
    $service->review($key, ['action' => 'approve', 'version' => 1], 'local-test');
    $service->review($key, ['action' => 'edit', 'version' => 1, 'subject' => 'Edited subject', 'body' => 'Reviewed version'], 'local-test');
    check($service->draft($key)['status'] === 'pending', 'edit invalidates approval');
    check($service->send($send)['state'] === 'blocked', 'stale version cannot send');
    $service->review($key, ['action' => 'approve', 'version' => 2], 'local-test');
    $draft = $service->draft($key);
    $send = ['key' => $key, 'version' => 2, 'contentHash' => $draft['contentHash']];
    config(['macwill.daily_send_cap' => 0]);
    $deferred = $service->send($send);
    check($deferred['reason'] === 'daily_cap' && isset($deferred['retryAt']) && Carbon\Carbon::parse($deferred['retryAt'])->isFuture(), 'daily cap supplies a future retry time without claiming delivery');
    check(!Illuminate\Support\Facades\DB::table('agent_claims')->where('idempotency_key', 'workflow:' . $key)->exists(), 'time-gated send has no mail claim');
    config(['macwill.daily_send_cap' => 20]);
    $result = $service->send($send);
    check($result['state'] === 'test_sent', 'local test transport accepts approved version');
    $service->send($send);
    $actions = new App\Services\MacwillReviewActions;
    $followupRequest = ['requestId' => 'same-staff-action', 'dueAt' => now('UTC')->addDays(3)->toIso8601String(), 'note' => 'Staff selected follow-up date'];
    try { $actions->requestFollowup($key, $followupRequest, 'unauthorized-reviewer', $publisher); throw new RuntimeException('Unauthorized follow-up allowed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 403, 'follow-up scheduling enforces reviewer identity'); }
    $scheduled = $actions->requestFollowup($key, $followupRequest, 'local-test', $publisher);
    $actions->requestFollowup($key, $followupRequest, 'local-test', $publisher);
    $queued = Illuminate\Support\Facades\DB::table('agent_event_outbox')->where('event_id', $scheduled['eventId'])->first();
    check($queued->path === '/events/followup' && json_decode($queued->payload, true)['parentKey'] === $key, 'follow-up request is durably linked to accepted parent');
    check(Illuminate\Support\Facades\DB::table('agent_review_audit')->where('entity_key', $scheduled['eventId'])->count() === 1, 'replayed follow-up request has one staff audit entry');
    check($service->followupContext($key)['evidence']['identityKey'] === $key, 'follow-up reuses saved evidence rather than inventing new research');
    $request->setUserResolver(function () { return new Illuminate\Auth\GenericUser(['id' => 'local-test']); });
    check(strpos($controller->show($request, $key)->render(), 'Request follow-up draft') !== false, 'sent draft offers staff-scheduled follow-up with fresh approval');
    check(Illuminate\Support\Facades\DB::table('agent_test_messages')->where('draft_key', $key)->count() === 1, 'replayed claim produces one message');
    check(strpos(Illuminate\Support\Facades\DB::table('agent_test_messages')->where('draft_key', $key)->value('mime'), 'Reviewed version') !== false, 'transport received exact edited body');
    $reply = $service->recordReply(['messageId' => '<reply-' . $key . '@example.invalid>', 'inReplyTo' => [$result['messageId']], 'from' => $key . '@example.invalid', 'subject' => 'Re: Solar research', 'text' => 'Please UNSUBSCRIBE', 'receivedAt' => $now]);
    check($reply['leadId'] === $saved['leadId'], 'reply linked by outbound message id');
    try { $actions->requestFollowup($key, array_replace($followupRequest, ['requestId' => 'after-reply']), 'local-test', $publisher); throw new RuntimeException('Follow-up after reply allowed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 409, 'reply blocks new follow-up requests'); }
    check(Illuminate\Support\Facades\DB::table('agent_contact_controls')->where('lead_id', $saved['leadId'])->value('opted_out') == 1, 'opt-out blocks future outreach');
    $followup = $draftInput; $followup['key'] .= '-followup'; $followup['purpose'] = 'followup'; $followup['dueAt'] = $now;
    try { $service->saveDraft($followup); throw new RuntimeException('Opted-out follow-up was allowed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 409, 'follow-up refused after opt-out'); }
    $uncertain = $service->recordReply(['messageId' => '<unmatched-' . $key . '@example.invalid>', 'inReplyTo' => [], 'from' => 'unknown@example.invalid', 'subject' => 'Hello', 'text' => 'Hello', 'receivedAt' => $now]);
    check($uncertain['leadId'] === null, 'ambiguous reply held for staff without guessed association');
    $actions = new App\Services\MacwillReviewActions;
    $replyHash = hash('sha256', '<unmatched-' . $key . '@example.invalid>');
    try { $actions->resolveReply($replyHash, ['action' => 'link', 'leadId' => $saved['leadId'], 'note' => 'Verified separately'], 'unauthorized-reviewer'); throw new RuntimeException('Unauthorized resolution allowed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 403, 'reply resolution enforces reviewer identity'); }
    $actions->resolveReply($replyHash, ['action' => 'link', 'leadId' => $saved['leadId'], 'note' => 'Identity verified by staff', 'optOut' => true], 'local-test');
    check(Illuminate\Support\Facades\DB::table('agent_replies')->where('message_hash', $replyHash)->value('kind') === 'opt_out', 'staff can resolve unmatched reply with explicit opt-out');
    check(Illuminate\Support\Facades\DB::table('agent_review_audit')->where('entity_key', $replyHash)->where('actor', 'local-test')->count() === 1, 'manual reply resolution has one attributed audit entry');
    try { $actions->resolveReply($replyHash, ['action' => 'dismiss', 'note' => 'Repeat resolution'], 'local-test'); throw new RuntimeException('Closed reply changed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 409, 'resolved reply cannot be relinked or dismissed'); }
    $actions->optOut($saved['leadId'], 'Explicit request received by sales', 'local-test');
    check(Illuminate\Support\Facades\DB::table('agent_review_audit')->where('entity_type', 'contact')->where('entity_key', $saved['leadId'])->count() === 1, 'manual opt-out records actor and reason');
    $staffLeadId = Illuminate\Support\Facades\DB::table('leads')->insertGetId(['name' => 'Staff added ' . $key, 'email' => $key . '-staff@example.invalid',
        'country' => 'AE', 'lead_status' => 'General Comments', 'created_at' => now(), 'updated_at' => now()]);
    try { $actions->requestResearch($staffLeadId, 'Added by sales', 'unauthorized-reviewer', $publisher); throw new RuntimeException('Unauthorized research request allowed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 403, 'research request enforces reviewer identity'); }
    $event = $actions->requestResearch($staffLeadId, 'Added by sales', 'local-test', $publisher);
    check($event['eventId'] === 'lead-' . $staffLeadId . '-introduction', 'staff-added lead produces one deterministic introduction event');
    $actions->requestResearch($staffLeadId, 'Repeated request', 'local-test', $publisher);
    check(Illuminate\Support\Facades\DB::table('agent_event_outbox')->where('event_id', $event['eventId'])->count() === 1, 'repeated research request cannot open a second introduction');
    check(Illuminate\Support\Facades\DB::table('agent_review_audit')->where('entity_type', 'lead')->where('entity_key', $staffLeadId)->where('actor', 'local-test')->count() === 2, 'each staff research request is attributed');
    try { $actions->requestResearch($saved['leadId'], 'Second introduction', 'local-test', $publisher); throw new RuntimeException('Second introduction was allowed'); }
    catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { check($e->getStatusCode() === 409, 'lead with an existing introduction is refused'); }
    $service->recordReply(['messageId' => '<desk-' . $key . '@example.invalid>', 'inReplyTo' => [], 'from' => 'desk@example.invalid', 'subject' => 'Desk', 'text' => 'Hello', 'receivedAt' => $now]);
    $deskRequest = Illuminate\Http\Request::create('/agent-review');
    $deskRequest->setUserResolver(function () { return new Illuminate\Auth\GenericUser(['id' => 'local-test']); });
    $desk = $controller->index($deskRequest)->render();
    check(strpos($desk, 'Resolve this message') !== false, 'review desk renders the unmatched reply resolution form');
    check(strpos($desk, 'Research a CRM lead') !== false && strpos($desk, '/agent-review/research') !== false, 'review desk renders staff intake posting to the research route');
    echo 'ALL WORKFLOW CRM CHECKS PASSED' . PHP_EOL;
} finally { Illuminate\Support\Facades\DB::rollBack(); }
