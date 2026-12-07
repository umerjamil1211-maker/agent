# CRM-side contract for the Macwill automation service

**Status: installed on this machine.** The four files below were copied into
`C:\wamp64\www\projects\publication-crm\crm\`, the middleware alias and routes were
registered, and the migration ran. `tools\install-crm-contract.ps1` performs the
edits and is idempotent — re-running it reports "already added" instead of
duplicating. Originals are in
`C:\wamp64\www\projects\publication-crm\_macwill_backup\`, which matters because
that project is not under git.

Target: Laravel **6.20.9**, database **`publication_crm`**.

## Layout

| This file | Install to |
| --- | --- |
| `app/Http/Middleware/VerifyMacwillSignature.php` | `crm/app/Http/Middleware/` |
| `app/Http/Controllers/Api/AgentController.php` | `crm/app/Http/Controllers/API/` |
| `app/Services/MacwillEventPublisher.php` | `crm/app/Services/` (create the folder) |
| `database/migrations/2026_12_07_000001_create_agent_claims_table.php` | `crm/database/migrations/` |

The controller goes in the existing **`API`** folder, not a new `Api` one. Windows
filesystems ignore case, so creating `Api` silently lands inside `API` and the
namespace stops matching the path — it works here and breaks on Linux. The
namespace in the file is `App\Http\Controllers\API` to match.

## 1. Register the middleware alias

In `crm/app/Http/Kernel.php`, inside `$routeMiddleware`:

```php
'macwill.signature' => \App\Http\Middleware\VerifyMacwillSignature::class,
```

## 2. Add the routes

Append to `crm/routes/api.php`:

```php
Route::middleware('macwill.signature')->prefix('agent')->group(function () {
    Route::get('leads/{id}', 'API\AgentController@show');
    Route::post('leads/{id}/status', 'API\AgentController@updateStatus');
    Route::post('leads/{id}/flag', 'API\AgentController@flag');
    Route::post('leads/{id}/outbox/send', 'API\AgentController@send');
    Route::post('outbox/lookup', 'API\AgentController@lookup');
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

**Open question — `mail_sent_record_id`. RESOLVED.** `CreatermailController`
line 142 gets it from
`DB::connection($config->db_name)->table('email_sents')->insertGetId([...])` —
the id of an `email_sents` row on the per-brand connection named by the config.
It is **not** the `lead_statuses` id. `AgentController::recordEmailSent` now
writes that row and stores its id.

That also exposed two things about this machine, both verified against the live
server:

- **No `rmail_*` schema exists, and no `email_sents` table exists anywhere on this
  MySQL instance.** `config/database.php` defines seven `rmail_*` connections that
  point at absent databases, so the CRM's own send logging cannot work here. The
  agent's send therefore records nothing in `email_sents` and
  `mail_sent_record_id` stays null. `recordEmailSent` catches and logs rather than
  throwing, because losing an email that already left the building over a missing
  logging table would be the worse failure.
- **One `sending_mail_configs.db_name` value is misspelled** —
  `ramil_walespublicationsltd` on 9 rows, where the connection is
  `rmail_walespublicationsltd`. Those rows throw `Database
  [ramil_walespublicationsltd] not configured` the moment anything tries to log a
  send for them.

**`lead_status_histories` branch.** When the lead's live `lead_statuses` row is
`Follow up`, `CreatermailController` writes the send to `lead_status_histories`
instead of creating a new `lead_statuses` row. `AgentController::send` reproduces
that; without it agent sends disappear from the timeline the CRM renders.

**Transport configuration.** `configureTransport` is plain `config([...])`, the way
`change_mail_config_before_sending_email()` does it. An earlier draft called
`app('swift.transport')->purgeInstances()`, which does not exist in this Laravel
version and returned a 500 from inside the send path.

**Not handled here:** every `sending_mail_configs` row is `driver=smtp` against a
real production host, so there is no safe non-network way to complete a live send
from this machine. The send path is verified up to the SMTP boundary and left
there deliberately.
