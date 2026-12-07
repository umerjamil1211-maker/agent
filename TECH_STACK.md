# Macwill AI Sales Engine | Tech stack

Macwill will build one custom TypeScript service with **one Main Agent and four specialist agents**. The Main Agent controls the order of work and recovery. The sales team uses the existing **Laravel CRM with MySQL** for leads, approvals and replies. The automation service runs and deploys separately. It calls Laravel's authenticated HTTPS API to read and save business records. Laravel sends events back to the automation service's **Fastify** API.

## How one lead moves through the system

| Step | Who acts | What the next person or agent receives |
| --- | --- | --- |
| 1 | The Main Agent starts a search. The Lead Researcher finds an academic. | A candidate with a public profile, publication links and available work contact details. |
| 2 | The Research Analyst checks the evidence. | A short research summary, a possible Macwill service and the reason it fits. |
| 3 | The CRM & Qualification Agent checks identity, duplicates and fit. | Laravel saves or updates the lead. A qualified lead with an eligible contact can enter outreach. |
| 4 | The Outreach Agent reads the saved CRM record and prepares a draft. | The CRM shows the recipient, evidence and exact draft to a reviewer. |
| 5 | The reviewer edits, approves or rejects the draft. | The Main Agent resumes the same run. Outreach sends the approved version and records the result. Replies go to the team. |

The Main Agent follows rules written in TypeScript. Claude helps interpret publications and write drafts. Code checks permission to send, records approval and decides whether a failed step can be retried. Workers are background processes that run this code. Adding workers increases capacity without adding new agent roles.

## Final technology choices for the email pilot
 
| Part | Selected technology | Why it is here |
| --- | --- | --- |
| Application | TypeScript in strict mode, Node.js LTS, pnpm | One language across the API, agents and workers. Pin a supported runtime and dependencies for repeatable releases. [Node.js releases](https://nodejs.org/en/about/previous-releases) |
| Workflow | LangGraph for TypeScript with a PostgreSQL checkpointer | A checkpoint remembers the last completed step for each lead. The workflow can wait for a CRM reviewer without keeping a worker busy. [Persistence](https://docs.langchain.com/oss/javascript/langgraph/persistence) and [human review](https://docs.langchain.com/oss/javascript/langgraph/interrupts) |
| Background jobs | BullMQ and Redis | Schedule discovery, limit calls per provider and distribute work across workers. Keep the same operation ID when a job is retried. [BullMQ retry design](https://docs.bullmq.io/patterns/idempotent-jobs) |
| Service API | Fastify and Zod | Fastify exposes the health check and receives authenticated CRM events. Zod checks event fields and AI output before a worker uses them. |
| Research and writing | OpenAlex, Crossref, PubMed, public faculty pages and the Anthropic TypeScript SDK | Find authors and papers, confirm professional details, then give Claude the evidence needed for a summary or draft. [OpenAlex](https://help.openalex.org/) and [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) |
| Business records and review | Existing Laravel, MySQL and Laravel admin | Staff can review the lead, evidence, draft, consent and delivery history in one place. The Laravel developer owns these changes. |
| Email | Nodemailer over cPanel SMTP, ImapFlow over cPanel IMAP | Send approved email through the company mailbox and match replies to the lead. Staff can keep using Outlook. |
| Deployment and testing | Docker Compose, a separate Linux host, Vitest and a staging CRM | Run the API and workers from one versioned image. Test the full workflow using a test mailbox before live sends. |
| Operations | Pino structured logs, worker health checks, metrics and alerts | Find a failed run by its ID. Track queue age, provider errors, AI usage, drafts waiting for review and sends with an unknown result. |

**WhatsApp** belongs to the Outreach Agent when that channel is enabled. Keep its sending code behind a small connector so the rest of the workflow uses the same approval and consent checks. OpenWA and the official WhatsApp Business Platform were both discussed. The connector choice is open. Email is the first channel to test.

## Where information lives

| Store | What it owns | Recovery |
| --- | --- | --- |
| Laravel MySQL | Leads, source links, contact and consent records, draft versions, approvals, replies and send attempts. | Laravel commits a business change and its outgoing event together. An undelivered event stays available for another attempt. |
| Automation PostgreSQL | Run IDs, checkpoints, temporary research evidence, processed event IDs and work due. | Resume from a saved step. After Laravel accepts a lead, use its ID to read the current business record. Expire temporary evidence under Macwill's retention policy. |
| Redis | Queued work, delays and worker coordination. | Enable persistence. If a queue is lost, rebuild pending jobs from durable run records and unprocessed CRM events. |

## What happens when something breaks

Suppose the CRM saves a lead, but the connection drops before the agent receives the lead ID. The Main Agent retries that CRM operation with the same key. Laravel returns the saved lead ID. The Researcher can carry on with other leads while this one recovers.

Email needs different handling. Before sending, a worker claims the approved draft in Laravel. Only one worker can hold that claim. If the mail server may have accepted the message before the connection failed, mark the attempt **delivery unknown**. A reviewer checks the mailbox or provider logs before authorizing another attempt. A checkpoint alone cannot tell whether a mail server accepted an email.

## Running in production

- Start with separate API and worker processes on one automation host. Give research and sending separate queues and limits. Increase research workers when the queue grows. Keep mailbox, research API and AI usage limits in force across all workers.
- Give each integration a restricted credential. Keep secrets in the deployment secret store. Log run and lead IDs, error codes and timings. Redact credentials, contact details and message bodies.
- Use bounded retries with longer waits for temporary failures. Repeated failures create a review task with the step, reason and last safe action. A person handles broken credentials, disputed identities and code changes. Healthy leads continue.
- Back up the automation database and coordinate CRM backups with the Laravel developer. Test a restore, a worker restart and a release rollback in staging. A single automation host can have downtime during a host failure. Use measured queue delay and agreed uptime needs to decide when to add another host.

The companion [requirements document](REQUIREMENTS.md) lists what each team must provide and how to test the first release.
