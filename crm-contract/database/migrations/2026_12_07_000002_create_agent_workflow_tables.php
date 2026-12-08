<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class CreateAgentWorkflowTables extends Migration
{
    public function up()
    {
        Schema::create('agent_workflow_locks', function (Blueprint $t) { $t->string('name', 100)->primary(); });
        DB::table('agent_workflow_locks')->insert(['name' => 'identity_match']);
        Schema::create('agent_profiles', function (Blueprint $t) {
            $t->string('identity_hash', 64)->primary(); $t->string('identity_key', 190);
            $t->unsignedInteger('lead_id')->nullable()->index(); $t->string('request_key', 190);
            $t->longText('evidence'); $t->text('analysis'); $t->text('qualification');
            $t->string('review_reason', 250)->nullable(); $t->timestamps();
        });
        Schema::create('agent_contact_controls', function (Blueprint $t) {
            $t->unsignedInteger('lead_id')->primary(); $t->boolean('opted_out')->default(false);
            $t->timestamp('replied_at')->nullable(); $t->string('introduction_key', 190)->nullable(); $t->timestamps();
        });
        Schema::create('agent_drafts', function (Blueprint $t) {
            $t->string('draft_key', 190)->primary(); $t->unsignedInteger('lead_id')->index();
            $t->unsignedInteger('version')->default(1); $t->string('content_hash', 64);
            $t->string('recipient', 250); $t->string('channel', 20)->default('email'); $t->string('language', 8);
            $t->string('subject', 250); $t->text('body'); $t->text('citations');
            $t->longText('evidence'); $t->text('analysis'); $t->unsignedInteger('sender_config_id')->nullable();
            $t->string('purpose', 20)->default('introduction'); $t->timestamp('due_at')->nullable();
            $t->string('status', 30)->default('pending')->index(); $t->string('approved_by', 190)->nullable();
            $t->timestamp('approved_at')->nullable(); $t->string('message_id', 190)->nullable()->unique(); $t->timestamps();
        });
        Schema::create('agent_draft_audit', function (Blueprint $t) {
            $t->bigIncrements('id'); $t->string('draft_key', 190)->index(); $t->unsignedInteger('version');
            $t->string('actor', 190); $t->string('action', 40); $t->longText('snapshot'); $t->timestamp('created_at');
        });
        Schema::create('agent_replies', function (Blueprint $t) {
            $t->string('message_hash', 64)->primary(); $t->string('message_id', 250);
            $t->unsignedInteger('lead_id')->nullable()->index(); $t->string('from_email', 250);
            $t->string('subject', 250); $t->text('body'); $t->text('reference_ids');
            $t->string('kind', 30); $t->timestamp('received_at'); $t->timestamp('created_at');
        });
        Schema::create('agent_send_limits', function (Blueprint $t) {
            $t->string('bucket', 190)->primary(); $t->unsignedInteger('attempts')->default(0);
        });
        Schema::create('agent_test_messages', function (Blueprint $t) {
            $t->string('draft_key', 190)->primary(); $t->string('message_id', 190); $t->longText('mime'); $t->timestamp('created_at');
        });
        Schema::create('agent_event_outbox', function (Blueprint $t) {
            $t->string('event_id', 190)->primary(); $t->string('path', 100); $t->longText('payload');
            $t->unsignedInteger('attempts')->default(0); $t->timestamp('delivered_at')->nullable();
            $t->timestamp('created_at'); $t->timestamp('updated_at');
        });
    }

    public function down()
    {
        foreach (['agent_event_outbox', 'agent_test_messages', 'agent_send_limits', 'agent_replies', 'agent_draft_audit', 'agent_drafts', 'agent_contact_controls', 'agent_profiles', 'agent_workflow_locks'] as $name) Schema::dropIfExists($name);
    }
}
