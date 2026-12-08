<?php
// Local-only contract checks. Network traffic is replaced at the Guzzle boundary.
$crm = $argv[1] ?? 'C:/wamp64/www/projects/publication-crm/crm';
require $crm . '/vendor/autoload.php';
spl_autoload_register(function ($class) {
    if (strpos($class, 'App\\') !== 0) return;
    $path = __DIR__ . '/../crm-contract/app/' . str_replace('\\', '/', substr($class, 4)) . '.php';
    if (is_file($path)) require $path;
}, true, true);
$app = require $crm . '/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
// This suite mutates the CRM database, so it refuses to run anywhere but the local
// development installation.
if (!in_array(app()->environment(), ['local', 'testing'])
    || !in_array((string) config('database.connections.mysql.host'), ['127.0.0.1', 'localhost', '::1'], true)) {
    throw new RuntimeException('Local/test CRM only');
}

use App\Services\LinkedInMapper;
use GuzzleHttp\Client;
use GuzzleHttp\Handler\MockHandler;
use GuzzleHttp\HandlerStack;
use GuzzleHttp\Middleware;
use GuzzleHttp\Psr7\Response;
    
$failures = 0; $passes = 0;
function liCheck($condition, string $label): void {
    if (!$condition) throw new RuntimeException($label);
}
function liTest(string $label, callable $test): void {
    global $failures, $passes;
    try { $test(); ++$passes; echo 'PASS ' . $label . PHP_EOL; }
    catch (Throwable $e) { ++$failures; echo 'FAIL ' . $label . ': ' . $e->getMessage() . PHP_EOL; }
}
function liForm(): array {
    $fields = [91 => 'EMAIL', 7 => 'LAST_NAME', 31 => 'FIRST_NAME', 42 => 'WORK_EMAIL',
        6 => 'WORK_PHONE_NUMBER', 8 => 'PHONE_NUMBER', 12 => 'JOB_TITLE', 15 => 'COUNTRY',
        17 => 'COMPANY_NAME', 18 => 'LINKEDIN_PROFILE_LINK', 19 => 'GENDER'];
    $questions = [];
    foreach ($fields as $id => $field) $questions[] = ['questionId' => $id, 'name' => 'ignored-label',
        'question' => ['localized' => ['en_US' => 'Do not infer from this label']], 'predefinedField' => $field,
        'responseEditable' => true, 'responseRequired' => false, 'questionDetails' => ['textQuestionDetails' => ['maxResponseLength' => 300]]];
    $questions[] = ['questionId' => 22, 'name' => 'custom', 'question' => ['localized' => ['en_US' => 'Topic']],
        'questionDetails' => ['multipleChoiceQuestionDetails' => ['options' => [['id' => 1, 'text' => ['localized' => ['en_US' => 'Research']]]]]]];
    return ['id' => 3162, 'versionId' => 1, 'owner' => ['organization' => 'urn:li:organization:123'],
        'creationLocale' => ['language' => 'en', 'country' => 'US'], 'name' => 'Fixture event',
        'content' => ['headline' => ['localized' => ['en_US' => 'Event']], 'questions' => $questions,
            'legalInfo' => ['consents' => [['id' => 4, 'consent' => ['localized' => ['en_US' => 'Send event details only.']], 'checkRequired' => true]]]]];
}
function liResponse(array $values = [], string $id = 'fixture-response-1'): array {
    $values = $values + [31 => 'Ada', 7 => 'Fixture', 42 => 'ada-work@example.invalid', 91 => 'ada@example.invalid',
        6 => '+1 (202) 555-0101', 8 => '+1 (202) 555-0102', 12 => 'Researcher', 15 => 'AE',
        17 => 'Example Institute', 18 => 'https://www.linkedin.com/in/example-fixture', 19 => 'excluded'];
    $answers = [];
    foreach ($values as $questionId => $value) $answers[] = ['questionId' => $questionId, 'answerDetails' => ['textQuestionAnswer' => ['answer' => $value]]];
    $answers[] = ['questionId' => 22, 'answerDetails' => ['multipleChoiceAnswer' => ['options' => [1]]]];
    return ['id' => $id, 'owner' => ['organization' => 'urn:li:organization:123'],
        'leadType' => 'EVENT', 'versionedLeadGenFormUrn' => 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,1)',
        'testLead' => false, 'submittedAt' => 1796688000000,
        'formResponse' => ['answers' => $answers, 'consentResponses' => [['consentId' => 4, 'accepted' => true]]]];
}
function liMapper(): LinkedInMapper {
    liCheck(class_exists(LinkedInMapper::class), 'exact-version LinkedIn mapper is not implemented');
    return new LinkedInMapper;
}

liTest('question IDs map work contacts before personal contacts without using array positions', function () {
    $mapped = liMapper()->map(liForm(), liResponse());
    liCheck($mapped['reason'] === null, 'valid exact-version response was held');
    liCheck($mapped['fields'] === ['name' => 'Ada Fixture', 'email' => 'ada-work@example.invalid', 'phone' => '+12025550101',
        'job_title' => 'Researcher', 'country' => 'AE', 'medium' => 'LinkedIn Lead Gen Forms',
        'lead_status' => 'General Comments', 'lead_date' => '2026-12-08'], 'incorrect CRM field mapping');
});
liTest('restricted provenance retains custom choices and exact consent wording but excludes demographics', function () {
    $mapped = liMapper()->map(liForm(), liResponse());
    $json = json_encode($mapped['provenance']);
    liCheck(strpos($json, 'Send event details only.') !== false && strpos($json, 'Example Institute') !== false && strpos($json, 'Research') !== false, 'provenance was lost');
    liCheck(strpos($json, 'excluded') === false && strpos($json, 'GENDER') === false, 'unnecessary demographics retained');
    liCheck(!isset($mapped['fields']['language']) && !isset($mapped['fields']['consent']), 'mapping invented consent or language');
});
liTest('different form version and owner are held without guessed mapping', function () {
    $form = liForm(); $form['versionId'] = 2;
    liCheck(liMapper()->map($form, liResponse())['reason'] === 'snapshot_mismatch', 'historical version guessed');
    $form = liForm(); $form['owner']['organization'] = 'urn:li:organization:999';
    liCheck(liMapper()->map($form, liResponse())['reason'] === 'snapshot_mismatch', 'wrong organization mapped');
});
liTest('invalid work email falls back to valid personal email and invalid ISO country stays unset', function () {
    $mapped = liMapper()->map(liForm(), liResponse([42 => 'invalid', 15 => 'ZZ']));
    liCheck($mapped['fields']['email'] === 'ada@example.invalid' && $mapped['fields']['country'] === null, 'fallback/country validation broken');
});
liTest('values wider than the real CRM columns are held instead of truncated', function () {
    $mapped = liMapper()->map(liForm(), liResponse([42 => str_repeat('a', 95) . '@example.invalid', 12 => str_repeat('x', 256)]));
    liCheck($mapped['fields']['email'] === 'ada@example.invalid', 'an over-long work email was accepted');
    liCheck($mapped['reason'] === 'field_too_long', 'an over-long job title was accepted');
});

liTest('missing contact and duplicate answer IDs cannot auto-create', function () {
    liCheck(liMapper()->map(liForm(), liResponse([42 => '', 91 => '', 6 => '', 8 => '']))['reason'] === 'incomplete_identity', 'contactless response accepted');
    $response = liResponse(); $response['formResponse']['answers'][] = $response['formResponse']['answers'][0];
    liCheck(liMapper()->map(liForm(), $response)['reason'] === 'ambiguous_answers', 'duplicate answer IDs accepted');
});

// ---------------------------------------------------------------------------
// Transport, OAuth state and installed defaults. No database rows are touched.
// ---------------------------------------------------------------------------
function liConfig(array $overrides = []): void {
    config(['macwill.reviewer_ids' => ['local-test'], 'macwill.linkedin' => array_replace([
        'enabled' => true, 'test_only' => true, 'client_id' => 'fixture-client',
        'client_secret' => 'fixture-secret',
        'redirect_uri' => 'https://crm.example.invalid/agent-review/linkedin/callback',
        'version' => '202611'], $overrides)]);
}
function liClient(array $responses, &$history = null): App\Services\LinkedInClient {
    liCheck(class_exists(App\Services\LinkedInClient::class), 'bounded LinkedIn transport is not implemented');
    $stack = HandlerStack::create(new MockHandler($responses));
    if ($history !== null) $stack->push(Middleware::history($history));
    return new App\Services\LinkedInClient(new Client(['handler' => $stack]));
}
function liFailure(callable $call, string $reason): App\Services\LinkedInFailure {
    try { $call(); } catch (App\Services\LinkedInFailure $e) {
        liCheck($e->reason === $reason, 'expected ' . $reason . ' but got ' . $e->reason);
        liCheck($e->getPrevious() === null && strpos($e->getMessage(), 'PRIVATE') === false
            && strpos($e->getMessage(), 'fixture-token') === false, 'failure leaked upstream context');
        return $e;
    }
    throw new RuntimeException('unsafe request unexpectedly succeeded');
}
function liStatus(callable $call): int {
    try { $call(); } catch (Symfony\Component\HttpKernel\Exception\HttpException $e) { return $e->getStatusCode(); }
    throw new RuntimeException('expected an HTTP failure');
}
function liSession(): Illuminate\Session\Store {
    $session = new Illuminate\Session\Store('macwill-linkedin-test', new Illuminate\Session\CacheBasedSessionHandler(
        new Illuminate\Cache\Repository(new Illuminate\Cache\ArrayStore), 120));
    $session->start();
    return $session;
}

liTest('installed defaults keep live LinkedIn synchronization disabled, test-only and credential-free', function () {
    liCheck(config('macwill.linkedin.enabled') === false, 'the connector is enabled by default');
    liCheck(config('macwill.linkedin.test_only') === true, 'the connector is not test-only by default');
    liCheck(config('macwill.linkedin.version') === '202611', 'the API version is not pinned');
    liCheck(in_array(config('macwill.linkedin.client_secret'), ['', null], true), 'a credential is shipped in configuration');
    liCheck(in_array(config('macwill.linkedin.client_id'), ['', null], true), 'a client id is shipped in configuration');
});

liTest('disabled or incomplete configuration cannot issue network requests', function () {
    $history = [];
    $client = liClient([], $history);
    liConfig(['enabled' => false]);
    liFailure(function () use ($client) { $client->forms('fixture-token', 'urn:li:organization:123', 0); }, 'not_configured');
    liFailure(function () use ($client) { $client->authorizationUrl('one-use-state'); }, 'not_configured');
    liConfig(['client_secret' => '']);
    liFailure(function () use ($client) { $client->exchange('fixture-code'); }, 'not_configured');
    liConfig(['redirect_uri' => 'http://crm.example.invalid/agent-review/linkedin/callback']);
    liFailure(function () use ($client) { $client->exchange('fixture-code'); }, 'not_configured');
    liCheck(count($history) === 0, 'a misconfigured connector performed I/O');
});

liTest('response collection uses the official host, exact source filters and bounded transport', function () {
    $history = []; liConfig();
    $client = liClient([new Response(200, [], '{"elements":[],"paging":{"start":200,"count":100,"total":250}}')], $history);
    $source = (object) ['organization_urn' => 'urn:li:organization:123', 'lead_type' => 'EVENT',
        'form_urn' => 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,1)', 'test_only' => true,
        'window_start_ms' => 1796601600000, 'window_end_ms' => 1796688000000, 'page_start' => 200];
    $page = $client->responses('fixture-token', $source);
    $request = $history[0]['request']; $options = $history[0]['options'];
    parse_str($request->getUri()->getQuery(), $query);
    liCheck($request->getUri()->getScheme() === 'https' && $request->getUri()->getHost() === 'api.linkedin.com'
        && $request->getUri()->getPath() === '/rest/leadFormResponses', 'unofficial destination');
    liCheck($request->getHeaderLine('Linkedin-Version') === '202611'
        && $request->getHeaderLine('X-Restli-Protocol-Version') === '2.0.0'
        && $request->getHeaderLine('Authorization') === 'Bearer fixture-token', 'API headers are incorrect');
    liCheck($query['q'] === 'owner' && $query['owner'] === '(organization:urn:li:organization:123)'
        && $query['leadType'] === '(leadType:EVENT)' && $query['versionedLeadGenFormUrn'] === $source->form_urn
        && $query['submittedAtTimeRange'] === '(start:1796601600000,end:1796688000000)'
        && $query['start'] === '200' && $query['count'] === '100'
        && $query['limitedToTestLeads'] === 'true', 'wrong source, window, page or test-lead query');
    liCheck($options['verify'] === true && $options['allow_redirects'] === false
        && $options['timeout'] === 20 && ($options['stream'] ?? false) === true, 'transport bounds are missing');
    liCheck($page['elements'] === [] && $page['paging']['total'] === 250, 'the page body was not decoded');
});

liTest('form discovery requests only the organization owner page', function () {
    $history = []; liConfig();
    $client = liClient([new Response(200, [], '{"elements":[{"id":3162}],"paging":{"start":0,"count":100,"total":1}}')], $history);
    $client->forms('fixture-token', 'urn:li:organization:123', 0);
    $request = $history[0]['request']; parse_str($request->getUri()->getQuery(), $query);
    liCheck($request->getUri()->getHost() === 'api.linkedin.com' && $request->getUri()->getPath() === '/rest/leadForms'
        && $query['q'] === 'owner' && $query['owner'] === '(organization:urn:li:organization:123)'
        && $query['start'] === '0' && $query['count'] === '100', 'form discovery query is incorrect');
});

liTest('authorization-code exchange uses official endpoints, the exact callback and the required scope', function () {
    $history = []; liConfig();
    $client = liClient([new Response(200, [], '{"access_token":"fixture-token","expires_in":3600,"scope":"r_marketing_leadgen_automation"}')], $history);
    $url = $client->authorizationUrl('one-use-state'); parse_str((string) parse_url($url, PHP_URL_QUERY), $query);
    liCheck(parse_url($url, PHP_URL_SCHEME) === 'https' && parse_url($url, PHP_URL_HOST) === 'www.linkedin.com'
        && parse_url($url, PHP_URL_PATH) === '/oauth/v2/authorization', 'unofficial authorization endpoint');
    liCheck($query['response_type'] === 'code' && $query['client_id'] === 'fixture-client'
        && $query['redirect_uri'] === 'https://crm.example.invalid/agent-review/linkedin/callback'
        && $query['state'] === 'one-use-state' && $query['scope'] === 'r_marketing_leadgen_automation', 'authorization parameters are incorrect');
    $token = $client->exchange('fixture-code');
    $request = $history[0]['request']; parse_str((string) $request->getBody(), $body);
    liCheck($request->getUri()->getHost() === 'www.linkedin.com' && $request->getUri()->getPath() === '/oauth/v2/accessToken'
        && $body['grant_type'] === 'authorization_code' && $body['code'] === 'fixture-code'
        && $body['client_id'] === 'fixture-client' && $body['client_secret'] === 'fixture-secret'
        && $body['redirect_uri'] === 'https://crm.example.invalid/agent-review/linkedin/callback', 'token exchange contract is incorrect');
    liCheck($token['access_token'] === 'fixture-token' && $token['expires_in'] === 3600, 'the token response was not returned');
});

liTest('upstream failures are classified without leaking bodies or tokens', function () {
    liConfig();
    $client = liClient([
        new Response(401, [], 'PRIVATE-BODY'), new Response(403, [], 'PRIVATE-BODY'),
        new Response(429, ['Retry-After' => '120'], 'PRIVATE-BODY'), new Response(500, [], 'PRIVATE-BODY'),
        new Response(302, ['Location' => 'https://example.invalid'], 'PRIVATE-BODY'),
        new Response(200, [], str_repeat('x', 6000000)),
    ]);
    foreach (['reconnect_required', 'reconnect_required', 'rate_limited', 'upstream_unavailable', 'unexpected_status'] as $reason) {
        $failure = liFailure(function () use ($client) { $client->forms('fixture-token', 'urn:li:organization:123', 0); }, $reason);
        if ($reason === 'rate_limited') liCheck($failure->retryAfter === 120, 'a valid Retry-After was ignored');
    }
    liFailure(function () use ($client) { $client->forms('fixture-token', 'urn:li:organization:123', 0); }, 'response_too_large');
});

liTest('timeouts and invalid Retry-After values are classified safely', function () {
    liConfig();
    $timeout = new App\Services\LinkedInClient(new Client(['handler' => function () {
        throw new GuzzleHttp\Exception\ConnectException('PRIVATE-BODY',
            new GuzzleHttp\Psr7\Request('GET', 'https://api.linkedin.com/rest/leadForms'));
    }]));
    liFailure(function () use ($timeout) { $timeout->forms('fixture-token', 'urn:li:organization:123', 0); }, 'timeout');
    $client = liClient([new Response(429, ['Retry-After' => 'soon'], 'PRIVATE-BODY')]);
    $failure = liFailure(function () use ($client) { $client->forms('fixture-token', 'urn:li:organization:123', 0); }, 'rate_limited');
    liCheck($failure->retryAfter === null, 'an invalid Retry-After was trusted');
});

liTest('OAuth state is random, reviewer-bound, single use and expires within ten minutes', function () {
    liConfig();
    liCheck(class_exists(App\Services\LinkedInOAuth::class), 'the OAuth service is not implemented');
    $oauth = new App\Services\LinkedInOAuth;
    $session = liSession();
    $state = $oauth->begin($session, 'local-test');
    liCheck(preg_match('/^[a-f0-9]{32,128}$/', $state) === 1, 'state is not random hex');
    liCheck($oauth->begin(liSession(), 'local-test') !== $state, 'state is predictable');
    liCheck(liStatus(function () use ($oauth, $session, $state) { $oauth->consume($session, $state, 'other-reviewer'); }) === 403, 'state is not bound to the initiating reviewer');
    liCheck(liStatus(function () use ($oauth, $session) { $oauth->consume($session, 'not-the-state', 'local-test'); }) === 422, 'an unknown state was accepted');
    $oauth->consume($session, $state, 'local-test');
    liCheck(liStatus(function () use ($oauth, $session, $state) { $oauth->consume($session, $state, 'local-test'); }) === 422, 'state was replayable');
    $expiring = liSession(); $stale = $oauth->begin($expiring, 'local-test');
    Carbon\Carbon::setTestNow(Carbon\Carbon::now()->addMinutes(11));
    try {
        liCheck(liStatus(function () use ($oauth, $expiring, $stale) { $oauth->consume($expiring, $stale, 'local-test'); }) === 422, 'an expired state was accepted');
    } finally { Carbon\Carbon::setTestNow(); }
});

// ---------------------------------------------------------------------------
// Durable persistence, import and synchronization. Real MySQL, rolled back.
// ---------------------------------------------------------------------------
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;

function liTables(): void {
    foreach (['agent_linkedin_connection', 'agent_linkedin_sources', 'agent_linkedin_forms', 'agent_linkedin_submissions'] as $table) {
        liCheck(Illuminate\Support\Facades\Schema::hasTable($table), 'missing table ' . $table . '; apply the LinkedIn migration');
    }
}
/**
 * Every scenario runs against a clean fixture. The surrounding transaction rolls the
 * whole suite back, so the real CRM rows are never changed.
 */
function liReset(): void {
    $leadIds = DB::table('leads')->where('email', 'ada-work@example.invalid')->pluck('id');
    DB::table('agent_contact_controls')->whereIn('lead_id', $leadIds)->delete();
    DB::table('lead_status_histories')->whereIn('lead_id', $leadIds)->delete();
    DB::table('leads')->whereIn('id', $leadIds)->delete();
    foreach (['agent_linkedin_submissions', 'agent_linkedin_sources', 'agent_linkedin_forms', 'agent_linkedin_connection'] as $table) {
        DB::table($table)->delete();
    }
    DB::table('agent_review_audit')->whereIn('entity_type', ['linkedin_connection', 'linkedin_source', 'linkedin_submission'])->delete();
}
function liHandler(array &$queues, &$history = null, &$after = null): callable {
    return function ($request, $options) use (&$queues, &$history, &$after) {
        if ($history !== null) $history[] = ['request' => $request, 'options' => $options];
        $path = $request->getUri()->getPath();
        if (!isset($queues[$path]) || !count($queues[$path])) throw new RuntimeException('unexpected request to ' . $path);
        $next = array_shift($queues[$path]);
        if ($next instanceof Throwable) throw $next;
        if ($after !== null) { $callback = $after; $after = null; $callback(); }
        return $next;
    };
}
function liFormsPage(array $forms): Response {
    return new Response(200, [], json_encode(['elements' => $forms, 'paging' => ['start' => 0, 'count' => 100, 'total' => count($forms)]]));
}
function liResponsesPage(array $elements, int $start = 0, int $count = 100, ?int $total = null): Response {
    $paging = ['start' => $start, 'count' => $count];
    if ($total !== null) $paging['total'] = $total;
    return new Response(200, [], json_encode(['elements' => $elements, 'paging' => $paging]));
}
function liSync(array &$queues, &$history = null, &$after = null): App\Services\LinkedInSync {
    foreach (['LinkedInSync', 'LinkedInImport', 'LinkedInOAuth'] as $service) {
        liCheck(class_exists('App\\Services\\' . $service), $service . ' is not implemented');
    }
    $client = new App\Services\LinkedInClient(new Client(['handler' => liHandler($queues, $history, $after)]));
    return new App\Services\LinkedInSync($client, new App\Services\LinkedInOAuth, new App\Services\LinkedInImport(new App\Services\LinkedInMapper));
}
function liSource(App\Services\LinkedInSync $sync, array $overrides = []): object {
    return $sync->selectSource(array_replace([
        'organizationUrn' => 'urn:li:organization:123', 'leadType' => 'EVENT',
        'formUrn' => 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,1)',
        'importStartAt' => gmdate('Y-m-d\TH:i:s\Z', time() - 86400), 'enabled' => true, 'testOnly' => false], $overrides), 'local-test');
}
function liReady(array &$queues, array $sourceOverrides = [], array $configOverrides = [], &$history = null, &$after = null): array {
    liTables(); liConfig($configOverrides); liReset();
    $oauth = new App\Services\LinkedInOAuth;
    $oauth->connect('local-test', ['access_token' => 'fixture-token', 'expires_in' => 3600, 'scope' => 'r_marketing_leadgen_automation']);
    $sync = liSync($queues, $history, $after);
    $queues['/rest/leadForms'] = [liFormsPage([liForm()])];
    $sync->discoverForms('urn:li:organization:123');
    return [$sync, liSource($sync, $sourceOverrides)];
}
function liSourceRow(int $id) { return DB::table('agent_linkedin_sources')->where('id', $id)->first(); }

DB::beginTransaction();
try {
liTest('the connected token is encrypted at rest, audited without secrets and invalidated by disconnect', function () {
    liTables(); liConfig();
    $before = (int) (DB::table('agent_linkedin_connection')->value('generation') ?? 0);
    $oauth = new App\Services\LinkedInOAuth;
    $oauth->connect('local-test', ['access_token' => 'fixture-token', 'expires_in' => 3600, 'scope' => 'r_marketing_leadgen_automation']);
    $row = DB::table('agent_linkedin_connection')->first();
    liCheck($row->status === 'connected' && (int) $row->generation === $before + 1, 'the connection was not recorded');
    liCheck($row->access_token !== 'fixture-token' && Crypt::decryptString($row->access_token) === 'fixture-token', 'the token is not encrypted at rest');
    liCheck($oauth->token() === 'fixture-token', 'the stored token is not usable');
    $audit = DB::table('agent_review_audit')->where('entity_type', 'linkedin_connection')->where('action', 'connect')->first();
    liCheck($audit !== null && $audit->actor === 'local-test' && strpos($audit->snapshot, 'fixture-token') === false, 'the connect audit is missing or leaked the token');
    $oauth->disconnect('local-test');
    liCheck($oauth->token() === null, 'a disconnected token is still usable');
    liCheck((int) DB::table('agent_linkedin_connection')->value('generation') === $before + 2, 'disconnect did not advance the connection generation');
    liCheck(DB::table('agent_review_audit')->where('entity_type', 'linkedin_connection')->where('action', 'disconnect')->count() === 1, 'disconnect was not audited');
});

liTest('an expired token cannot be used and asks for reconnection', function () {
    liTables(); liConfig();
    $oauth = new App\Services\LinkedInOAuth;
    $oauth->connect('local-test', ['access_token' => 'fixture-token', 'expires_in' => 60, 'scope' => 'r_marketing_leadgen_automation']);
    DB::table('agent_linkedin_connection')->update(['expires_at_ms' => time() * 1000 - 60000]);
    liCheck($oauth->token() === null, 'an expired token was returned');
    liCheck(DB::table('agent_linkedin_connection')->value('status') === 'reconnect_required', 'expiry did not request reconnection');
});

liTest('a valid submission creates exactly one CRM lead with LinkedIn provenance and no automation side effects', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    $result = $sync->tick();
    liCheck($result['ingested'] === 1 && $result['imported'] === 1, 'the submission was not ingested and imported');
    $submission = DB::table('agent_linkedin_submissions')->first();
    liCheck($submission->outcome === 'imported' && $submission->lead_id !== null, 'the submission was not imported');
    $lead = DB::table('leads')->where('id', $submission->lead_id)->first();
    liCheck($lead->name === 'Ada Fixture' && $lead->email === 'ada-work@example.invalid' && $lead->phone === '+12025550101'
        && $lead->job_title === 'Researcher' && $lead->country === 'AE' && $lead->medium === 'LinkedIn Lead Gen Forms'
        && $lead->lead_status === 'General Comments' && (string) $lead->lead_date === '2026-12-08'
        && $lead->occupation === null, 'the CRM lead columns are wrong');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 1, 'the lead was created more than once');
    liCheck(strpos($submission->restricted_payload, 'ada-work@example.invalid') === false, 'restricted answers are stored in clear text');
    $provenance = json_decode(Crypt::decryptString($submission->restricted_payload), true);
    liCheck(strpos(json_encode($provenance), 'Send event details only.') !== false, 'the consent evidence was not preserved');
    liCheck(DB::table('agent_event_outbox')->count() === 0 && DB::table('agent_profiles')->count() === 0
        && DB::table('agent_drafts')->count() === 0, 'import started automation, research or outreach');
});

liTest('a test lead stays in the inbox and can never become a business lead', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => true]);
    $element = liResponse(); $element['testLead'] = true;
    $queues['/rest/leadFormResponses'][] = liResponsesPage([$element], 0, 100, 1);
    $sync->tick();
    $submission = DB::table('agent_linkedin_submissions')->first();
    liCheck($submission->outcome === 'test_only' && $submission->lead_id === null, 'a test lead was importable');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 0, 'a test lead created a CRM lead');
});

liTest('replaying a page, or reconnecting and replaying it, cannot duplicate a submission or a lead', function () {
    $queues = []; $history = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false], $history);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    $sync->tick();
    $watermark = (int) liSourceRow($source->id)->watermark_ms;
    $oauth = new App\Services\LinkedInOAuth;
    $oauth->disconnect('local-test');
    $oauth->connect('local-test', ['access_token' => 'fixture-token', 'expires_in' => 3600, 'scope' => 'r_marketing_leadgen_automation']);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    $second = $sync->tick();
    liCheck($second['ingested'] === 0, 'a replayed response was ingested twice');
    liCheck(DB::table('agent_linkedin_submissions')->count() === 1, 'the submission was duplicated');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 1, 'the lead was duplicated');
    parse_str($history[count($history) - 1]['request']->getUri()->getQuery(), $query);
    liCheck(strpos($query['submittedAtTimeRange'], '(start:' . ($watermark - 600000) . ',') === 0, 'the ten-minute overlap was not requested');
    $import = new App\Services\LinkedInImport(new App\Services\LinkedInMapper);
    $replay = $import->process(DB::table('agent_linkedin_submissions')->value('submission_key'));
    liCheck($replay['outcome'] === 'imported' && DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 1, 'replaying an import created a second lead');
});

liTest('collisions go to staff review and linking never overwrites the existing CRM record', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $existingId = DB::table('leads')->insertGetId(['name' => 'Existing Person', 'email' => 'ada-work@example.invalid',
        'phone' => '+12025550101', 'country' => 'US', 'job_title' => 'Editor', 'lead_status' => 'Paid Lead',
        'medium' => 'Manual', 'lead_date' => '2026-01-01', 'created_at' => now(), 'updated_at' => now()]);
    DB::table('agent_contact_controls')->insert(['lead_id' => $existingId, 'opted_out' => true, 'created_at' => now(), 'updated_at' => now()]);
    $before = json_encode(DB::table('leads')->where('id', $existingId)->first());
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    $sync->tick();
    $submission = DB::table('agent_linkedin_submissions')->first();
    liCheck($submission->outcome === 'needs_review' && $submission->outcome_reason === 'possible_existing_lead', 'the collision was not held for staff');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 1, 'a duplicate lead was created');
    $import = new App\Services\LinkedInImport(new App\Services\LinkedInMapper);
    liCheck(liStatus(function () use ($import, $submission, $existingId) {
        $import->resolve($submission->submission_key, ['action' => 'link', 'leadId' => $existingId, 'note' => 'Verified'], 'intruder');
    }) === 403, 'an unauthorized staff resolution was allowed');
    $import->resolve($submission->submission_key, ['action' => 'link', 'leadId' => $existingId, 'note' => 'Same person, verified by sales'], 'local-test');
    liCheck(json_encode(DB::table('leads')->where('id', $existingId)->first()) === $before, 'linking overwrote existing CRM fields');
    liCheck((int) DB::table('agent_contact_controls')->where('lead_id', $existingId)->value('opted_out') === 1, 'linking changed the opt-out state');
    liCheck(DB::table('lead_status_histories')->where('lead_id', $existingId)->count() === 0, 'linking wrote status history');
    $linked = DB::table('agent_linkedin_submissions')->first();
    liCheck($linked->outcome === 'linked' && (int) $linked->lead_id === $existingId && $linked->resolved_by === 'local-test', 'the link outcome was not recorded');
    liCheck(DB::table('agent_review_audit')->where('entity_type', 'linkedin_submission')->where('action', 'link')->count() === 1, 'the link was not audited');
});

liTest('staff creation rechecks collisions and requires explicit duplicate acknowledgment', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    DB::table('leads')->insertGetId(['name' => 'Existing Person', 'email' => 'ada-work@example.invalid', 'phone' => '+12025550101',
        'country' => 'US', 'lead_status' => 'General Comments', 'medium' => 'Manual', 'lead_date' => '2026-01-01',
        'created_at' => now(), 'updated_at' => now()]);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    $sync->tick();
    $key = DB::table('agent_linkedin_submissions')->value('submission_key');
    $import = new App\Services\LinkedInImport(new App\Services\LinkedInMapper);
    liCheck(liStatus(function () use ($import, $key) {
        $import->resolve($key, ['action' => 'create', 'note' => 'Different person'], 'local-test');
    }) === 422, 'creation without duplicate acknowledgment was allowed');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 1, 'a colliding lead was created');
    $import->resolve($key, ['action' => 'create', 'note' => 'Different person, confirmed by sales', 'acknowledgeDuplicates' => true], 'local-test');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 2, 'the acknowledged creation did not happen');
    $row = DB::table('agent_linkedin_submissions')->first();
    liCheck($row->outcome === 'imported' && $row->lead_id !== null && $row->resolved_by === 'local-test', 'the staff creation outcome was not recorded');
    liCheck(DB::table('agent_review_audit')->where('entity_type', 'linkedin_submission')->where('action', 'create')->count() === 1, 'the staff creation was not audited');
});

liTest('staff dismissal records the reason and closes the submission', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    DB::table('leads')->insertGetId(['name' => 'Existing Person', 'email' => 'ada-work@example.invalid', 'phone' => '+12025550101',
        'country' => 'US', 'lead_status' => 'General Comments', 'medium' => 'Manual', 'lead_date' => '2026-01-01',
        'created_at' => now(), 'updated_at' => now()]);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    $sync->tick();
    $key = DB::table('agent_linkedin_submissions')->value('submission_key');
    $import = new App\Services\LinkedInImport(new App\Services\LinkedInMapper);
    liCheck(liStatus(function () use ($import, $key) { $import->resolve($key, ['action' => 'dismiss', 'note' => ''], 'local-test'); }) === 422, 'a dismissal without a reason was allowed');
    $import->resolve($key, ['action' => 'dismiss', 'note' => 'Duplicate of an existing contact'], 'local-test');
    $row = DB::table('agent_linkedin_submissions')->first();
    liCheck($row->outcome === 'dismissed' && $row->lead_id === null, 'the dismissal was not recorded');
    liCheck(DB::table('agent_review_audit')->where('entity_type', 'linkedin_submission')->where('action', 'dismiss')->count() === 1, 'the dismissal was not audited');
    liCheck(liStatus(function () use ($import, $key) { $import->resolve($key, ['action' => 'link', 'leadId' => 1, 'note' => 'again'], 'local-test'); }) === 409, 'a resolved submission could be changed');
});
liTest('unknown form versions and missing snapshots are held instead of guessed', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $mismatch = liResponse([], 'fixture-response-2');
    $mismatch['versionedLeadGenFormUrn'] = 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,2)';
    $queues['/rest/leadFormResponses'][] = liResponsesPage([$mismatch], 0, 100, 1);
    $sync->tick();
    $held = DB::table('agent_linkedin_submissions')->where('response_id', 'fixture-response-2')->first();
    liCheck($held->outcome === 'invalid' && $held->outcome_reason === 'form_version_mismatch', 'a mismatched form version was mapped');
    DB::table('agent_linkedin_forms')->delete();
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse([], 'fixture-response-3')], 0, 100, 1);
    $sync->tick();
    $unknown = DB::table('agent_linkedin_submissions')->where('response_id', 'fixture-response-3')->first();
    liCheck($unknown->outcome === 'needs_review' && $unknown->outcome_reason === 'snapshot_unavailable' && $unknown->lead_id === null, 'an unavailable snapshot was guessed');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 0, 'a held submission created a lead');
});

liTest('submissions from another owner, type or time are held with a reason and do not block the page', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $otherOwner = liResponse([], 'r-owner'); $otherOwner['owner'] = ['organization' => 'urn:li:organization:999'];
    $otherType = liResponse([], 'r-type'); $otherType['leadType'] = 'COMPANY';
    $badTime = liResponse([], 'r-time'); $badTime['submittedAt'] = 'yesterday';
    $noId = liResponse([], 'r-noid'); unset($noId['id']);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([$otherOwner, $otherType, $badTime, $noId, liResponse([], 'r-good')], 0, 100, 1);
    $sync->tick();
    $reasons = DB::table('agent_linkedin_submissions')->pluck('outcome_reason', 'response_id');
    liCheck($reasons['r-owner'] === 'owner_mismatch' && $reasons['r-type'] === 'lead_type_mismatch'
        && $reasons['r-time'] === 'invalid_timestamp', 'invalid submissions were not held with reasons');
    liCheck(DB::table('agent_linkedin_submissions')->where('outcome', 'invalid')->count() >= 4, 'an unidentifiable submission was dropped');
    liCheck(DB::table('leads')->where('email', 'ada-work@example.invalid')->count() === 1, 'a later valid response was lost or duplicated');
    liCheck(liSourceRow($source->id)->watermark_ms !== null, 'the page did not advance');
});

liTest('a malformed page envelope pauses the source without advancing any cursor', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $queues['/rest/leadFormResponses'][] = new Response(200, [], '{"paging":{"start":0,"count":100,"total":1}}');
    $sync->tick();
    $row = liSourceRow($source->id);
    liCheck($row->state === 'paused' && $row->pause_reason === 'malformed_page', 'the source was not paused');
    liCheck((int) $row->page_start === 0 && $row->watermark_ms === null && $row->window_start_ms !== null, 'the cursor advanced on a malformed page');
    liCheck(DB::table('agent_linkedin_submissions')->count() === 0, 'a malformed page created submissions');
});

liTest('an interrupted window resumes at its durable cursor and only advances the watermark when complete', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    foreach ([['r1', 0], ['r2', 100], ['r3', 200]] as $page) {
        $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse([], $page[0])], $page[1], 100, 250);
    }
    $sync->tick(1, 60);
    $row = liSourceRow($source->id);
    liCheck((int) $row->page_start === 100 && $row->watermark_ms === null && $row->window_end_ms !== null, 'the interrupted window was not persisted');
    $sync->tick(1, 60);
    $row = liSourceRow($source->id);
    liCheck((int) $row->page_start === 200 && $row->watermark_ms === null, 'the second page did not advance the cursor');
    $sync->tick(1, 60);
    $row = liSourceRow($source->id);
    liCheck($row->watermark_ms !== null && $row->window_start_ms === null && $row->window_end_ms === null
        && (int) $row->page_start === 0 && $row->last_success_at !== null && (int) $row->consecutive_failures === 0, 'the completed window was not finalized');
    liCheck(DB::table('agent_linkedin_submissions')->count() === 3, 'a page was lost');
});

liTest('an active lease blocks a second worker and a stale lease can be taken over', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    DB::table('agent_linkedin_sources')->where('id', $source->id)->update([
        'lease_owner' => 'other-worker', 'lease_expires_ms' => time() * 1000 + 600000]);
    $blocked = $sync->tick();
    liCheck($blocked['sources'] === 0 && $blocked['pages'] === 0, 'a leased source was claimed');
    liCheck(DB::table('agent_linkedin_submissions')->count() === 0, 'a leased source was polled');
    DB::table('agent_linkedin_sources')->where('id', $source->id)->update(['lease_expires_ms' => time() * 1000 - 1000]);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    $sync->tick();
    liCheck(DB::table('agent_linkedin_submissions')->count() === 1, 'the stale lease was not taken over');
    liCheck(liSourceRow($source->id)->lease_owner === null, 'the lease was not released');
});

liTest('disconnecting during a sync prevents the in-flight page from committing', function () {
    $queues = []; $history = []; $after = null;
    [$sync, $source] = liReady($queues, [], ['test_only' => false], $history, $after);
    $oauth = new App\Services\LinkedInOAuth;
    $after = function () use ($oauth) { $oauth->disconnect('local-test'); };
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 2);
    $sync->tick();
    liCheck(DB::table('agent_linkedin_submissions')->count() === 0, 'a page committed after disconnect');
    $row = liSourceRow($source->id);
    liCheck((int) $row->page_start === 0 && $row->watermark_ms === null && $row->lease_owner === null, 'the cursor advanced after disconnect');
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    liCheck($sync->tick()['sources'] === 0, 'a disconnected connector kept polling');
});

liTest('a 401 or 403 pauses the source, asks for reconnection and never advances the cursor', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $queues['/rest/leadFormResponses'][] = new Response(401, [], 'PRIVATE-BODY');
    $sync->tick();
    $row = liSourceRow($source->id);
    liCheck($row->state === 'needs_reconnect' && $row->pause_reason === 'reconnect_required'
        && (int) $row->page_start === 0 && $row->watermark_ms === null, 'the source was not paused for reconnection');
    liCheck(DB::table('agent_linkedin_connection')->value('status') === 'reconnect_required', 'the connection did not ask for reconnection');
    liCheck(DB::table('agent_linkedin_submissions')->count() === 0, 'a rejected fetch created submissions');
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    liCheck($sync->tick()['sources'] === 0, 'a paused source kept polling');
});

liTest('a 429 honors Retry-After and a tick before the retry time does nothing', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $queues['/rest/leadFormResponses'][] = new Response(429, ['Retry-After' => '120'], 'PRIVATE-BODY');
    $sync->tick();
    $row = liSourceRow($source->id);
    liCheck($row->state === 'active' && (int) $row->consecutive_failures === 1
        && (int) $row->next_attempt_ms >= time() * 1000 + 115000, 'the honored retry delay was not persisted');
    liCheck((int) $row->page_start === 0 && $row->watermark_ms === null, 'the cursor advanced on a rate-limited fetch');
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 1);
    liCheck($sync->tick()['sources'] === 0, 'the source retried before the honored delay');
    liCheck(DB::table('agent_linkedin_submissions')->count() === 0, 'the source ingested before the honored delay');
});

liTest('five consecutive transient failures pause the source until staff retry it', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    for ($attempt = 0; $attempt < 5; $attempt++) {
        $queues['/rest/leadFormResponses'][] = new Response(500, [], 'PRIVATE-BODY');
        $sync->tick();
        DB::table('agent_linkedin_sources')->where('id', $source->id)->update(['next_attempt_ms' => null]);
    }
    $row = liSourceRow($source->id);
    liCheck($row->state === 'paused' && $row->pause_reason === 'exhausted_transient_failures'
        && (int) $row->consecutive_failures === 5, 'the source was not paused after five transient failures');
    liCheck((int) $row->page_start === 0 && $row->watermark_ms === null, 'the cursor advanced on failed fetches');
    liCheck(liStatus(function () use ($sync, $source) { $sync->retry($source->id, 'intruder', 'Retry now'); }) === 403, 'an unauthorized retry was allowed');
    $sync->retry($source->id, 'local-test', 'LinkedIn recovered, retry now');
    $row = liSourceRow($source->id);
    liCheck($row->state === 'active' && (int) $row->consecutive_failures === 0, 'the staff retry did not resume the source');
    liCheck(DB::table('agent_review_audit')->where('entity_type', 'linkedin_source')->where('action', 'retry')->count() === 1, 'the staff retry was not audited');
});

liTest('a disabled connector performs no I/O and manual sync only queues durable work', function () {
    $queues = []; $history = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false], $history);
    $before = count($history);
    config(['macwill.linkedin.enabled' => false]);
    liCheck($sync->tick()['sources'] === 0, 'a disabled connector claimed work');
    liCheck(liStatus(function () use ($sync) { $sync->discoverForms('urn:li:organization:123'); }) === 422, 'disabled discovery was allowed');
    liCheck(count($history) === $before, 'a disabled connector performed I/O');
    config(['macwill.linkedin.enabled' => true]);
    DB::table('agent_linkedin_sources')->where('id', $source->id)->update(['next_attempt_ms' => time() * 1000 + 3600000]);
    liCheck($sync->requestSync('local-test') === 1, 'manual sync did not queue the source');
    liCheck((int) liSourceRow($source->id)->next_attempt_ms <= time() * 1000 + 2000, 'manual sync did not make the source due');
    liCheck(count($history) === $before && DB::table('agent_linkedin_submissions')->count() === 0, 'manual sync performed the import inside the request');
    liCheck(DB::table('agent_review_audit')->where('entity_type', 'linkedin_source')->where('action', 'sync_requested')->count() === 1, 'manual sync was not audited');
});

liTest('source selection rejects sponsored forms, unknown versions, future starts and implicit enablement', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    liCheck(liStatus(function () use ($sync) { liSource($sync, ['leadType' => 'SPONSORED']); }) === 422, 'a sponsored lead type was accepted');
    liCheck(liStatus(function () use ($sync) { liSource($sync, ['formUrn' => 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,9)']); }) === 422, 'an unsnapshotted form version was accepted');
    liCheck(liStatus(function () use ($sync) { liSource($sync, ['importStartAt' => gmdate('Y-m-d\TH:i:s\Z', time() + 86400)]); }) === 422, 'a future import start was accepted');
    liCheck(liStatus(function () use ($sync) { liSource($sync, ['organizationUrn' => 'urn:li:organization:abc']); }) === 422, 'an invalid organization was accepted');
    liCheck(liStatus(function () use ($sync) { liSource($sync, ['enabled' => null]); }) === 422, 'implicit enablement was accepted');
    liCheck(DB::table('agent_linkedin_sources')->count() === 1, 'an invalid selection created a source');
});

liTest('a tick stops at its page and time budget without losing the window', function () {
    $queues = [];
    [$sync, $source] = liReady($queues, [], ['test_only' => false]);
    $queues['/rest/leadFormResponses'][] = liResponsesPage([liResponse()], 0, 100, 500);
    liCheck($sync->tick(10, 0)['pages'] === 0, 'the time budget was ignored');
    liCheck((int) liSourceRow($source->id)->page_start === 0, 'a fetch happened outside the budget');
    $sync->tick(1, 60);
    liCheck((int) liSourceRow($source->id)->page_start === 100, 'the page budget was ignored');
});

liTest('the connector desk requires a reviewer session and carries CSRF on every mutation', function () {
    liTables(); liConfig();
    $controller = new App\Http\Controllers\LinkedInLeadController;

    $request = Illuminate\Http\Request::create('/agent-review/linkedin');
    $request->setUserResolver(function () { return new Illuminate\Auth\GenericUser(['id' => 'local-test']); });
    $page = $controller->index($request)->render();
    liCheck(strpos($page, 'LinkedIn leads') !== false && strpos($page, 'Select a source') !== false
        && strpos($page, 'Queue a sync now') !== false, 'the connector desk did not render');
    $forms = substr_count($page, '<form method="post"');
    liCheck($forms >= 6, 'the connector desk lost its mutation forms');
    liCheck(substr_count($page, 'name="_token"') === $forms, 'a mutation form is missing its CSRF field');

    $anonymous = Illuminate\Http\Request::create('/agent-review/linkedin');
    $anonymous->setUserResolver(function () { return null; });
    liCheck(liStatus(function () use ($controller, $anonymous) { $controller->index($anonymous); }) === 401,
        'an unauthenticated visitor reached the desk');
    $intruder = Illuminate\Http\Request::create('/agent-review/linkedin');
    $intruder->setUserResolver(function () { return new Illuminate\Auth\GenericUser(['id' => 'intruder']); });
    liCheck(liStatus(function () use ($controller, $intruder) { $controller->index($intruder); }) === 403,
        'a non-reviewer reached the desk');

    $mutations = 0;
    foreach (app('router')->getRoutes() as $route) {
        if (strpos($route->uri(), 'agent-review/linkedin') !== 0) continue;
        $methods = array_values(array_diff($route->methods(), ['HEAD']));
        if ($route->uri() === 'agent-review/linkedin/callback') {
            liCheck($methods === ['GET'], 'the OAuth callback is not the single GET entry');
            continue;
        }
        if (in_array('POST', $methods, true)) {
            ++$mutations;
            liCheck(in_array('web', $route->gatherMiddleware(), true), 'a mutation route lost the web middleware group');
        }
    }
    liCheck($mutations >= 7, 'connector mutation routes are missing');
});
} finally {
    DB::rollBack();
}

if ($failures) { echo "$failures failed; $passes passed\n"; exit(1); }
echo "$passes LinkedIn contract checks passed (fixtures only; no live LinkedIn verification).\n";
