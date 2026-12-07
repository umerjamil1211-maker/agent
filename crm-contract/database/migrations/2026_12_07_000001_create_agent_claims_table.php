<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * One row per send claim the automation service makes.
 *
 * This table is what makes "at most one email per run" true. The claim is
 * recorded before SMTP is attempted, so a crash between the two leaves evidence
 * instead of an ambiguous retry.
 */
class CreateAgentClaimsTable extends Migration
{
    public function up()
    {
        Schema::create('agent_claims', function (Blueprint $table) {
            $table->string('idempotency_key')->primary();
            $table->unsignedInteger('lead_id');
            $table->unsignedInteger('lead_status_id')->nullable();
            $table->unsignedInteger('mail_sent_config_id')->nullable();
            $table->unsignedInteger('mail_sent_record_id')->nullable();

            // pending = claimed, send not yet attempted
            // sent    = SMTP accepted the message
            // unknown = we crashed mid-send; reconcile, never retry blindly
            // failed  = SMTP rejected it, nothing went out
            $table->string('state', 16)->default('pending');

            $table->text('subject')->nullable();
            $table->longText('body')->nullable();
            $table->string('approved_by')->nullable();
            $table->text('error')->nullable();
            $table->timestamps();

            $table->index(['lead_id', 'created_at']);
            $table->index('state');
        });
    }

    public function down()
    {
        Schema::dropIfExists('agent_claims');
    }
}
