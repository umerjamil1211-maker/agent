# MacWill Lead Agents

Four agents that find academic authors who may need MacWill Publishers services (research publishing, book publishing, translation, writing & editing, journal selection, scientific editing, article promotion, post-publication support). A real-time dashboard shows each step as it happens.

```
Lead researcher ──► Research analyst ──► CRM qualification ──► Outreach agent ──► Review queue (a person approves)
 discover + enrich     services + fit        dedupe + rules         draft (streamed)     nothing is sent automatically
```

## Stack

| Part | Technology |
| --- | --- |
| API | Node.js 20.12+, Fastify 5, TypeScript (strict, ESM), zod, Prisma 6 + PostgreSQL 16, pino |
| LLM | official `openai` SDK: function calling (researcher), `zodResponseFormat` (analyst), streaming (outreach) |
| Discovery | OpenAlex, Crossref, PubMed E-utilities, ROR (institution domain + country) |
| Enrichment | Tavily or Serper search, undici + cheerio, Playwright Chromium (fallback for JavaScript pages), libphonenumber-js, `node:dns` MX checks |
| Dashboard | Next.js 14 (App Router), TypeScript, Tailwind CSS 3 |
| Real time | Server-Sent Events. Every agent action is saved to `agent_events` and streamed. No polling. |

## Folder structure

```
lead-agents/
├── docker-compose.yml          PostgreSQL 16 on host port 5434
├── package.json                workspace scripts (pnpm)
├── pnpm-workspace.yaml
├── server/                     Fastify API + agents
│   ├── .env.example
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── migrations/         initial migration
│   ├── src/
│   │   ├── index.ts            server entry
│   │   ├── config.ts           env validation (zod)
│   │   ├── agents/
│   │   │   ├── researcher/
│   │   │   │   ├── discovery.ts    Step A: OpenAlex, Crossref, PubMed, ROR
│   │   │   │   └── enrich.ts       Step B: tool-calling loop + evidence ledger
│   │   │   ├── analyst.ts          Agent 2 (zodResponseFormat)
│   │   │   ├── qualifier.ts        Agent 3 (dedupe, DB write)
│   │   │   ├── qualification-rules.ts  pure rules (tested)
│   │   │   ├── outreach.ts         Agent 4 (streamed draft)
│   │   │   └── draft-rules.ts      pure draft rules (tested)
│   │   ├── demo/scenario.ts    demo replay through the real pipeline
│   │   ├── events/             event bus (persist + stream), agent card state
│   │   ├── lib/                fetcher (robots, rate limit, cache), extract, contact, search, mailer ...
│   │   ├── orchestrator/       pipeline, queues, pause/stop control, run manager
│   │   └── routes/             REST API + SSE stream
│   └── tests/                  vitest: extraction, obfuscation, validation, rules, PubMed parsing
└── web/                        Next.js 14 dashboard
    ├── app/                    layout, page, globals.css
    ├── components/             AgentTeam, ActivityFeed, LeadsPanel, EvidenceDrawer, ReviewQueue, RunControls
    └── lib/                    API client, SSE hook (useLive), types, formatting
```

## Setup

Requirements: Node.js 20.12 or newer, pnpm, Docker.

```bash
cd lead-agents

# 1. Install dependencies (also runs `prisma generate`)
pnpm install

# 2. Chromium for JavaScript-rendered faculty pages
cd server && npx playwright install chromium && cd ..

# 3. Configuration
cp server/.env.example server/.env          # then edit server/.env
cp web/.env.example web/.env.local    # only if the API is not on http://localhost:4000

# 4. Database
pnpm db:up          # docker compose up -d postgres
pnpm db:migrate     # prisma migrate deploy

# 5. Run API (port 4000) and dashboard (port 3000)
pnpm dev
```

Open http://localhost:3000 and sign in.

### Sign-in

The dashboard and every API route need a signed-in account; only `GET /api/health` and `POST /api/auth/login` are open.

- **First account:** set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 10 characters) in `server/.env`. When the users table is empty, the next API start creates that account. You can remove `ADMIN_PASSWORD` from `.env` afterwards.
- **More accounts, or a password reset:** `pnpm --filter @macwill/lead-server user:create someone@example.com "Their Name"` (asks for the password; a reset signs that account out everywhere). `user:list` and `user:delete <email>` list and remove accounts.
- **Sessions:** an HttpOnly, `SameSite=Lax` cookie (`mw_session`) holding a random token; the database stores only its SHA-256. "Keep me signed in" lasts `SESSION_DAYS` (30), otherwise `SESSION_HOURS` (12). Passwords are hashed with scrypt.
- **Protection:** state-changing requests must carry `X-Requested-With: lead-agents` (blocks cross-site form posts), and failed sign-ins are throttled per IP and per email (15-minute lockout).
- Open the dashboard and the API on the same host name (as `lib/api.ts` does by default): the cookie set by port 4000 is what lets port 3000 serve pages.

Production build: `pnpm build`, then `pnpm --filter @macwill/lead-server start` and `pnpm --filter @macwill/lead-web start`.

Checks: `pnpm typecheck` and `pnpm test`.

### Demo mode (no API keys)

If `OPENAI_API_KEY`, `OPENAI_MODEL` or `CONTACT_EMAIL` is missing (or `DEMO_MODE=true`), runs use demo mode. Demo mode replays fictional authors at fictional institutions (reserved `.example` domains) through the real pipeline: the dedupe and qualification rules really run against the database, the cards, feed, table, drawer and review queue all work, and one author deliberately shows up twice so you can see a duplicate being skipped. Demo leads are marked "demo", and approving a demo draft never sends an email. Only Postgres is needed.

Remove demo data: `POST /api/demo/reset` while signed in (the request needs the session cookie and the `X-Requested-With: lead-agents` header).

### Live mode

Set in `server/.env`:

- `OPENAI_API_KEY`, `OPENAI_MODEL`: any chat model with function calling and structured outputs.
- `CONTACT_EMAIL`: the MacWill mailbox published in the crawler User-Agent and sent to OpenAlex/Crossref.
- `SEARCH_PROVIDER` (`tavily`, `serper` or `openai`) and `SEARCH_API_KEY` (not needed for `openai`): needed for faculty, department, lab and open-web page search. Without it, enrichment uses only the article page, PubMed and ORCID.
- `OPENALEX_API_KEY` (recommended): a free key from openalex.org/settings/api. Without it OpenAlex gives this whole network a shared budget of about 100 searches a day, which a LinkedIn run uses up quickly. When a quota runs out the run says so once and carries on with the other sources (a LinkedIn run stops matching new profiles and finishes the authors in hand).
- `SMTP_*`: needed for **Approve & send**. Without SMTP, drafts stay pending.
- `BANNED_NAMES`: comma-separated names from the "Our Authors" section of macwillpublishers.com. Drafts containing any of them are blocked.

### WhatsApp Business (optional)

Settings → **WhatsApp** connects a WhatsApp Business number through Meta's Cloud API. When it is switched on,
approving a draft sends the email and then a WhatsApp message to the same author.

1. In Meta for Developers, create an app with the WhatsApp product, and note the **phone number ID** (and the
   WhatsApp Business account ID, which lets *Test connection* check the template).
2. Create a **permanent System User token** with `whatsapp_business_messaging` (the temporary token expires in 24 hours).
3. In WhatsApp Manager, create a **template** (category Marketing) with `{{1}}`, `{{2}}`… variables and wait for approval.
   Map each variable to a lead field (first name, paper title, journal…) on the settings page.
4. Save, *Test connection*, *Send a test message* to your own number, then switch **Send on WhatsApp** on.

WhatsApp only goes to authors who agreed: a reviewer switches on **Agreed to WhatsApp** in the lead's details, or the
author replied by email. A number printed on a web page is not an opt-in, and messaging people who did not agree gets
the business number blocked. Everyone else gets the email only. A WhatsApp failure never undoes the email; it is shown
in Activity and on the settings page. The token is stored encrypted like SMTP passwords.

### Social accounts (optional)

Under **Social & marketing** each brand connects its accounts; the agents only draft, and nothing is
published or sent until you approve it.

- **Facebook + Instagram** (Connections → Meta): a Page ID and a System User token. Ads need an ad
  account too; posts and the inbox do not. The token needs `pages_show_list`, `pages_manage_posts`,
  `pages_read_engagement`, `pages_manage_engagement`, `pages_messaging`, `instagram_basic`,
  `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_messages` (and
  `ads_management` for ads). Messaging permissions need Meta's app review for people outside your team.
- **LinkedIn** (Connections → LinkedIn): set `LINKEDIN_CLIENT_ID` / `LINKEDIN_CLIENT_SECRET` from a
  LinkedIn app with *Sign In with LinkedIn using OpenID Connect* and *Share on LinkedIn*, add
  `LINKEDIN_REDIRECT_URL` to the app's redirect URLs, then press **Connect LinkedIn**. Posting as a
  company page and answering its comments needs LinkedIn's *Community Management API* approval
  (`LINKEDIN_PAGES=true`). LinkedIn offers no API for DMs, connection requests or comments on other
  people's posts, and forbids automating them, so the agents do not do these.

What the agents do with them:

- **Content calendar**: the AI writes posts for Facebook, Instagram, your LinkedIn profile and the
  LinkedIn page; approved posts go out at their time.
- **Inbox**: every `INBOX_SYNC_MINUTES` (or on **Check now**) new comments and messages are fetched;
  the Social replier tags each (lead, question, complaint, praise, spam) and drafts an answer in the
  person's language. You edit and press **Approve and send**. Spam gets no draft. Meta accepts
  message replies only within 24 hours of the person's last message.

## How the agents work

**Sub-agents.** Each agent can run several sub-agents in parallel, each on its own live card in the dashboard (author, current action, elapsed time, last steps, contacts found):

| Agent | Sub-agents | Setting |
| --- | --- | --- |
| Lead scout | runs every topic × source search (OpenAlex, Crossref, PubMed) in parallel and searches the next page ahead while researchers work. Emails printed in a PubMed record become verified contacts on the spot (MX check, no generic mailboxes): every such author of the paper is a lead, and goes straight to the Phone hunter without any researcher search ("fast lane") | `SCOUT_CONCURRENCY` (default 4) |
| Lead researcher | finds the email of authors the scout could not contact (and records any phone it sees) | `RESEARCH_CONCURRENCY` (default 4), or per run in **Start run** |
| Phone hunter | searches every author who has no personal phone: ClinicalTrials.gov, the author's profile, the open web (CVs, clinic pages). It may not finish before trying those sources; when no number is published, the lead goes on with its email | `PHONE_CONCURRENCY` (default 3), per run in **Start run**; `0` = researchers hunt phones themselves |
| Research analyst | scores fit and matches services | `ANALYST_CONCURRENCY` (default 2) |
| CRM qualification | one only, so dedupe sees every earlier lead | — |
| Outreach agent | writes drafts | `OUTREACH_CONCURRENCY` (default 2) |

More sub-agents find leads faster but send more requests to the model at once; with a local model, keep the total near the number of parallel slots your server has.


### 1. Lead researcher

**Step A: discovery (Lead scout).** For each topic, recent papers from OpenAlex (uses the `is_corresponding` flag), Crossref (first author with an affiliation) and PubMed (every author whose own affiliation prints an email, up to 4 per paper, otherwise the last author), all searched in parallel. The same paper + author found by several sources is merged into one record. Captures author name, institution, institution domain (OpenAlex institution homepage or ROR), country, ORCID, OpenAlex ID, paper title, DOI, journal and date. Authors are de-duplicated by paper + author. Authors already in the CRM are skipped before any page is fetched.

**Step B: contact enrichment.** An OpenAI tool-calling loop with `search_web`, `fetch_page`, `fetch_page_rendered`, `get_orcid_public`, `get_pubmed_affiliation`, `get_article_page`, `get_clinical_trials_contacts`, `record_contact` and `finish`. Source priority: article page via DOI (corresponding-author line), PubMed affiliation, public ORCID record, faculty profile (at most two searches restricted to the institution domain), department directory and lab page. If the phone is still missing, it then tries ClinicalTrials.gov (registry API: trial records print the investigator's phone next to their name) and the open web (hospital profiles, CVs, conference pages). PDFs are read as text (`unpdf`). A site that cannot be reached is reported as unreachable, not as a robots.txt refusal. It stops once a personal email and phone are both recorded.

Extraction (`server/src/lib/extract.ts`) reads `mailto:` and `tel:` links, JSON-LD `Person`, and visible text, and decodes `name [at] uni [dot] edu`, `name(at)uni.edu`, `name AT uni DOT edu`, HTML entities, CSS-reversed text and simple script reversal or concatenation.

**No invented contacts.** Every page the researcher reads goes into an evidence ledger. `record_contact` is checked in code, not trusted from the model:
- the exact email or phone must appear in the ledger entry for the cited URL, so values the model guesses, builds from a pattern (`first.last@domain`) or "remembers" are rejected;
- it must belong to the author (name in the address, or printed next to the author's name, or on their own profile page);
- fax numbers are refused, and the phone must pass `isValid()` after E.164 normalisation with the institution's country;
- email syntax plus `dns.resolveMx` set `emailVerified`; a domain outside the institution and not a known academic or personal domain sets `domainMismatch`;
- role mailboxes (`info@`, `office@`, `admin@` ...) and switchboards set `isGeneric`, and a personal contact is preferred;
- the source URL and type (`ARTICLE | PUBMED | ORCID | FACULTY_PAGE | DEPT_DIRECTORY | LAB_PAGE | CLINICAL_TRIAL | WEB_PAGE`) are stored.

**Politeness** (`server/src/lib/fetcher.ts`): robots.txt honoured for every page, at most one request per second per host, a descriptive User-Agent with the contact address, login and SSO pages refused, Google Scholar and LinkedIn never fetched, pages cached for 7 days in `page_cache`, at most 6 page fetches per author.

**LinkedIn connector** (`server/src/lib/linkedin.ts`): every lead that will be saved is looked up through the search provider's index of public profiles (`site:linkedin.com/in`). Only what the search result shows is kept: profile URL, headline and location, with a `high` / `medium` confidence and the reasons for the match. A match needs the name plus a second signal (institution, academic role or country); when two profiles fit equally the lead is left unmatched. linkedin.com is never fetched or logged into: LinkedIn's terms forbid automated access. Leads already in the CRM are looked up with **Find LinkedIn profiles** on the Leads page (`POST /api/linkedin/backfill`), one lead with `POST /api/leads/:id/linkedin`. Turn it off with `LINKEDIN_LOOKUP=false`.

**LinkedIn agent** (`server/src/agents/linkedin/scout.ts`, the first of five agent cards): choose **Find authors on → LinkedIn** in Run settings (live mode). For every niche and country the agent searches public LinkedIn profiles, keeps academic and clinical ones, and ties each to an OpenAlex author record (found through the free OpenAlex autocomplete plus one filter call: same name plus the same institution, or the same country and field) to get their latest paper. Profiles with no publication record are dropped. Matched authors go to the Lead researcher for a published email or phone, then to the analyst and qualifier; each is saved with `discoverySource = linkedin`, its profile and the reasons for the match. Authors with no contact found are saved as NEEDS_CONTACT. In paper runs the same agent attaches a LinkedIn profile to every lead. Playwright runs only when `fetch_page` found no contacts on a JavaScript-heavy page. Every search and fetch is an event.

### 2. Research analyst

Structured output via `zodResponseFormat`: `{ relevantServices, evidence: [{claim, sourceUrl}], fitScore, reasoning }`. Signals computed in code (non-native-English region, days since publication, book author) guide the service choice. Claims citing a URL that was never fetched are dropped, and with no valid evidence the fit score is capped at 30.

### 3. CRM qualification

Dedupe on lowercase email, E.164 phone, ORCID, OpenAlex author ID, DOI + author, and fuzzy name + institution (fastest-levenshtein similarity ≥ 0.92). Duplicates are logged and never inserted.

| Result | When |
| --- | --- |
| `QUALIFIED` | at least one usable contact with its source URL (a personal, MX-valid email or a personal phone, not a switchboard), fit ≥ 60, not suppressed, not contacted in the last 180 days. A missing email or phone stays listed in `missingFields`. |
| `NEEDS_CONTACT` | fit is fine but email or phone is missing, generic or MX-invalid. `missingFields` lists the gaps. Never dropped: **Re-enrich** searches again. |
| `REJECTED` | fit below 60, suppressed, or contacted in the last 180 days, with the reason |

### 4. Outreach agent

Runs only for `QUALIFIED` leads that have an email (phone-only leads get no draft: phone outreach needs an opt-in). Streams a draft (max 120 words above the footer) built only from the author's paper and the analyst's evidence. It names the paper title, offers 1–2 services, and gets a footer appended in code with MacWill's address (1150 NW 72nd Ave Tower 1 Ste 455 #18787, Miami, FL 33126) and an unsubscribe line. `checkDraft` blocks publisher or index names (Wiley, Elsevier, Scopus ...), acceptance promises, `BANNED_NAMES`, a missing title, address or unsubscribe line, and drafts over the word limit. A breaking draft is rewritten once, then flagged for the reviewer. The same check runs again when a draft is edited and before it is sent.

## Rules enforced by the system

- **Nothing is sent automatically.** Drafts stay `PENDING_REVIEW` until a person clicks **Approve & send**. The lead then becomes `CONTACTED`.
- **Phone and WhatsApp** outreach needs an explicit opt-in (`phoneOptIn`) or an earlier email reply (`repliedAt`), plus an approved template. A listed number is not consent, and most university numbers are department landlines. The dashboard shows this on every lead, and the system offers no phone or WhatsApp sending.
- **Suppression:** "Add to suppression list" in the evidence drawer (address or whole domain). Suppressed addresses are rejected and never emailed.

## API

| Method | Path | |
| --- | --- | --- |
| POST | `/api/auth/login` | `{ email, password, remember? }`: sets the session cookie. Open. |
| GET | `/api/auth/me` · POST `/api/auth/logout` | signed-in account; sign out |
| POST | `/api/auth/password` | `{ current, next }`: change password, signs out other browsers |
| GET | `/api/stream` | SSE: `hello`, `event`, `agent`, `run`, `lead`, `draft`, `token`. Supports `Last-Event-ID`. |
| GET | `/api/state` | agent cards, current run, live readiness, defaults |
| POST | `/api/runs/start` | `{ mode?, topics?, countries?, maxLeads?, sinceDays? }`: in live mode `maxLeads` (default 20) is the lead target. The run keeps reading more result pages until that many leads are qualified, then stops by itself. Authors with neither email nor phone are skipped. |
| POST | `/api/runs/pause` · `/resume` · `/stop` | run controls |
| GET | `/api/events?agent=&limit=&before=` | persisted agent events |
| GET | `/api/leads?status=` · `/api/leads/:id` | leads, lead detail with drafts and history |
| POST | `/api/leads/:id/reenrich` | re-enrich a `NEEDS_CONTACT` lead |
| POST | `/api/leads/:id/suppress` | `{ reason?, scope: 'email' \| 'domain' }` |
| GET | `/api/stats` | totals and % of leads with email, phone and both |
| GET | `/api/drafts?status=` | review queue |
| PATCH | `/api/drafts/:id` | edit `{ subject, body }` (rules re-checked) |
| POST | `/api/drafts/:id/approve` · `/reject` | approve & send, or reject |
| POST | `/api/demo/reset` | delete demo runs, leads and events |

Every route except `/api/health` and `/api/auth/login` returns `401` without a valid session. Over a network, serve both ports behind HTTPS so the cookie gets the `Secure` flag.

## Notes

- Draft tokens are streamed live but not saved one by one. The finished draft, and its start and completion, are saved.
- After a server restart, unfinished runs are marked `FAILED` and half-written drafts `FAILED`.
- `docker compose` uses host port 5434 so it does not clash with the parent project's Postgres (5433) or a local one on 5432.
