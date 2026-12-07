/**
 * Drives one lead through the real stack: CRM read, signed event intake, queue,
 * graph, approval, and the CRM write path. Nothing is mocked.
 *
 *   pnpm exec tsx tools/live-run.ts publish <leadId>
 *   pnpm exec tsx tools/live-run.ts approve <eventId> [reject]
 *
 * Intended for a synthetic lead whose address cannot be delivered to; the send
 * branch really does attempt SMTP against the CRM's configured sender.
 */
import { createHash, createHmac } from 'node:crypto';
import { createCrmClient } from '../src/crm/client.js';
import { env } from '../src/config/env.js';

const [command, argument, mode] = process.argv.slice(2);
const api = `http://127.0.0.1:${env.PORT ?? 3000}`;

const sign = (body: string): Record<string, string> => {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return {
    'content-type': 'application/json',
    'x-macwill-timestamp': timestamp,
    'x-macwill-signature': createHmac('sha256', env.CRM_EVENT_SECRET)
      .update(`${timestamp}.${body}`)
      .digest('hex'),
  };
};

if (command === 'publish') {
  if (!argument) throw new Error('publish needs a lead id');
  const crm = createCrmClient();
  const { lead } = await crm.getLead(argument) as { lead: Record<string, unknown> };
  const eventId = `live-${createHash('sha1').update(`${lead.id}-${Date.now()}`).digest('hex').slice(0, 12)}`;
  const body = JSON.stringify({
    eventId,
    eventType: 'lead.eligible',
    occurredAt: new Date().toISOString(),
    lead,
  });

  const res = await fetch(`${api}/events/lead`, { method: 'POST', headers: sign(body), body });
  console.log(`lead ${lead.id} "${lead.name}" <${lead.email}> status=${lead.lead_status}`);
  console.log(`event ${eventId} -> HTTP ${res.status} ${JSON.stringify(await res.json())}`);
  console.log(`\nnext: pnpm exec tsx tools/live-run.ts approve ${eventId}`);
} else if (command === 'approve') {
  if (!argument) throw new Error('approve needs an event id');
  const body = JSON.stringify({
    decision: mode === 'reject' ? 'rejected' : 'approved',
    by: 'live-run',
  });
  const res = await fetch(`${api}/approvals/${argument}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(env.APPROVAL_API_TOKEN ? { authorization: `Bearer ${env.APPROVAL_API_TOKEN}` } : {}),
    },
    body,
  });
  console.log(`approve ${argument} -> HTTP ${res.status} ${JSON.stringify(await res.json())}`);
} else {
  console.error('usage: tsx tools/live-run.ts publish <leadId> | approve <eventId> [reject]');
  process.exit(1);
}
// Letting the process drain instead of calling exit(0) avoids the Windows
// keep-alive abort that turns a successful run into a nonzero exit.
process.exitCode = 0;
