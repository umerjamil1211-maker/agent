// Throwaway probe: replay the three failed lead_researcher tasks outside the queue.
import { env } from '../src/config/env.js';
import { ProviderHttp } from '../src/providers/http.js';
import { createResearcher } from '../src/providers/research.js';

const ids = ['A5067088727', 'A5024429419', 'A5070356831', 'A5011024201'];
const researcher = createResearcher({ http: new ProviderHttp(), openAlexKey: env.OPENALEX_API_KEY });

for (const id of ids) {
  try {
    const c = await researcher.research({ authorId: id });
    console.log(`${id} OK name=${c.name} country=${c.country} pubs=${c.publications.length} sources=${c.sources.length}`);
  } catch (error: any) {
    const frame = String(error?.stack ?? '').split('\n')[1]?.trim();
    console.log(`${id} FAIL ${error?.name}: ${error?.message} | cause=${error?.cause?.name ?? ''} ${error?.cause?.message ?? ''} | ${frame}`);
  }
}
