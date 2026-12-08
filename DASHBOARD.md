# Research operations dashboard

Open `/dashboard` on the research API (local preview: http://127.0.0.1:3100/dashboard).
Connect using the configured `APPROVAL_API_TOKEN`; the browser keeps it only in memory. Do not put it in URLs or screenshots.

The dashboard polls every five seconds and exposes read-only monitoring: agent stages, run status, notes, task queue, blockers and daily model usage. Run and task lists show the latest 100 records; aggregate run counts cover all records. Agent cards filter by the last recorded stage. Approvals remain in the CRM.

The **Start agents** control is the one write action on the page: it queues a discovery run through `POST /workflow/discover`. Countries are offered as checkboxes taken from the approved `COMPANY_POLICY_JSON`, never typed. Each click generates a fresh `requestId`, because the queue deduplicates on it and a reused id would enqueue nothing. The button stays disabled until an operator token is connected and the policy reports as approved, and its tooltip carries the blocking reason. After a start, polling accelerates to every two seconds for ninety seconds; it never sends or approves anything itself.

Deployment: run `npm run build`, `npm run migrate`, then restart the API and existing workflow worker with the updated build. Do not start an extra production worker solely to preview the UI. Development watch processes reload changes automatically.

Migration 005 adds `workflow_activity`. Workers publish stage changes and a heartbeat every 15 seconds. Activity older than 60 seconds is unconfirmed, never displayed as live. Existing runs gain stage information when processed by an updated worker; completed older runs retain their recorded notes. Notes are saved when a workflow invocation returns, not after every stage.

Validation: `npm run typecheck`, `npm test`, `npm run build`. `tools/dashboard-ui-check.cjs` uses an isolated API fixture in the browser for layout and state checks; it expects the API on 127.0.0.1:3100 and intercepts `/dashboard/data` and `/workflow/discover` in the page, so no workflow work is ever queued by the check. Its screenshots are test data, not actual runs. Its local browser paths may need adjustment on other machines.
