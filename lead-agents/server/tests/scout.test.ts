import { describe, expect, it } from 'vitest';
import { harvestContacts, mergeProspects, orderProspects } from '../src/agents/scout.js';
import { emailsInText, newProspect, parsePubmedXml, prospectSeenKey, pubmedContactAuthors, type PubmedArticle } from '../src/agents/researcher/discovery.js';

const XML = `<?xml version="1.0"?><PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>111</PMID><Article>
<ArticleTitle>Gut flora in children</ArticleTitle>
<AuthorList>
 <Author><LastName>Khan</LastName><ForeName>Ayesha</ForeName><AffiliationInfo><Affiliation>Aga Khan University, Karachi, Pakistan. ayesha.khan@aku.edu.</Affiliation></AffiliationInfo></Author>
 <Author><LastName>Smith</LastName><ForeName>John</ForeName><AffiliationInfo><Affiliation>University of Leeds, UK.</Affiliation></AffiliationInfo></Author>
 <Author><LastName>Yu</LastName><ForeName>Jun</ForeName><AffiliationInfo><Affiliation>CUHK, Hong Kong. Electronic address: junyu@cuhk.edu.hk.</Affiliation></AffiliationInfo></Author>
</AuthorList></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">10.1/abc</ArticleId></ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>`;

function article(authors: { name: string; emails: string[] }[]): PubmedArticle {
  return { pmid: '1', title: 'T', authors: authors.map((a) => ({ ...a, affiliations: [] })), keywords: [] };
}

function prospect(name: string, over: Partial<Parameters<typeof newProspect>[0]> = {}) {
  return newProspect({
    author: { name, correspondingConfirmed: false },
    paper: { title: 'Gut flora in children', doi: '10.1/abc', source: 'openalex', topics: [] },
    isBookAuthor: false,
    ...over,
  });
}

describe('emails printed in PubMed records', () => {
  it('reads each author’s own address, without trailing punctuation', () => {
    const [a] = parsePubmedXml(XML);
    expect(a!.authors.map((x) => x.emails)).toEqual([['ayesha.khan@aku.edu'], [], ['junyu@cuhk.edu.hk']]);
    expect(emailsInText('Contact: A.B@Uni.ac.uk; c@d.org.')).toEqual(['a.b@uni.ac.uk', 'c@d.org']);
  });

  it('makes every author with a printed email a contact', () => {
    const [a] = parsePubmedXml(XML);
    expect(pubmedContactAuthors(a!).map((c) => [c.author.name, c.email])).toEqual([
      ['Ayesha Khan', 'ayesha.khan@aku.edu'],
      ['Jun Yu', 'junyu@cuhk.edu.hk'],
    ]);
  });

  it('gives a shared address only to the author it names, and skips generic mailboxes', () => {
    const shared = article([
      { name: 'Li Wei', emails: ['wangfang@pku.edu.cn'] },
      { name: 'Wang Fang', emails: ['wangfang@pku.edu.cn'] },
      { name: 'Omar Ali', emails: ['info@clinic.org'] },
    ]);
    expect(pubmedContactAuthors(shared).map((c) => c.author.name)).toEqual(['Wang Fang']);
  });

  it('caps the leads taken from one paper', () => {
    const big = article(Array.from({ length: 8 }, (_, i) => ({ name: `Author ${i} Name${i}`, emails: [`name${i}@uni${i}.edu`] })));
    expect(pubmedContactAuthors(big)).toHaveLength(4);
  });
});

describe('Lead scout', () => {
  it('merges the same paper and author found by two sources, keeping the harvested email', () => {
    const fromOpenAlex = prospect('Jun Yu', { author: { name: 'Jun Yu', openalexId: 'A1', institutionDomain: 'cuhk.edu.hk', correspondingConfirmed: true } });
    const fromPubmed = prospect('Jun Yu', {
      paper: { title: 'Gut flora in children', doi: '10.1/abc', source: 'pubmed', pmid: '111', topics: [] },
      harvested: { email: 'junyu@cuhk.edu.hk', raw: 'CUHK', sourceUrl: 'https://pubmed.ncbi.nlm.nih.gov/111/' },
    });
    const other = prospect('Ayesha Khan');
    const merged = mergeProspects([fromOpenAlex, other, fromPubmed]);
    expect(merged).toHaveLength(2);
    const yu = merged.find((p) => p.author.name === 'Jun Yu')!;
    expect(yu.harvested?.email).toBe('junyu@cuhk.edu.hk');
    expect(yu.author.openalexId).toBe('A1');
    expect(yu.author.institutionDomain).toBe('cuhk.edu.hk');
    expect(yu.author.correspondingConfirmed).toBe(true);
    expect(yu.paper.pmid).toBe('111');
  });

  it('puts verified printed emails on the fast lane and leaves dead domains to the researcher', async () => {
    const good = prospect('Jun Yu', { author: { name: 'Jun Yu', institutionDomain: 'cuhk.edu.hk', correspondingConfirmed: true }, harvested: { email: 'junyu@cuhk.edu.hk', raw: 'x', sourceUrl: 'https://pubmed.ncbi.nlm.nih.gov/111/' } });
    const dead = prospect('Ayesha Khan', { harvested: { email: 'ak@no-mx.example', raw: 'x', sourceUrl: 'https://pubmed.ncbi.nlm.nih.gov/111/' } });
    const plain = prospect('John Smith', { author: { name: 'John Smith', correspondingConfirmed: true } });
    const fast = await harvestContacts([good, dead, plain], async (e) => !e.endsWith('.example'));
    expect(fast).toBe(1);
    expect(good.fastLane).toBe(true);
    expect(good.email).toMatchObject({ value: 'junyu@cuhk.edu.hk', sourceType: 'PUBMED', verified: true, domainMismatch: false });
    expect(dead.email).toBeUndefined();
    expect(orderProspects([plain, dead, good]).map((p) => p.author.name)).toEqual(['Jun Yu', 'John Smith', 'Ayesha Khan']);
  });

  it('treats two authors of one paper as two leads', () => {
    expect(prospectSeenKey(prospect('Jun Yu'))).not.toBe(prospectSeenKey(prospect('Ayesha Khan')));
  });
});
