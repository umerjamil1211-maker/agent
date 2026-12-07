# CRM-side contract for the Macwill automation service

Files in this folder are **staged, not installed**. They belong in
`C:\wamp64\www\projects\publication-crm\crm\` and I cannot write there — the tool
refuses edits outside this workspace. Copy them in, or open that folder as a
workspace and I can do it directly.

Target: Laravel **6.20.9**, database **`publication_crm`**.

## Layout

| This file | Install to |
| --- | --- |
| `app/Http/Middleware/VerifyMacwillSignature.php` | `crm/app/Http/Middleware/` |
| `app/Http/Controllers/Api/AgentController.php` | `crm/app/Http/Controllers/Api/` |
| `app/Services/MacwillEventPublisher.php` | `crm/app/Services/` (create the folder) |
| `database/migrations/2026_12_07_000001_create_agent_claims_table.php` | `crm/database/migrations/` |

## 1. Register the middleware alias

In `crm/app/Http/Kernel.php`, inside `$routeMiddleware`:

```php
'macwill.signature' => \App\Http\Middleware\VerifyMacwillSignature::class,
```

## 2. Add the routes

Append to `crm/routes/api.php`:

```php
Route::middleware('macwill.signature')->prefix('agent')->group(function () {
    Route::get('leads/{id}', 'Api\AgentController@show');
    Route::post('leads/{id}/status', 'Api\AgentController@updateStatus');
    Route::post('leads/{id}/flag', 'Api\AgentController@flag');
    Route::post('leads/{id}/outbox/send', 'Api\AgentController@send');
    Route::post('outbox/lookup', 'Api\AgentController@lookup');
});
```

These paths are exactly what `src/crm/client.ts` calls. Change one side and you
must change the other.

## 3. Environment

Add to `crm/.env` — and while you are in that file, fix line 24, which still
reads `DB_DATABASE=crm`, a schema that does not exist on this machine:

```dotenv
DB_DATABASE=publication_crm
MACWILL_EVENT_SECRET=<copy the value of CRM_EVENT_SECRET from the automation service .env>
MACWILL_AUTOMATION_URL=http://127.0.0.1:3000
```

The secret must match `CRM_EVENT_SECRET` in the automation service `.env`, exactly
and with no quotes. It is deliberately not written into this document: a committed
literal is a leaked credential, and it goes stale the moment the secret rotates.
A mismatch does not produce a confusing error, it produces a quiet `401` on every
event, which looks like the automation service being down.

## 4. Migrate

```powershell
cd C:\wamp64\www\projects\publication-crm\crm
php artisan migrate --path=database/migrations/2026_12_07_000001_create_agent_claims_table.php
```

## 5. Publish the event

Call the publisher wherever a lead becomes eligible — at the end of the lead
store/update action, **after** the transaction commits:

```php
app(\App\Services\MacwillEventPublisher::class)->publishLeadEligible($lead);
```

It logs and returns instead of throwing, so a down automation service can never
fail a save.

## Verify

```powershell
# From this workspace, with the CRM on 8001 and the automation API on 3000:
pnpm exec tsx tools/day-one-checks.ts        # event intake, still 9 PASS
Invoke-WebRequest http://127.0.0.1:8001/api/agent/leads/1   # expect 401 (unsigned)
```

A signed 200 needs a real lead id; `SELECT id FROM publication_crm.leads LIMIT 1`.

---

## Deliberate design choices, and the one open question

**Integer lead ids, not `Crypt::encrypt` values.** Everywhere else this CRM passes
encrypted ids (`Crypt::decrypt($request->id)` in `LeadController`). An internal
service should not have to obtain an encryption oracle to name a row, so these
routes take the integer and bind it as a parameter.

**The claim is written before SMTP is attempted.** `agent_claims.state` goes
`pending -> unknown -> sent`. Dying in the middle leaves `unknown`, which the
automation service resolves with `POST /api/agent/outbox/lookup` rather than by
sending again. A replayed claim in state `sent` or `unknown` never re-sends.

**`configureTransport` mutates mail config per request.** `QUEUE_CONNECTION=sync`,
so this is safe, but it means one request can only send on one account.

**Open question — `mail_sent_record_id`.** `CreatermailController` sets
`mail_sent_config_id` and `mail_sent_record_id` from an id it obtains elsewhere
(the `sending_mail_configs.db_name` column hints the record may live on another
connection). This controller currently sets `mail_sent_record_id` to the new
`lead_statuses.id`. Before going live, read `CreatermailController` lines ~150-210
and match whatever it actually stores, or reconciliation will be comparing the
wrong numbers.

**Not handled here:** `SECOND_DB_DATABASE=writer_crm` points at a schema that does
not exist on this machine, so any code path using the second connection will throw.
