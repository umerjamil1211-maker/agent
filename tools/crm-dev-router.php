<?php

/**
 * Temporary development router for the Renexus AMS / CRM Laravel application.
 *
 * Why this exists:
 *   - The Laravel app lives in  L:\wamp64\www\project\crm\rams
 *   - Its document root is      L:\wamp64\www\project\crm  (index.php boots rams/)
 *   - The app has NO public/ directory, so `php artisan serve` cannot work.
 *   - No Apache vhost points at crm/, and serving it under a sub-path would
 *     break Laravel routing.
 *
 * So we run PHP's built-in server with -t pointing at the document root and use
 * this file to emulate the .htaccess rewrite.
 *
 * Delete this file when you no longer need the local server.
 */

$docRoot = 'L:/wamp64/www/project/crm';

$uri = urldecode(parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/');
$requested = $docRoot . $uri;

// Let the built-in server serve real files (CSS, JS, images, uploads) as-is.
if ($uri !== '/' && is_file($requested)) {
    return false;
}

// Everything else goes through the Laravel front controller.
$_SERVER['SCRIPT_NAME'] = '/index.php';
$_SERVER['SCRIPT_FILENAME'] = $docRoot . '/index.php';
$_SERVER['PHP_SELF'] = '/index.php';

chdir($docRoot);

require $docRoot . '/index.php';
