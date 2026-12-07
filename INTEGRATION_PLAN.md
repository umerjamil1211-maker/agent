# Macwill AI Sales Engine — Integration Plan (anchored to `publication_crm`)

> Supersedes the earlier assumption that the CRM database is `research_sales_crm`.
> That database does not exist on this machine. The real CRM is
> `C:\wamp64\www\projects\publication-crm` on database **`publication_crm`**.
> Everything below was verified against the running app and the imported schema,
> not inferred from the requirement docs.

---

## 1. What is running right now

| Item | Value | Verified by |
| --- | --- | --- |
| URL | `http://127.0.0.1:8001/` → 302 → `/login` → **HTTP 200** | `Invoke-WebRequest`, 4,775 bytes, `TITLE: CRM - RRG` |
| Static assets | `/logo.png` → 200, 20,513 bytes | `Invoke-WebRequest` |
| Web server | `php -S 127.0.0.1:8001` (PHP **8.0.30**), PID 24124 | `Get-NetTCPConnection` |
| Document root | `publication-crm\` (the **outer** folder, not `crm/public`) | `index.php` requires `crm/vendor/autoload.php` + `crm/bootstrap/app.php` |
| Framework | Laravel **6.20.9** | `Illuminate\Foundation\Application::VERSION` |
| Database | **`publication_crm`**, **45 / 45 tables**, 0 import errors | import of `crm.sql` + `information_schema` count |
| MySQL | `C:\wamp64\bin\mysql\mysql8.4.7\bin\mysqld.exe`, port 3306 (PID 15684) | `Get-NetTCPConnection` |

`crm.sql` is a 723 MB phpMyAdmin dump (MySQL 5.7.42) with **no `CREATE DATABASE`
and no `USE` statement**, so it imports cleanly into any target schema.

**Stop commands**

```powershell
Stop-Process -Id 24124   # the PHP dev server
Stop-Process -Id 15684   # mysqld (only if you started it; WAMP's own service is separate)
```

---

## 2. Two things wrong with the CRM's own configuration

**(a) `crm/.env` points at a database that does not exist.**

```
DB_DATABASE=crm              ← no such schema; app is broken as-configured
SECOND_DB_DATABASE=writer_crm ← no such schema
THIRD_DB_DATABASE=ams         ← exists
```

I did **not** edit that file — the tool refuses writes outside the workspace
(`code = 45405`). Instead I injected `DB_DATABASE=publication_crm` into the
process environment, which Laravel honours because its dotenv repository is
immutable. `tools/check-pub-crm-db.php` confirms `database: publication_crm`.

> **That override only lives in the process I launched.** For a permanent fix,
> change line 24 of `C:\wamp64\www\projects\publication-crm\crm\.env`:
> `DB_DATABASE=crm` → `DB_DATABASE=publication_crm`.

**(b) `publication-crm\crm` is not a git repository.** There is no safety net
before we add endpoints to a 37k-lead production-shaped codebase. `git init`
this before any edit.

---

## 3. The CRM schema, mapped to the requirements

### Leads — `leads` (37,816 rows)

The requirement docs describe a lead generically. The real table is richer and
already carries the research-qualification signals the Research Analyst agent is
supposed to produce:

| Requirement concept | Real column(s) |
| --- | --- |
| Identity | `id` (int unsigned), `name`, `email`, `phone`, `gender`, `country` |
| Position | `occupation`, `job_title` |
| Research profile | `area_of_research`, `type_of_research`, `title_of_research`, `status_of_research`, `number_of_projects` |
| Target | `target_journal`, `target_indexing`, `target_quartile`, `domain` |
| Commercial | `budget`, `purpose`, `brand`, `medium`, `lead_date` |
| Status | `lead_status` (text, denormalised), `last_leadStatus_id` (int), `lastStatusUpdate`, `is_first_status` |
| Ownership | `assign_to`, `assign_by`, `assign_date`, `assign_datetime`, `lead_assign`, `followup_user`, `previous_assign_to`, `openForAll`, `lead_access_control`, `lead_access_to` |
| Disqualification | `invalid_lead` bit(1), `comments`, `general_comments` |
| Source | `is_leadProvider`, `leadProviderId`, `leadprovidername`, `isCopyFromDomainLeads`, `actuall_lead` |

Related: `domain_leads` (19), `leadcontacts` (19,120), `contactsbacks` (8,926),
`phonebooks` (15,851), `clicktodials` (49).
Archive/scratch tables that must be ignored: `leadb30may`, `leadsb`,
`leadsbackup`, `leads_without_comments`, `export_data`, `export_data2`,
`export_emails`.

### Status history — four overlapping tables

| Table | Rows | Role |
| --- | --- | --- |
| `lead_statuses` | 64,532 | the live status timeline (`last_record` bit marks current) |
| `lead_status_histories` | 13,678 | merged into the timeline by `LeadController` history query |
| `lead_status_logs` | 71,204 | audit log |
| `leadslogs` | 289,692 | broader activity log |

The UI builds history with a **UNION of `lead_status_histories` and
`lead_statuses`** (`LeadController.php:1073-1080`). Any new status write from the
automation must land in `lead_statuses` with `last_record=1` and flip the prior
row to `last_record=0`, exactly as the existing controllers do — otherwise the
timeline silently breaks.

### Status vocabulary (actual values in use)

| `lead_status` | count | Automation meaning |
| --- | --- | --- |
| `No Answer` | 20,364 | attempt made, no contact |
| `General Comments` | 16,001 | free-text note |
| `Follow up` | 7,353 | scheduled retry (`followup_date_from/to`) |
| `No not in service` | 7,180 | disqualified |
| `Email Sent` | 6,255 | **the outreach state the agents will write** |
| `Invalid Number` | 1,783 | disqualified |
| `Invalid Lead` | 1,543 | disqualified |
| `Voicemail` | 1,360 | attempt made |
| `Language Barrier` | 1,247 | routed to human |
| `Paid Lead` | 620 | converted |

The requirement doc's lifecycle names must be **renamed to these strings**.
Inventing parallel values (`NEW`, `CONTACTED`, `QUALIFIED`) would fork the
vocabulary and break every existing filter, dashboard and `access_controls` rule.

### Outbound email — already solved, do not rebuild it

`app/Http/Controllers/CreatermailController.php` performs the send and then
stamps the timeline row:

```php
$lead_status->last_record          = 1;
$lead_status->mail_sent_config_id  = $config->id;
$lead_status->mail_sent_record_id  = $id;
$lead_status->save();
```

`sending_mail_configs` (50 rows) holds the SMTP pool: `sender_email`,
`sender_password`, `sender_host`, `sender_port`, `sender_encryption`,
`sender_driver`, `folder_name`, `db_name`, `access_users_id`.
`rmail_accounts` (8) + `rmail_users` (51) serve inbound reading via the existing
`GET /api/rmail/{account}` → `API\GetEmail@index`.

**This is the send-claim the requirements ask for.** It is a single Laravel
request that writes the status and the mail reference together — which is exactly
the atomicity the "delivery unknown" recovery rule needs. The automation must
*call* this, not reimplement SMTP.

### Users, roles, revenue

`users` (75), `roles` (5), `access_control_roles` (2), `access_controls` (42),
`access_brands` (114) — `spatie/laravel-permission` ^3.17.
`orders` (2,896), `order_tracks` (11,858), `packages` (136), `funds` (846),
`utilized_funds` (696), `notifications` (5,229).

---

## 4. Hazards found in the code (each needs a decision before Phase 2)

1. **Lead IDs are encrypted at the HTTP boundary.** Controllers call
   `Crypt::decrypt($request->id)`. A numeric lead id passed by the automation
   will **not** resolve. Either the automation carries the opaque encrypted id, or
   we add an internal endpoint keyed on the integer. Recommend the latter, scoped
   to server-to-server auth.
2. **Raw SQL concatenation.** `LeadController.php:1075` interpolates the
   decrypted id straight into a `DB::select` string. New automation endpoints
   must use bound parameters; do not copy this pattern.
3. **SMTP credentials stored in plaintext** in `sending_mail_configs`. The
   automation must never select, log, or mirror `sender_password`. The approval
   event should reference `mail_config_id` only.
4. **`composer.json` declares `php: ^7.2`** but we run 8.0.30. It executes fine,
   however any `composer install`/`update` on this box will fail the platform
   check. Pin the PHP version in the plan and avoid touching dependencies.
5. **Multi-connection coupling.** Second/third connections (`writer_crm`, `ams`)
   mean some reads leave `publication_crm`. `writer_crm` does not exist here, so
   those code paths will error. Identify them before assuming a lead is fully
   described by one database.
6. **No queue worker** — `QUEUE_CONNECTION=sync`, `CACHE_DRIVER=file`,
   `SESSION_DRIVER=file`. Every "job" runs inside the web request. Anything the
   automation triggers must return fast or it will time out HTTP.

---

## 5. Revised phase plan

### Phase 0 — CRM-side prerequisites (blocks everything)

- [ ] Set `DB_DATABASE=publication_crm` permanently in `crm/.env` (manual, outside workspace).
- [ ] `git init` in `publication-crm`, commit untouched baseline.
- [ ] Decide server-to-server auth: Passport 7 client-credentials grant (already a
      dependency) vs. a shared HMAC header matching the automation's existing
      `CRM_EVENT_SECRET` scheme. **Recommend HMAC** — one secret, no token
      lifecycle, and the automation side already implements the signing and
      replay-window code.
- [ ] Agree the status strings the agents may write (subset of §3 table).

### Phase 1 — Automation foundation ✅ code complete

`pnpm install` clean · `pnpm typecheck` 0 errors · `pnpm test` **8/8 passing**.
Fastify + HMAC event endpoint, Zod lead-event schema, BullMQ queue, Postgres
`processed_events` / `runs` migrations, worker scaffold, unit tests.

Outstanding:
- [ ] Start Docker Desktop, then `docker compose up -d` (Postgres is on host port **5433**
      because something else already owns 5432).
- [ ] `pnpm exec tsx src/db/migrate.ts`, then the day-one checks:
      `GET /health` → 200; duplicate `eventId` → second call reports one job;
      event with no lead id → 400 and nothing queued.
- [ ] `git init` + first commit in the automation repo.

### Phase 2 — Contract and CRM & Qualification agent

The only new interface between the two systems. Five CRM endpoints, four
automation responsibilities.

CRM side (Laravel, new `routes/api.php` group):
- `POST /api/agent/leads/{id}/qualify` — write validated profile fields + a
  `lead_statuses` row with the transactional last_record flip.
- `POST /api/agent/leads/{id}/status` — status transition, bound params only.
- `POST /api/agent/outbox/approve` — **the send claim**: takes an approved draft,
  reuses `CreatermailController`'s send path, returns
  `mail_sent_config_id` / `mail_sent_record_id` in one DB transaction.
- `POST /api/agent/leads/{id}/flag` — route to a human with a reason.
- `GET  /api/agent/leads/{id}` — read model keyed on the integer id (sidesteps
  hazard 1).

Automation side:
- LangGraph `StateGraph` for the lead flow with `PostgresSaver` checkpointer,
  `interrupt()` at the approval gate, `Command({resume})` to continue.
- Replace the placeholder worker body in `src/queues/worker.ts` with the graph run.
- Replace the placeholder `leadEventSchema` with the field names agreed above.
- Idempotency already holds: `event_id` → `processed_events` PK → BullMQ `jobId`
  → `runs.event_id UNIQUE`.

Acceptance: one eligible lead in `publication_crm` → event → graph run → paused
for approval → human approves → CRM records `Email Sent` with a real
`mail_sent_record_id` → automation records the same `run_id`. Kill the worker
mid-run → resume from checkpoint → **no second email**.

### Phase 3 — Outreach, replies, and the human surface

- Reply detection by polling the existing `rmail_accounts` / `GET /api/rmail/{account}`
  rather than a new inbox integration.
- Approval queue UI (or a CRM-side review screen, cheaper and keeps agents
  authenticated as real users).
- Rate limiting, quiet hours, per-brand sending caps from `access_brands`.
- Observability: `runs` + `lead_status_logs` joined for one audit trail.

---

## 6. State ownership (unchanged, now with real names)

| Store | Owns |
| --- | --- |
| **MySQL `publication_crm`** | Business truth: `leads`, `lead_statuses`, `orders`, `users`, `sending_mail_configs`. The *only* place outbound mail is proven sent. |
| **PostgreSQL `automation`** | `runs`, LangGraph checkpoints, `processed_events`, transient research evidence. |
| **Redis** | Queues and rate-limit counters. Rebuildable; never authoritative. |

The rule that follows: **an email is sent if and only if a `lead_statuses` row
exists with a `mail_sent_record_id`.** The automation's Postgres may say
`approved` while the CRM has no such row — the reconciliation job must treat the
CRM as correct and the automation as the claimant.
