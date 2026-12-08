<?php
// Local-only, two real PHP processes; never invokes the mail transport.
$crm = 'C:/wamp64/www/projects/publication-crm/crm';
require $crm . '/vendor/autoload.php';
$app = require $crm . '/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
if (!in_array(app()->environment(), ['local', 'testing'])) throw new RuntimeException('Local/test CRM only');
use Illuminate\Support\Facades\DB;
$key = $argv[2] ?? ('reply-race-' . bin2hex(random_bytes(8)));
if (!preg_match('/^reply-race-[a-f0-9]{16}$/', $key)) throw new RuntimeException('Invalid fixture key');
$input = ['messageId' => '<' . $key . '-reply@example.invalid>', 'inReplyTo' => ['<' . $key . '@example.invalid>'],
    'from' => $key . '@example.invalid', 'subject' => 'Fixture reply', 'text' => 'Please UNSUBSCRIBE', 'receivedAt' => gmdate('c')];
if (($argv[1] ?? '') === 'child') {
    while (ob_get_level()) ob_end_flush();
    DB::statement('SET SESSION innodb_lock_wait_timeout=15');
    echo 'READY' . PHP_EOL; flush();
    $result = (new App\Services\MacwillWorkflow)->recordReply($input);
    echo json_encode($result) . PHP_EOL;
    exit(0);
}
$leadId = null; $children = []; $failed = false;
try {
    $leadId = DB::table('leads')->insertGetId(['name' => $key, 'email' => $input['from'], 'lead_status' => 'General Comments', 'created_at' => now(), 'updated_at' => now()]);
    DB::table('agent_drafts')->insert(['draft_key' => $key, 'lead_id' => $leadId, 'version' => 1, 'content_hash' => str_repeat('a', 64),
        'recipient' => $input['from'], 'channel' => 'email', 'language' => 'en', 'subject' => 'Fixture', 'body' => 'Fixture',
        'citations' => '[]', 'evidence' => '{}', 'analysis' => '{}', 'purpose' => 'introduction', 'status' => 'test_sent',
        'message_id' => $input['inReplyTo'][0], 'created_at' => now(), 'updated_at' => now()]);
    DB::beginTransaction();
    DB::table('leads')->where('id', $leadId)->lockForUpdate()->first();
    for ($i = 0; $i < 2; $i++) {
        $process = proc_open([PHP_BINARY, __FILE__, 'child', $key], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, $crm);
        if (!is_resource($process)) throw new RuntimeException('Could not start fixture process');
        fclose($pipes[0]); stream_set_timeout($pipes[1], 15);
        if (trim(fgets($pipes[1])) !== 'READY') throw new RuntimeException('Fixture child did not start');
        $children[] = [$process, $pipes];
    }
    // Both children must reach an InnoDB lock wait before the parent releases the lead.
    $waiting = false;
    for ($i = 0; $i < 100; $i++) {
        $count = DB::selectOne('SELECT COUNT(DISTINCT REQUESTING_ENGINE_TRANSACTION_ID) AS n FROM performance_schema.data_lock_waits')->n;
        if ($count >= 2) { $waiting = true; break; }
        usleep(50000);
    }
    if (!$waiting) {
        echo 'Lock waits observed: ' . $count . PHP_EOL;
        foreach ($children as [$process, $pipes]) {
            stream_set_blocking($pipes[1], false); stream_set_blocking($pipes[2], false);
            echo stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
        }
        throw new RuntimeException('Could not establish both concurrent lock waits');
    }
    DB::commit();
    foreach ($children as [$process, $pipes]) {
        $output = stream_get_contents($pipes[1]); $errors = stream_get_contents($pipes[2]);
        fclose($pipes[1]); fclose($pipes[2]); $exit = proc_close($process);
        if ($exit !== 0 || strpos($output, 'opt_out') === false) throw new RuntimeException('Fixture child failed');
    }
    $children = [];
    $count = DB::table('lead_status_histories')->where('lead_id', $leadId)->count();
    if ($count !== 1) throw new RuntimeException('Expected one sales handoff, got ' . $count);
    if (DB::table('agent_replies')->where('message_hash', hash('sha256', $input['messageId']))->count() !== 1) throw new RuntimeException('Reply dedupe failed');
    echo 'PASS concurrent duplicate replies create one reply and one sales handoff' . PHP_EOL;
} catch (Throwable $e) {
    $failed = true; echo 'FAIL ' . $e->getMessage() . PHP_EOL;
} finally {
    if (DB::transactionLevel()) DB::rollBack();
    foreach ($children as [$process, $pipes]) { proc_terminate($process); foreach ($pipes as $pipe) if (is_resource($pipe)) fclose($pipe); proc_close($process); }
    DB::table('agent_replies')->where('message_hash', hash('sha256', $input['messageId']))->delete();
    DB::table('agent_drafts')->where('draft_key', $key)->delete();
    if ($leadId) {
        DB::table('agent_contact_controls')->where('lead_id', $leadId)->delete();
        DB::table('lead_status_histories')->where('lead_id', $leadId)->delete();
        DB::table('leads')->where('id', $leadId)->where('name', $key)->delete();
    }
}
exit($failed ? 1 : 0);
