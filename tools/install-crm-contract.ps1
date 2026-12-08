$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$crm = 'C:\wamp64\www\projects\publication-crm\crm'
$source = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\crm-contract'))
$backup = Join-Path (Split-Path $crm) ('_macwill_backup\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $backup | Out-Null
foreach ($path in @('app\Http\Kernel.php', 'app\Console\Kernel.php', 'routes\api.php', 'routes\web.php', '.env')) {
  $dest = Join-Path $backup $path
  New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
  Copy-Item (Join-Path $crm $path) $dest
}
Get-ChildItem $source -Recurse -File -Filter '*.php' | ForEach-Object {
  $relative = $_.FullName.Substring($source.Length + 1).Replace('Controllers\Api\', 'Controllers\API\')
  $target = Join-Path $crm $relative
  if (Test-Path $target) {
    $old = Join-Path $backup $relative
    New-Item -ItemType Directory -Force -Path (Split-Path $old) | Out-Null
    Copy-Item $target $old
  }
  New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
  Copy-Item $_.FullName $target -Force
}

# The automation service's own secret, so both sides are guaranteed to agree.
$envLine = Select-String -Path 'c:\wamp64\www\projects\reasearch-system\.env' -Pattern '^CRM_EVENT_SECRET=(.+)$'
$secret = $envLine.Matches[0].Groups[1].Value.Trim()
if ($secret.Length -lt 16) { throw 'CRM_EVENT_SECRET missing or too short' }

# --- 1. Kernel middleware alias -------------------------------------------
$kernelPath = Join-Path $crm 'app\Http\Kernel.php'
$kernel = [System.IO.File]::ReadAllText($kernelPath)
$anchor = "'admin' => \App\Http\Middleware\Authenticate::class,"
if ($kernel.Contains('macwill.signature')) {
  Write-Output 'kernel: already registered'
} elseif (-not $kernel.Contains($anchor)) {
  throw 'kernel: anchor line not found, refusing to guess'
} else {
  $kernel = $kernel.Replace(
    $anchor,
    $anchor + "`r`n        'macwill.signature' => \App\Http\Middleware\VerifyMacwillSignature::class,"
  )
  [System.IO.File]::WriteAllText($kernelPath, $kernel, $utf8NoBom)
  Write-Output 'kernel: alias added'
}

# --- 2. Agent routes -------------------------------------------------------
$routesPath = Join-Path $crm 'routes\api.php'
$routes = [System.IO.File]::ReadAllText($routesPath)
if ($routes.Contains('AgentController')) {
  Write-Output 'routes: already added'
} else {
  $block = @"

/*
|--------------------------------------------------------------------------
| Macwill automation service
|--------------------------------------------------------------------------
|
| Server-to-server only, authenticated by HMAC signature rather than a user
| session. The paths must stay in step with src/crm/client.ts.
|
*/
Route::middleware('macwill.signature')->prefix('agent')->group(function () {
    Route::get('leads/{id}', 'API\AgentController@show');
    Route::post('leads/{id}/status', 'API\AgentController@updateStatus');
    Route::post('leads/{id}/flag', 'API\AgentController@flag');
    Route::post('leads/{id}/outbox/send', 'API\AgentController@send');
    Route::post('outbox/lookup', 'API\AgentController@lookup');
});
"@
  [System.IO.File]::WriteAllText($routesPath, $routes.TrimEnd() + "`r`n" + $block.TrimStart() + "`r`n", $utf8NoBom)
  Write-Output 'routes: appended'
}

# --- 3. .env ---------------------------------------------------------------
$envPath = Join-Path $crm '.env'
$text = [System.IO.File]::ReadAllText($envPath)
if ($text -match '(?m)^DB_DATABASE=publication_crm\r?$') {
  Write-Output 'env: DB_DATABASE already correct'
} elseif ($text -match '(?m)^DB_DATABASE=crm\r?$') {
  $text = [regex]::Replace($text, '(?m)^DB_DATABASE=crm(?=\r?$)', 'DB_DATABASE=publication_crm')
  Write-Output 'env: DB_DATABASE corrected'
} else {
  throw 'env: no DB_DATABASE line found'
}
if (-not $text.Contains('MACWILL_EVENT_SECRET')) {
  $text = $text.TrimEnd() + "`r`n" +
    "MACWILL_EVENT_SECRET=$secret`r`n" +
    "MACWILL_AUTOMATION_URL=http://127.0.0.1:3000`r`n"
  Write-Output 'env: macwill keys added'
}
# LinkedIn Lead Sync stays disabled and credential-free until it is authorized.
if (-not $text.Contains('MACWILL_LINKEDIN_ENABLED')) {
  $text = $text.TrimEnd() + "`r`n" +
    "MACWILL_LINKEDIN_ENABLED=false`r`n" +
    "MACWILL_LINKEDIN_TEST_ONLY=true`r`n" +
    "MACWILL_LINKEDIN_CLIENT_ID=`r`n" +
    "MACWILL_LINKEDIN_CLIENT_SECRET=`r`n" +
    "MACWILL_LINKEDIN_REDIRECT_URI=`r`n" +
    "MACWILL_LINKEDIN_VERSION=202611`r`n"
  Write-Output 'env: linkedin keys added'
}
[System.IO.File]::WriteAllText($envPath, $text, $utf8NoBom)

foreach ($pair in @(@('api.php', 'macwill-api.php'), @('web.php', 'macwill-web.php'))) {
  if (-not (Test-Path (Join-Path $crm ('routes\' + $pair[1])))) { continue }
  $path = Join-Path $crm ('routes\' + $pair[0])
  $body = [System.IO.File]::ReadAllText($path)
  if (-not $body.Contains($pair[1])) {
    [System.IO.File]::WriteAllText($path, $body.TrimEnd() + "`r`nrequire __DIR__ . '/" + $pair[1] + "';`r`n", $utf8NoBom)
  }
}
# --- 4. Durable event delivery schedule -------------------------------------
# Committed outbox rows must drain even when the automation service is down.
$consolePath = Join-Path $crm 'app\Console\Kernel.php'
$console = [System.IO.File]::ReadAllText($consolePath)
if ($console.Contains('macwill:outbox')) {
  Write-Output 'console: outbox schedule already registered'
} else {
  $anchor = '$schedule->command(''leads:assign'')->everyMinute();'
  if (-not $console.Contains($anchor)) { throw 'console: schedule anchor not found, refusing to guess' }
  $addition = "`r`n        " + '$schedule->command(''macwill:outbox'')->everyMinute()->withoutOverlapping();'
  [System.IO.File]::WriteAllText($consolePath, $console.Replace($anchor, $anchor + $addition), $utf8NoBom)
  Write-Output 'console: outbox schedule added'
}

# --- 5. LinkedIn Lead Sync schedule -----------------------------------------
# Registered idempotently against the outbox line so a re-run never duplicates it.
# The Facebook and every pre-existing schedule are left exactly as they were.
$console = [System.IO.File]::ReadAllText($consolePath)
if ($console.Contains('macwill:linkedin-sync')) {
  Write-Output 'console: linkedin schedule already registered'
} else {
  $anchor = '$schedule->command(''macwill:outbox'')->everyMinute()->withoutOverlapping();'
  if (-not $console.Contains($anchor)) { throw 'console: outbox schedule anchor not found, refusing to guess' }
  $addition = "`r`n        " + '$schedule->command(''macwill:linkedin-sync'')->everyFiveMinutes()->withoutOverlapping();'
  [System.IO.File]::WriteAllText($consolePath, $console.Replace($anchor, $anchor + $addition), $utf8NoBom)
  Write-Output 'console: linkedin schedule added'
}
Write-Output ('Contract installed. Backup: ' + $backup)
