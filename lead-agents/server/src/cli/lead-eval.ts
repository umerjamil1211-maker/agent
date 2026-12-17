/**
 * Lead quality harness: runs the golden lead cases through the real model and scores the result.
 *
 *   pnpm --filter @macwill/lead-server leads:eval                 every case once
 *   pnpm --filter @macwill/lead-server leads:eval --repeat 3      each case 3 times (the worst run counts)
 *   pnpm --filter @macwill/lead-server leads:eval --only piq-     only cases whose id starts with piq-
 *   pnpm --filter @macwill/lead-server leads:eval --live          read the real home pages instead of the case text
 *
 * Exit code 1 when a competitor or no-buyer would get the pitch (a leak), a case errored, or fewer
 * than 80% of the real customers were kept. Run it after changing any agent prompt or model.
 */
import { config } from '../config.js';
import { LEAD_CASES, type LeadCase } from '../evals/lead-cases.js';
import { gradeCase, runCase, summarize, type CaseResult } from '../evals/lead-eval.js';
import { extractContacts } from '../lib/extract.js';
import { fetcher } from '../lib/fetcher.js';
import { errorMessage, truncate } from '../lib/util.js';
import { isFatalError } from '../orchestrator/types.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function liveSite(c: LeadCase): Promise<string> {
  if (c.website.includes('.example')) return c.site;
  try {
    const page = await fetcher.page(c.website);
    if (!page.ok) return c.site;
    const x = extractContacts(page.body, page.finalUrl);
    return truncate([x.title, x.text.replace(/\s+/g, ' ').trim()].filter(Boolean).join('\n'), 3000);
  } catch {
    return c.site;
  }
}

const MARK: Record<CaseResult['grade'], string> = { pass: 'PASS  ', leak: 'LEAK  ', missed: 'MISSED', wrong_reason: 'REASON', error: 'ERROR ' };

async function main() {
  const repeat = Math.max(1, Number(arg('--repeat') ?? 1));
  const only = arg('--only');
  const live = process.argv.includes('--live');
  const threshold = config.FIT_THRESHOLD;
  const cases = LEAD_CASES.filter((c) => !only || c.id.startsWith(only));
  console.log(`Lead quality harness: ${cases.length} cases × ${repeat}, fit threshold ${threshold}${live ? ', live home pages' : ''}\n`);

  const results: CaseResult[] = [];
  for (const c of cases) {
    const site = live ? await liveSite(c) : c.site;
    const outcomes: CaseResult['outcomes'] = [];
    for (let i = 0; i < repeat; i++) {
      try {
        outcomes.push(await runCase(c, site));
      } catch (error) {
        // The model is offline or out of credit: every further case would fail the same way.
        if (isFatalError(error) || /AI model is offline/i.test(errorMessage(error))) throw error;
        outcomes.push({ error: errorMessage(error) });
      }
    }
    const result: CaseResult = { case: c, outcomes, grade: gradeCase(c.expected, outcomes, threshold) };
    results.push(result);
    const seen = outcomes.map((o) => ('error' in o ? 'error' : `${o.role}/${o.fitScore}`)).join(', ');
    console.log(`  ${MARK[result.grade]}  ${c.id.padEnd(24)} expected ${c.expected.padEnd(11)} got ${seen}`);
    if (result.grade !== 'pass') {
      const last = outcomes[outcomes.length - 1]!;
      console.log(`          why: ${c.why}`);
      console.log(`          model: ${'error' in last ? last.error : truncate(last.reasoning, 220)}`);
    }
  }

  const s = summarize(results);
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  console.log(`\n${s.passed}/${s.total} passed · bad leads blocked ${pct(s.badBlocked)} · customers kept ${pct(s.customersKept)}`);
  console.log(`leaks ${s.leaks} (competitor or no-buyer would get the pitch) · missed customers ${s.missed} · right block, wrong reason ${s.wrongReason} · errors ${s.errors}`);
  console.log(s.ok ? '\nHARNESS PASSED' : '\nHARNESS FAILED');
  if (!s.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
