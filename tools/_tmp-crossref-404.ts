// Throwaway probe: is the Crossref 404 real data, or our URL encoding?
import { env } from '../src/config/env.js';

const key = env.OPENALEX_API_KEY;
for (const id of ['A5067088727', 'A5024429419', 'A5070356831']) {
  const res = await fetch(`https://api.openalex.org/works?filter=author.id:${id}&per-page=10&sort=publication_date:desc&select=id,doi,title,publication_year,authorships&api_key=${key}`, { headers: { accept: 'application/json' } });
  const data: any = await res.json();
  console.log(`\n=== ${id} (${data.results.length} works)`);
  for (const work of data.results) {
    const doi: string | null = work.doi ? String(work.doi).replace(/^https?:\/\//i, '').replace(/^doi\.org\//i, '') : null;
    if (!doi) { console.log('  no doi on work'); continue; }
    const enc = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, { headers: { accept: 'application/json' } });
    const raw = await fetch(`https://api.crossref.org/works/${doi}`, { headers: { accept: 'application/json' } });
    let encTitle = '';
    if (enc.ok) { const j: any = await enc.json(); encTitle = String(j?.message?.title?.[0] ?? '(no title)').slice(0, 50); } else { await enc.body?.cancel(); }
    if (!raw.ok) await raw.body?.cancel();
    console.log(`  ${doi}  encoded=${enc.status} raw=${raw.status} ${encTitle}`);
  }
}
