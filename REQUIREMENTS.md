# Macwill AI Sales Engine | First release requirements

The first release should take an academic prospect from **public research to a reviewed email in the existing CRM**. It has one Main Agent supervising four specialists. When a prospect replies, the sales team takes over in the CRM. Sales Conversation and Appointment Setter agents belong to a later phase.

## Required technology

| Area | What we will use |
| --- | --- |
| CRM and automation API | The existing Laravel CRM stores business records in MySQL. The separate automation service uses TypeScript, Node.js LTS and pnpm. Fastify receives CRM events over authenticated HTTPS. Zod validates event fields and AI output. |
| Agents and saved progress | LangGraph for TypeScript runs the Main Agent and four specialists. PostgreSQL saves each run's progress so it can resume after an interruption or a human decision. |
| Background work | BullMQ uses Redis to queue jobs and limit how many run at once. |
| Research and AI | The Lead Researcher uses OpenAlex, Crossref, PubMed and public faculty pages. The Research Analyst and Outreach Agent call Claude through the Anthropic TypeScript SDK. |
| Email | Nodemailer sends approved messages through cPanel SMTP. ImapFlow reads replies through cPanel IMAP. |
| Deployment and checks | Docker Compose runs the automation on a separate Linux host. Vitest checks behavior in tests. Pino records errors and run IDs so the operator can trace a failed step. |

## Implementation plan

1. **December 5, 2026 — build the foundation.** Set up the TypeScript project with pnpm, start Fastify, PostgreSQL and Redis locally, and add one BullMQ worker. Agree on a sample lead event with the Laravel developer. Test it locally while staging access is prepared.
2. **Connect the CRM and the four agents.** Run one researcher through discovery, analysis and qualification in staging. After Laravel saves the lead, send its event to Fastify. The first full workflow should end with a personalized draft waiting for a person in the CRM.
3. **Test approval, sending and recovery.** Send an approved draft to the test mailbox, match its reply and run the recovery checks below. Then run the 20-researcher pilot.

**Day-one check:** Fastify reports that the service is ready. Submit the same authenticated sample event twice and verify that one worker job completes. Submit an event with a missing lead ID and verify that Fastify rejects it before it enters the queue.

## Business scope

- Start with **20 researchers from the UAE and Saudi Arabia**. Expand to Qatar, Kuwait, Bahrain, Oman and Jordan after the pilot. The longer-term target is **100–200 qualified leads per day**. Track discovered leads, qualified leads and emails sent as separate counts.
- Look for professors, doctors, PhD researchers and other active academics. Match their public work to journal selection and publication assistance, editing and proofreading, paper formatting, submission assistance or academic book publishing.
- Support English and Arabic. Use a known preference or evidence from a professional profile. Ask a reviewer when the language is unclear.
- A staff member approves every outbound message, including follow-ups, during this phase. WhatsApp requires recorded permission for that channel. Meta advertising is a later project.

## What each agent needs and must produce

| Agent | What it needs | Required result |
| --- | --- | --- |
| **Main Agent** | A run ID, saved progress, allowed next steps and CRM review decisions. | Assign each step, validate its result, record progress and recover temporary failures. When human judgment is needed, show the issue and resume the affected lead after a recorded decision. |
| **1. Lead Researcher** | Target countries, academic disciplines, access to research sources and permitted faculty directories. | Return name, role, institution, country, public profile, publication identifiers and sources. Record where and when a professional email or phone was found. Mark missing details explicitly. |
| **2. Research Analyst** | Candidate profile, publication metadata and Macwill's approved service descriptions. | Return a short summary, one relevant publication with its source, a suggested service and a reason. Flag weak evidence or a possible author mismatch for review. Present service interest as a suggestion until the prospect confirms it. |
| **3. CRM & Qualification** | Research results, CRM API access, agreed scoring rules and current contact restrictions. | Match an existing lead or create one, save the evidence and score, and return the CRM lead ID and status. Route uncertain matches to review. Record qualified leads with missing contact details so they can be researched again. |
| **4. Outreach** | A saved, qualified CRM lead, an eligible channel, research evidence and approved company wording. | Prepare a short, personalized draft. Record the exact recipient, channel and version for approval. Send the approved version, log the outcome and stop pending follow-ups on a reply or opt-out. Route replies to a person. |

For example, two faculty members can have the same name. The CRM agent should compare author identifiers, institution and source evidence. A reviewer resolves a doubtful match before any message is prepared. A public phone number supplies a contact detail. WhatsApp permission needs its own record.

## What Macwill and its developers must provide

| Owner | Needed for the first release |
| --- | --- |
| Macwill sales lead | Target disciplines, qualification criteria and score threshold, service descriptions, approved claims, sample English and Arabic messages, follow-up timing, and staff responsible for approvals and replies. |
| Laravel developer | A staging CRM, existing lead field definitions, a restricted API credential, duplicate matching rules, an approval screen and the CRM operations below. All access to business records goes through Laravel. |
| Research and AI setup owner | OpenAlex API key, access to Crossref and PubMed, permitted institutional sources, Anthropic API key and a usage budget. Set provider limits and record AI cost per qualified lead during the pilot. |
| Mailbox administrator | A cPanel test mailbox, SMTP and IMAP settings, TLS configuration, sending limits and a company sender address. Confirm SPF, DKIM and DMARC for the sending domain before live outreach. |
| Automation developer and operator | TypeScript service, staging and production environments, database and queue storage, secret management, backups, alert destination and a named person who handles failed jobs. Agree on retention, recovery time and acceptable downtime with Macwill. |
| WhatsApp channel owner, when enabled | Select the connector and supply a business number, channel credentials, consent records and channel-specific send limits. Each consent record needs its source, date, permitted purpose and withdrawal status. |

## Contract with the existing Laravel CRM

These are required capabilities. The Laravel developer can map them to existing routes and tables.

1. **Find or save a lead.** Accept a stable request key and research evidence. Return the lead ID, qualification and channel eligibility. Repeating the request must return the same lead. Preserve staff edits, prior contact history and opt-outs.
2. **Start outreach after save.** Emit an event after an eligible lead is committed, including eligible leads added by staff. Store the event with the change so a temporary outage cannot lose it. Give each event an ID. A repeated event or routine lead update must not create another introduction.
3. **Review a draft.** Show the recipient, source, service suggestion and message together. Let a reviewer edit, approve or reject. Record who decided, when and which version they saw. A change to the recipient, channel or content requires fresh approval.
4. **Claim and record a send.** Immediately before sending, check current approval, version, channel eligibility, replies and opt-outs. Grant one worker the send attempt in a single database operation. Record accepted, failed or delivery unknown. Record later bounces against the same attempt.
5. **Handle replies and exceptions.** Attach mailbox replies to the correct lead using message identifiers where possible. Flag uncertain matches for staff. Record opt-outs and block future sends. Show failed steps and let authorized staff resolve, retry or close them with an audit entry.

## Human review and recovery

| Situation | Expected behavior |
| --- | --- |
| Research provider times out or limits requests | Wait and retry the affected step within a set limit. Keep completed work. Escalate repeated failures and show the provider and reason. |
| A worker stops or a CRM event arrives twice | Resume from saved progress. Use the original operation ID to prevent a second lead, introduction or send claim. |
| A reviewer edits or rejects an email | Send only a version with a current approval. A rejected draft stays closed unless staff request another draft. |
| An email may have been accepted before a crash | Hold the attempt for review. An operator checks provider evidence and records the outcome before any resend. |
| A reply or opt-out arrives during a scheduled follow-up | Update the CRM, cancel pending follow-ups and check the latest status again when claiming a send. Hand the reply to sales. |
| A credential expires or the same code error repeats | Pause the affected integration, alert its owner and show which runs are waiting. The operator repairs it and resumes the jobs from saved progress. |

## How we accept the pilot

- **Research quality.** Run the 20-person pilot. A reviewer can trace each draft's research claim to its source. Missing contacts and uncertain identities have a visible status. Record how many candidates qualify and why the others did not.
- **End-to-end email.** Use a test recipient. A qualified CRM lead produces one draft. Verify that approval releases the intended version, cPanel accepts it, and a reply appears on the lead and stops its follow-up.
- **Human control.** Test rejection, an edit after approval, an opt-out and a phone number without WhatsApp consent. Check the CRM audit history and confirm each blocked message stays unsent.
- **Recovery.** In staging, repeat a CRM event, run two workers against one approved draft, restart a worker and simulate a lost mail-server response. Expect one lead, one introduction, one send claim and a review task for the uncertain send.
- **Capacity.** Use saved test records and a test mail transport to simulate a day with 200 qualified leads. Measure queue delay, failures and AI cost. Check actual provider quotas and the team's daily review capacity before raising live volume.
- **Operations.** Restore a staging backup, replay pending work, verify that an alert reaches the operator and check logs for exposed secrets. Record the observed recovery time and compare it with the target agreed with Macwill.

The pilot is ready for controlled use when the team can approve a real draft, trace its evidence, and recover an interrupted run without losing the lead or sending a duplicate. Implementation choices are in the [tech stack](TECH_STACK.md).
