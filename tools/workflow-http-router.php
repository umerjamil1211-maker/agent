<?php
// Isolated integration-test router. Never install into the CRM or use as its public router.
$token = getenv('MACWILL_CONTRACT_TOKEN');
$run = getenv('MACWILL_CONTRACT_RUN');
if (PHP_SAPI !== 'cli-server' || !preg_match('/^http-test-[a-f0-9]{32}$/', (string) $run) ||
    strlen((string) $token) < 32 || ($_SERVER['REMOTE_ADDR'] ?? '') !== '127.0.0.1' ||
    !hash_equals($token, $_SERVER['HTTP_X_CONTRACT_TOKEN'] ?? '')) { http_response_code(403); exit; }
$crm = 'C:/wamp64/www/projects/publication-crm/crm';
require $crm . '/vendor/autoload.php';
$app = require $crm . '/bootstrap/app.php';
$request = Illuminate\Http\Request::capture();
$app->instance('request', $request);
$kernel = $app->make(Illuminate\Contracts\Http\Kernel::class);
$kernel->bootstrap();
if (!in_array(app()->environment(), ['local', 'testing'])) { http_response_code(403); exit; }
// Process-local overrides: the real CRM config/environment is never changed.
config(['macwill.mail_mode' => 'test', 'macwill.reviewer_ids' => ['local-http-test'], 'macwill.allowed_sender_ids' => [], 'macwill.daily_send_cap' => 200]);
// This suite tests workflow limits, not HTTP quotas. Never consume the real CRM's
// shared localhost throttle cache, especially when the fixture advances its clock.
$app->instance(Illuminate\Cache\RateLimiter::class, new Illuminate\Cache\RateLimiter(
    new Illuminate\Cache\Repository(new Illuminate\Cache\ArrayStore)
));
$path = $request->getPathInfo();
$followupKey = 'followup-' . hash('sha256', $run . ':fixture-followup');
if (isset($_SERVER['HTTP_X_CONTRACT_NOW'])) \Carbon\Carbon::setTestNow(\Carbon\Carbon::parse($_SERVER['HTTP_X_CONTRACT_NOW']));
use Illuminate\Support\Facades\DB;
$service = new App\Services\MacwillWorkflow;
try {
    $result = null;
    if ($path === '/__contract/ready') $result = ['ready' => true];
    elseif ($path === '/__contract/seed') {
        $leadId = DB::table('leads')->insertGetId(['name' => $run, 'email' => $run . '@example.invalid', 'country' => 'AE',
            'lead_status' => 'General Comments', 'created_at' => now(), 'updated_at' => now()]);
        $result = ['leadId' => (string) $leadId];
    } elseif ($path === '/__contract/review') {
        $target = $request->input('key', $run); abort_unless(in_array($target, [$run, $followupKey], true), 403);
        $result = $service->review($target, $request->json()->all(), 'local-http-test');
    } elseif ($path === '/__contract/followup') {
        $event = (new App\Services\MacwillReviewActions)->requestFollowup($run,
            ['requestId' => 'fixture-followup', 'dueAt' => $request->input('dueAt'), 'note' => 'Integration test schedule'],
            'local-http-test', new App\Services\MacwillEventPublisher);
        $result = json_decode(DB::table('agent_event_outbox')->where('event_id', $event['eventId'])->value('payload'), true);
    } elseif ($path === '/__contract/inspect') {
        $leadId = DB::table('leads')->where('name', $run)->value('id');
        $result = ['messages' => DB::table('agent_test_messages')->whereIn('draft_key', [$run, $followupKey])->count(),
            'claims' => DB::table('agent_claims')->whereIn('idempotency_key', ['workflow:' . $run, 'workflow:' . $followupKey])->count(),
            'mime' => DB::table('agent_test_messages')->where('draft_key', $run)->value('mime'),
            'control' => DB::table('agent_contact_controls')->where('lead_id', $leadId)->first(),
            'handoffs' => DB::table('lead_status_histories')->where('lead_id', $leadId)->count(),
            'followupStatus' => DB::table('agent_drafts')->where('draft_key', $followupKey)->value('status')];
    } elseif ($path === '/__contract/cleanup') {
        DB::transaction(function () use ($run, $followupKey) {
            $ids = DB::table('leads')->where('name', $run)->where('email', $run . '@example.invalid')->pluck('id');
            $keys = [$run, $followupKey];
            DB::table('agent_event_outbox')->where('event_id', $followupKey)->delete();
            DB::table('agent_review_audit')->where('entity_key', $followupKey)->delete();
            // Restore only the quota reservation made by this fixture's test sends.
            $count = DB::table('agent_claims')->whereIn('idempotency_key', array_map(function ($key) { return 'workflow:' . $key; }, $keys))->count();
            if ($count) DB::table('agent_send_limits')->where('bucket', 'all:' . gmdate('Y-m-d'))->decrement('attempts', $count);
            foreach (['agent_test_messages', 'agent_draft_audit', 'agent_drafts'] as $table) DB::table($table)->whereIn('draft_key', $keys)->delete();
            foreach (['agent_claims', 'agent_replies', 'agent_contact_controls', 'agent_profiles', 'lead_status_histories'] as $table) DB::table($table)->whereIn('lead_id', $ids)->delete();
            DB::table('leads')->whereIn('id', $ids)->where('name', $run)->delete();
        });
        $result = ['cleaned' => true];
    } elseif (strpos($path, '/api/agent/workflow/') !== 0) { http_response_code(404); exit; }
    if ($result !== null) { header('Content-Type: application/json'); echo json_encode($result, JSON_THROW_ON_ERROR); exit; }
    $response = $kernel->handle($request);
    $response->send(); $kernel->terminate($request, $response);
} catch (Throwable $error) {
    http_response_code($error instanceof Symfony\Component\HttpKernel\Exception\HttpExceptionInterface ? $error->getStatusCode() : 500);
    header('Content-Type: application/json'); echo json_encode(['error' => get_class($error)]);
}
