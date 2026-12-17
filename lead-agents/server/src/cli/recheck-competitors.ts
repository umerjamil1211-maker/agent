/**
 * Run the competitor check over a brand's saved business leads: finds leads that sell what the
 * brand sells (or only write about the field) that earlier runs let through.
 *
 *   pnpm --filter @macwill/lead-server leads:recheck <brandId>           report only, changes nothing
 *   pnpm --filter @macwill/lead-server leads:recheck <brandId> --apply   reject them and their pending drafts
 *
 * --apply sets each flagged lead to REJECTED with the reason, and every draft of it still waiting
 * for review to REJECTED. Sent emails are never touched.
 */
import '../config.js';
import { checkCompetitor, competitorReason } from '../agents/competitor-check.js';
import { getBrand } from '../lib/brands.js';
import { prisma } from '../lib/db.js';
import { extractContacts } from '../lib/extract.js';
import { fetcher } from '../lib/fetcher.js';
import { errorMessage, truncate } from '../lib/util.js';
import { isFatalError } from '../orchestrator/types.js';

async function siteAbout(website: string | null): Promise<string | undefined> {
  if (!website) return undefined;
  try {
    const page = await fetcher.page(website);
    if (!page.ok) return undefined;
    const x = extractContacts(page.body, page.finalUrl);
    return truncate([x.title, x.text.replace(/\s+/g, ' ').trim()].filter(Boolean).join('\n'), 3000);
  } catch {
    return undefined;
  }
}

async function main() {
  const [brandId, flag] = process.argv.slice(2);
  if (!brandId) throw new Error('Usage: leads:recheck <brandId> [--apply]');
  const apply = flag === '--apply';
  const brand = await getBrand(brandId);
  const leads = await prisma.lead.findMany({
    where: { brandId: brand.id, leadType: 'business', status: { not: 'REJECTED' } },
    select: { id: true, name: true, institution: true, website: true, paperTitle: true, jobTitle: true, drafts: { select: { id: true, status: true } } },
    orderBy: { createdAt: 'desc' },
  });
  console.log(`${brand.name}: checking ${leads.length} business leads${apply ? '' : ' (report only: add --apply to reject)'}\n`);

  let flagged = 0;
  for (const lead of leads) {
    const organisation = lead.institution ?? lead.name;
    try {
      const check = await checkCompetitor({ organisation, website: lead.website, signal: lead.paperTitle, siteAbout: await siteAbout(lead.website), role: lead.jobTitle }, brand);
      const rounds = check.rounds.map((r) => `${r.role}(${r.confidence})`).join(' > ');
      if (!check.reject) {
        console.log(`  keep    ${organisation}  [${rounds}]`);
        continue;
      }
      flagged += 1;
      const reason = competitorReason(check, brand.name);
      console.log(`  REJECT  ${organisation}  [${rounds}]  ${reason}`);
      if (apply) {
        await prisma.lead.update({ where: { id: lead.id }, data: { status: 'REJECTED', statusReason: reason, fitScore: 0 } });
        await prisma.draft.updateMany({ where: { leadId: lead.id, status: 'PENDING_REVIEW' }, data: { status: 'REJECTED' } });
      }
    } catch (error) {
      // The model is offline or out of credit: every further lead would fail the same way.
      if (isFatalError(error) || /AI model is offline/i.test(errorMessage(error))) throw error;
      console.log(`  error   ${organisation}: ${errorMessage(error)}`);
    }
  }
  console.log(`\n${flagged} of ${leads.length} flagged${apply ? ' and rejected (with their pending drafts)' : ''}.`);
}

main()
  .catch((error) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
