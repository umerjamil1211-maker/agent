<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateLinkedInLeadSyncTables extends Migration
{
    public function up()
    {
        // One installation-wide connection. Tokens are stored encrypted; the generation
        // invalidates any synchronization that was in flight when the connection changed.
        Schema::create('agent_linkedin_connection', function (Blueprint $t) {
            $t->increments('id');
            $t->unsignedTinyInteger('singleton')->default(1)->unique();
            $t->string('status', 30)->default('disconnected');
            $t->text('access_token')->nullable();
            $t->unsignedBigInteger('expires_at_ms')->nullable();
            $t->string('scopes', 250)->nullable();
            $t->unsignedInteger('generation')->default(0);
            $t->string('connected_by', 190)->nullable();
            $t->timestamp('connected_at')->nullable();
            $t->string('disconnected_by', 190)->nullable();
            $t->timestamp('disconnected_at')->nullable();
            $t->timestamps();
        });

        Schema::create('agent_linkedin_sources', function (Blueprint $t) {
            $t->increments('id');
            $t->string('organization_urn', 190);
            $t->string('lead_type', 30);
            $t->string('form_id', 60);
            $t->unsignedInteger('form_version');
            $t->string('form_urn', 190);
            $t->unsignedBigInteger('import_start_ms');
            $t->boolean('enabled')->default(false);
            $t->boolean('test_only')->default(true);
            $t->string('state', 30)->default('active');
            $t->string('pause_reason', 60)->nullable();
            $t->unsignedBigInteger('window_start_ms')->nullable();
            $t->unsignedBigInteger('window_end_ms')->nullable();
            $t->unsignedInteger('page_start')->default(0);
            $t->unsignedBigInteger('watermark_ms')->nullable();
            $t->unsignedTinyInteger('consecutive_failures')->default(0);
            $t->unsignedBigInteger('next_attempt_ms')->nullable();
            $t->timestamp('last_success_at')->nullable();
            $t->string('lease_owner', 190)->nullable();
            $t->unsignedBigInteger('lease_expires_ms')->nullable();
            $t->string('created_by', 190);
            $t->timestamps();
            $t->unique(['organization_urn', 'lead_type', 'form_urn'], 'agent_linkedin_source_unique');
        });

        // Immutable snapshots of the exact form versions that collected the answers.
        Schema::create('agent_linkedin_forms', function (Blueprint $t) {
            $t->increments('id');
            $t->string('organization_urn', 190);
            $t->string('form_id', 60);
            $t->unsignedInteger('version_id');
            $t->string('form_urn', 190);
            $t->longText('snapshot');
            $t->timestamp('fetched_at');
            $t->timestamps();
            $t->unique(['organization_urn', 'form_id', 'version_id'], 'agent_linkedin_form_unique');
        });

        // Durable inbox. The key is derived from the organization plus the LinkedIn
        // response id, so deduplication survives reconnects and replays.
        Schema::create('agent_linkedin_submissions', function (Blueprint $t) {
            $t->increments('id');
            $t->string('submission_key', 64)->unique();
            $t->string('organization_urn', 190);
            $t->string('response_id', 190)->default('');
            $t->unsignedInteger('source_id')->nullable()->index();
            $t->string('form_urn', 190);
            $t->string('lead_type', 30);
            $t->unsignedBigInteger('submitted_at_ms')->default(0);
            $t->boolean('test_lead')->default(false);
            $t->longText('restricted_payload');
            $t->string('outcome', 30)->default('inbox')->index();
            $t->string('outcome_reason', 250)->nullable();
            $t->unsignedInteger('lead_id')->nullable()->index();
            $t->string('resolved_by', 190)->nullable();
            $t->timestamp('resolved_at')->nullable();
            $t->timestamps();
        });
    }

    public function down()
    {
        foreach (['agent_linkedin_submissions', 'agent_linkedin_forms', 'agent_linkedin_sources', 'agent_linkedin_connection'] as $name) {
            Schema::dropIfExists($name);
        }
    }
}
