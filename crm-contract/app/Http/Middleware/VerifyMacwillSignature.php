<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;

/**
 * Verifies that a request really came from the Macwill automation service.
 *
 * Signature = HMAC-SHA256(secret, "<timestamp>." + raw body), hex.
 * The same secret is used in both directions, so neither side stores a token.
 *
 * Two rules that are easy to get wrong:
 *   - hash the bytes exactly as received, never json_decode and re-encode;
 *   - compare with hash_equals, not ==.
 */
class VerifyMacwillSignature
{
    /** Replay window, in seconds. Must match the automation service. */
    const MAX_SKEW = 300;

    public function handle(Request $request, Closure $next)
    {
        $signature = $request->header('X-Macwill-Signature');
        $timestamp = $request->header('X-Macwill-Timestamp');

        if (empty($signature) || empty($timestamp)) {
            return response()->json(['error' => 'missing signature headers'], 401);
        }

        $secret = (string) env('MACWILL_EVENT_SECRET', '');
        if (strlen($secret) < 16) {
            // Fail closed: an unset secret must not silently disable auth.
            report(new \RuntimeException('MACWILL_EVENT_SECRET is not configured for agent routes'));
            return response()->json(['error' => 'server_not_configured'], 500);
        }

        $sentAt = (int) $timestamp;
        if (abs(time() - $sentAt) > self::MAX_SKEW) {
            return response()->json(['error' => 'timestamp outside allowed window'], 401);
        }

        $expected = hash_hmac('sha256', $timestamp . '.' . $request->getContent(), $secret);
        if (!hash_equals($expected, (string) $signature)) {
            return response()->json(['error' => 'signature mismatch'], 401);
        }

        return $next($request);
    }
}
