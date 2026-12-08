<?php

namespace App\Console\Commands;

use App\Services\MacwillEventPublisher;
use Illuminate\Console\Command;

class DeliverMacwillOutbox extends Command
{
    protected $signature = 'macwill:outbox {--limit=50}';
    protected $description = 'Deliver durable Macwill events with bounded retries';
    public function handle(MacwillEventPublisher $publisher)
    {
        $count = $publisher->flush((int) $this->option('limit'));
        $this->info('Delivered ' . $count . ' Macwill events.');
        return 0;
    }
}
