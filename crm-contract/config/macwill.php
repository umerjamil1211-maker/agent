<?php

return [
    // Live delivery is opt-in. Test mode accepts only reserved .invalid/.test recipients.
    'mail_mode' => env('MACWILL_MAIL_MODE', 'disabled'),
    'reviewer_ids' => array_filter(explode(',', env('MACWILL_REVIEWER_IDS', ''))),
    'allowed_sender_ids' => array_filter(explode(',', env('MACWILL_ALLOWED_SENDER_IDS', ''))),
    'daily_send_cap' => (int) env('MACWILL_DAILY_SEND_CAP', 20),
    'sender_daily_cap' => (int) env('MACWILL_SENDER_DAILY_CAP', 20),
    'brand_caps' => json_decode(env('MACWILL_BRAND_CAPS', '{}'), true) ?: [],
    'timezone' => env('MACWILL_TIMEZONE', 'Asia/Dubai'),
    'send_hour_start' => (int) env('MACWILL_SEND_HOUR_START', 9),
    'send_hour_end' => (int) env('MACWILL_SEND_HOUR_END', 17),
    // LinkedIn Lead Sync. Live synchronization is opt-in, test leads are the default,
    // and credentials live only in the CRM environment.
    'linkedin' => [
        'enabled' => filter_var(env('MACWILL_LINKEDIN_ENABLED', false), FILTER_VALIDATE_BOOLEAN),
        'test_only' => filter_var(env('MACWILL_LINKEDIN_TEST_ONLY', true), FILTER_VALIDATE_BOOLEAN),
        'client_id' => (string) env('MACWILL_LINKEDIN_CLIENT_ID', ''),
        'client_secret' => (string) env('MACWILL_LINKEDIN_CLIENT_SECRET', ''),
        'redirect_uri' => (string) env('MACWILL_LINKEDIN_REDIRECT_URI', ''),
        'version' => (string) env('MACWILL_LINKEDIN_VERSION', '202611'),
    ],
];
