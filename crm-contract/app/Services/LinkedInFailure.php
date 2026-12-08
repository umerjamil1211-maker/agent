<?php

namespace App\Services;

use RuntimeException;

/**
 * A classified LinkedIn failure. The reason is safe to log and to show; upstream
 * bodies, credentials, OAuth codes and personal data are never carried on it.
 */
class LinkedInFailure extends RuntimeException
{
    /** @var string */
    public $reason;

    /** @var int|null seconds requested by a valid Retry-After header */
    public $retryAfter;

    public function __construct(string $reason, ?int $retryAfter = null)
    {
        parent::__construct('LinkedIn request failed: ' . $reason);
        $this->reason = $reason;
        $this->retryAfter = $retryAfter;
    }
}
