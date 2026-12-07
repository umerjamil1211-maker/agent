$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$crm = 'C:\wamp64\www\projects\publication-crm\crm'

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
if ($text.Contains('DB_DATABASE=publication_crm')) {
  Write-Output 'env: DB_DATABASE already correct'
} elseif ($text.Contains('DB_DATABASE=crm')) {
  $text = $text.Replace('DB_DATABASE=crm', 'DB_DATABASE=publication_crm')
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
[System.IO.File]::WriteAllText($envPath, $text, $utf8NoBom)
