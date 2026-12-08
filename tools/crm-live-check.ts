/**
 * Live check against the real Laravel CRM: proves the Node HMAC is accepted by
 * the PHP verifier and that the agent routes answer. Read-only by construction —
 * it only calls getLead and the idempotency lookup, so it cannot mail anyone or
 * move a lead's status.
 *
 *   pnpm exec tsx tools/crm-live-check.ts [leadId]
 */
import { createCrmClient } from '../src/crm/client.js';
import { env } from '../src/config/env.js';

const results: string[] = [];
let failures = 0;

function check(name: string, ok: boolean, detail: string): void {
  if (!ok) failures += 1;
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}
pp
const baseUrl = env.CRM_BASE_URL;
if (!baseUrl) {
  console.error('CRM_BASE_URL is not set in .env');
  process.exit(1);
}

const crm = createCrmClient({ baseUrl, secret: env.CRM_EVENT_SECRET });
const leadId = process.argv[2] ?? '1';

// 1. An unsigned request must be refused, otherwise the middleware is not on the route.
const unsigned = await fetch(`${baseUrl}/api/agent/leads/${leadId}`, {
  headers: { 'content-type': 'application/json' },
});
check(
  'unsigned request rejected',
  unsigned.status === 401,
  `HTTP ${unsigned.status} ${JSON.stringify(await unsigned.json().catch(() => null))}`,
);

// 2. A correctly signed GET must return the lead.
try {
  const { lead } = (await crm.getLead(leadId)) as { lead: Record<string, unknown> };
  check(
    'signed getLead returns a lead',
    lead !== undefined && String(lead.id) === leadId,
    `id=${lead?.id} name=${JSON.stringify(lead?.name)} status=${JSON.stringify(lead?.lead_status)}`,
  );
} catch (error) {
  const body = error instanceof Error && 'status' in error ? JSON.stringify((error as { body?: unknown }).body) : '';
  check('signed getLead returns a lead', false, `${(error as Error).message} ${body}`.slice(0, 200));
}

// 3. A claim that was never made must report null, not crash.
try {
  const res = await crm.findSendByClaim('crm-live-check-nonexistent');
  check('lookup of unknown claim returns null', res === null, JSON.stringify(res));
} catch (error) {
  check('lookup of unknown claim returns null', false, (error as Error).message.slice(0, 200));
}

for (const line of results) console.log(line);
console.log(failures === 0 ? '\nCRM LIVE CHECK PASSED' : `\n${failures} CHECK(S) FAILED`);
// Setting the code rather than calling process.exit() matters: exit() abandons the
// keep-alive sockets fetch is still holding, and on Windows that aborts the process
// with 0xC0000409, so a fully passing run reported failure to any caller.
process.exitCode = failures === 0 ? 0 : 1;
