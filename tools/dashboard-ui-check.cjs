const { chromium } = require('C:/Users/umerjamil/AppData/Local/Programs/Antigravity IDE/resources/app/node_modules/playwright');
const fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({ executablePath: 'C:/Users/umerjamil/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }); const errors = []; page.on('pageerror', e => errors.push(e.message));
  let fail = false; let policyless = false; const now = new Date().toISOString(); const statuses = ['running', 'awaiting_approval', 'blocked', 'sent'];
  const fixture = {
    runs: statuses.map((status, i) => ({ event_id: 'research-demo-' + i, lead_id: 'R-10' + i, status, notes: i ? ['lead_researcher: evidence collected', 'research_analyst: grounded analysis validated'] : [], last_error: i === 2 ? 'budget_limit' : null, created_at: now, updated_at: now })),
    tasks: statuses.map((status, i) => ({ id: 'task-' + i, event_id: 'research-demo-' + i, kind: 'lead', status: i === 2 ? 'blocked' : i === 0 ? 'pending' : 'done', attempts: 1, updated_at: now })),
    totals: statuses.map(status => ({ status, count: 1 })),
    activity: [{ event_id: 'research-demo-0', stage: 'lead_researcher', active: true, live: true, updated_at: now }, { event_id: 'research-demo-1', stage: 'human_review', active: false, live: false, updated_at: now }],
    usage: [], fetchedAt: now,
    policy: { approved: true, countries: ['AE', 'SA', 'QA'], minimumScore: 2, services: 10 }, policyReason: null,
  };
  await page.route('**/dashboard/data', route => route.fulfill({
    status: fail ? 503 : 200, contentType: 'application/json',
    body: JSON.stringify(fail ? { error: 'unavailable' } : policyless ? { ...fixture, policy: null, policyReason: 'company_policy_not_approved' } : fixture),
  }));
  // Record every discovery request the page issues, then answer it as the API would.
  const posted = [];
  await page.exposeBinding('recordDiscover', (source, payload) => posted.push(payload));
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      try { if (String(input).includes('/workflow/discover')) window.recordDiscover(JSON.parse(init.body)); } catch (e) { throw e; }
      return original.call(window, input, init);
    };
  });
  await page.route('**/workflow/discover', route => route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ accepted: true, taskId: 'discovery-fixture-' + posted.length }) }));
  // posted lives in Node, so page-side waitForFunction cannot see it.
  const waitFor = async (predicate, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (predicate()) return; await new Promise(r => setTimeout(r, 50)); } throw Error('Timed out waiting for ' + predicate); };
  await page.goto('http://127.0.0.1:3100/dashboard');
  await page.getByRole('button', { name: 'Connect workspace' }).click(); await page.getByLabel('Operator token').fill('ui-fixture-only'); await page.getByRole('button', { name: 'Connect', exact: true }).click(); await page.waitForFunction(() => document.getElementById('working').textContent === '1');
  fs.mkdirSync('artifacts/dashboard', { recursive: true }); await page.screenshot({ path: 'artifacts/dashboard/desktop.png', fullPage: true });

  // --- starting an agent run from the page ---
  const start = page.getByRole('button', { name: /Start agents/ });
  if (await start.count() !== 1) throw Error('Start agents control missing');
  if (await start.isDisabled()) throw Error('Start agents must be enabled once connected with an approved policy');
  await start.click();
  await page.getByLabel('Countries to research').waitFor();
  const offered = await page.locator('#countryBoxes input').evaluateAll(els => els.map(e => e.value));
  if (offered.join(',') !== 'AE,SA,QA') throw Error('form must offer only policy-approved countries, got ' + offered.join(','));
  await page.getByLabel('Research field').fill('education');
  await page.locator('#countryBoxes input').first().check();
  const firstResponse = page.waitForResponse(r => r.url().includes('/workflow/discover'));
  await page.getByRole('button', { name: 'Start run' }).click();
  await firstResponse;
  await waitFor(() => posted.length === 1);
  if (!/^dash-[\w-]{4,60}$/.test(posted[0].requestId)) throw Error('requestId must be generated per run: ' + posted[0].requestId);
  if (posted[0].discipline !== 'education') throw Error('discipline not sent');
  if (JSON.stringify(posted[0].countries) !== '["AE"]') throw Error('countries not sent from the form');
  if (!(posted[0].limit >= 1 && posted[0].limit <= 20)) throw Error('limit out of range: ' + posted[0].limit);
  await page.waitForFunction(() => document.getElementById('notice').classList.contains('ok'));
  if (!/every 2 seconds/.test(await page.locator('#agentNote').textContent())) throw Error('polling does not accelerate after a run starts');

  // A second run must never reuse the first requestId: the queue dedupes on it.
  await start.click(); await page.locator('#countryBoxes input').nth(1).check();
  const secondResponse = page.waitForResponse(r => r.url().includes('/workflow/discover'));
  await page.getByRole('button', { name: 'Start run' }).click();
  await secondResponse;
  await waitFor(() => posted.length === 2);
  await new Promise(r => setTimeout(r, 300));
  if (posted.length !== 2) throw Error('each click must submit exactly one discovery request, saw ' + posted.length);
  if (posted[0].requestId === posted[1].requestId) throw Error('repeat runs reused the same requestId');
  await page.getByRole('button', { name: /Start agents/ }).isHidden();

  await page.getByLabel('Search run or lead ID').fill('R-102'); if (await page.locator('[data-run]').count() !== 1) throw Error('Search failed'); await page.locator('[data-run]').click(); if (!(await page.locator('#detail .error-box').innerText()).includes('budget_limit')) throw Error('Detail failed'); await page.getByLabel('Search run or lead ID').fill('');
  for (const width of [320, 390, 768, 1440]) { await page.setViewportSize({ width, height: 1000 }); if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Overflow ' + width); if (width === 390) await page.screenshot({ path: 'artifacts/dashboard/mobile.png', fullPage: true }); }
  fail = true; await page.getByRole('button', { name: /Refresh/ }).click(); await page.waitForFunction(() => document.getElementById('working').textContent === '-'); if (await page.locator('.agent .live').count()) throw Error('False live state');
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); if (await page.locator('[data-run]').count()) throw Error('Disconnect did not clear records');
  if (!(await start.isDisabled())) throw Error('Start agents must stay disabled while disconnected');

  // No approved policy => the button refuses and says why, instead of queueing blocked work.
  fail = false; policyless = true;
  await page.getByRole('button', { name: 'Connect workspace' }).click(); await page.getByLabel('Operator token').fill('ui-fixture-only'); await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('working').textContent === '1');
  if (!(await start.isDisabled())) throw Error('Start agents must be disabled without an approved policy');
  if (!/company_policy_not_approved/.test(await start.getAttribute('title') || '')) throw Error('the blocking reason is not surfaced to the operator');
  await page.screenshot({ path: 'artifacts/dashboard/start-blocked.png', fullPage: true });

  if (errors.length) throw Error(errors.join('\n')); console.log('PASS: desktop/mobile, search, run details, start run (unique requestId, approved countries, accelerated polling), stale connection, disconnect, policy-blocked start; no runtime errors.'); await browser.close();
})().catch(e => { console.error(e); process.exit(1) });
