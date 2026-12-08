<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateAgentReviewAudit extends Migration
{
    public function up()
    {
        Schema::create('agent_review_audit', function (Blueprint $t) {
            $t->bigIncrements('id'); $t->string('entity_type', 30); $t->string('entity_key', 190);
            $t->string('actor', 190); $t->string('action', 40); $t->text('note'); $t->longText('snapshot');
            $t->timestamp('created_at'); $t->index(['entity_type', 'entity_key']);
        });
    }
    public function down() { Schema::dropIfExists('agent_review_audit'); }
}
