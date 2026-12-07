# Macwill AI Sales Engine requirements checklist

## Accounts, access and business details for the email pilot

- [ ] **Claude AI access.** Create an Anthropic API key for Macwill, make sure API credits or billing are active, and set a usage budget. The Research Analyst and Outreach Agent will use this key through the Anthropic TypeScript SDK.
- [ ] **Research sources.** Get a free OpenAlex API key. Use Crossref and PubMed public access for the pilot and university faculty pages to confirm professional contact details.
- [ ] **CRM access.** Ask the Laravel developer for the test CRM URL, a restricted API token, the lead fields and one sample lead with dummy data. Laravel and MySQL hold the business records.
- [ ] **CRM integration.** Provide API access to find, create and update leads, check for duplicates, store drafts and record sends and replies. Set up authenticated events so the automation knows when a lead is ready or a draft is approved.
- [ ] **Company email.** Ask the hosting admin for a cPanel test mailbox, its login, SMTP and IMAP server names, ports, encryption settings and sending limits. Confirm SPF, DKIM and DMARC before live outreach.
- [ ] **Sales information.** Provide target subjects for the first 20 researchers in the UAE and Saudi Arabia, lead qualification rules, approved service descriptions, English and Arabic wording, sender signature and follow-up timing.
- [ ] **Human review.** Name the person who will edit, approve or reject each outgoing message in Laravel, review uncertain matches and handle replies. Record opt-outs and stop pending follow-ups when someone replies or opts out.

## Software the developer will set up

- [ ] **Automation service.** Use TypeScript, Node.js LTS and pnpm. Use Fastify for the API and Zod to check incoming CRM events and AI output.
- [ ] **Agent workflow.** Use LangGraph for one Main Agent supervising four specialists: Lead Researcher, Research Analyst, CRM & Qualification, and Outreach.
- [ ] **Saved progress and jobs.** Use PostgreSQL to save the last completed step for each lead. Use BullMQ and Redis to queue jobs and retry temporary failures.
- [ ] **Email and testing.** Use Nodemailer to send approved email, ImapFlow to read replies, Vitest to test the workflow and Pino to log failures. Test a repeated CRM event, a worker restart and an approved email and reply using the test mailbox.

## Before production

- [ ] **Hosting and operations.** Prepare a separate Linux server with Docker Compose, HTTPS, secure credential storage, backups and failure alerts. Name the operator who will handle alerts and test a backup restore.

## Later, when WhatsApp is enabled

- [ ] **WhatsApp access.** Choose OpenWA or the official WhatsApp Business Platform. Provide a business number, connector credentials and a CRM record of each recipient's WhatsApp opt-in.
