<?php


/**
 * Prints which database the Publication CRM Laravel app resolves to.
 * Used to confirm that a real DB_DATABASE environment variable overrides the
 * value stored in crm/.env (Laravel's dotenv repository is immutable, so it does).
 */

$base = 'C:/wamp64/www/projects/publication-crm/crm';

require $base . '/vendor/autoload.php';

$app = require_once $base . '/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
echo 'laravel: ', $app->version(), PHP_EOL;
echo 'database: ', (string) config('database.connections.mysql.database'), PHP_EOL;
echo 'default conn: ', (string) config('database.default'), PHP_EOL;
