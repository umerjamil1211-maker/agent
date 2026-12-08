<?php

namespace App\Console\Commands;

use App\Services\LinkedInClient;
use App\Services\LinkedInSync;
use Illuminate\Console\Command;

class SyncLinkedInLeads extends Command
{
    protected $signature = 'macwill:linkedin-sync {--pages=10} {--seconds=60}';

    protected $description = 'Poll the selected LinkedIn Lead Sync windows into the durable inbox and import them';

    public function handle(LinkedInSync $sync)
    {
        // A disabled or unconfigured connector must not reach the network at all.
        if (!LinkedInClient::isConfigured()) {
            $this->info('LinkedIn Lead Sync is disabled or not configured. Nothing was polled.');
            return 0;
        }
        $stats = $sync->tick(max(1, (int) $this->option('pages')), max(1, (int) $this->option('seconds')));
        $this->info(sprintf('Sources %d, pages %d, ingested %d, imported %d.',
            $stats['sources'], $stats['pages'], $stats['ingested'], $stats['imported']));
        return 0;
    }
}
