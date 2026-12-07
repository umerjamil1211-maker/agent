<?php

/**
 * Development router for the Publication CRM Laravel application.
 *
 * Layout:
 *   - Document root:  C:\wamp64\www\projects\publication-crm      (this index.php)
 *   - Laravel app:    C:\wamp64\www\projects\publication-crm\crm  (Laravel 6.20.9)
 *
 * The root index.php boots crm/bootstrap/app.php, and the real public/ assets
 * (build, dist, assets, uploads, summernote ...) sit next to it, so the document
 * root must be the outer folder — not crm/public. `php artisan serve` cannot be
 * used because it would serve from crm/ and lose those asset directories.
 *
 * This file emulates the .htaccess rewrite for PHP's built-in server.
 * Delete it when the local server is no longer needed.
 */

$docRoot = 'C:/wamp64/www/projects/publication-crm';

$uri = urldecode(parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/');
$requested = $docRoot . $uri;

// Serve real files (css, js, images, uploads) straight from disk.
if ($uri !== '/' && is_file($requested)) {
    return false;
}

$_SERVER['SCRIPT_NAME'] = '/index.php';
$_SERVER['SCRIPT_FILENAME'] = $docRoot . '/index.php';
$_SERVER['PHP_SELF'] = '/index.php';

chdir($docRoot);

require $docRoot . '/index.php';
