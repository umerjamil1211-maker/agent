import { describe, expect, it } from 'vitest';
import { countryCodeFromText, institutionFromAffiliation, parsePubmedXml, pickPubmedCorresponding, rorQuery } from '../src/agents/researcher/discovery.js';

const XML = `<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID>39999999</PMID>
      <Article>
        <Journal><Title>Journal of Test Medicine</Title><JournalIssue><PubDate><Year>2026</Year><Month>Nov</Month></PubDate></JournalIssue></Journal>
        <ArticleTitle>Community determinants of resistance</ArticleTitle>
        <AuthorList>
          <Author><LastName>Okafor</LastName><ForeName>Amara</ForeName>
            <AffiliationInfo><Affiliation>Department of Medicine, University of Lagos, Lagos, Nigeria.</Affiliation></AffiliationInfo>
          </Author>
          <Author><LastName>Eze</LastName><ForeName>Chidi</ForeName>
            <Identifier Source="ORCID">0000-0002-1825-0097</Identifier>
            <AffiliationInfo><Affiliation>College of Health, University of Lagos, Lagos, Nigeria. Electronic address: c.eze@unilag.edu.ng.</Affiliation></AffiliationInfo>
          </Author>
        </AuthorList>
        <ArticleDate><Year>2026</Year><Month>11</Month><Day>20</Day></ArticleDate>
      </Article>
    </MedlineCitation>
    <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1000/TEST.123</ArticleId></ArticleIdList></PubmedData>
  </PubmedArticle>
</PubmedArticleSet>`;

describe('PubMed parsing', () => {
  it('reads article metadata and authors', () => {
    const [article] = parsePubmedXml(XML);
    expect(article).toMatchObject({ pmid: '39999999', title: 'Community determinants of resistance', doi: '10.1000/test.123', publishedAt: '2026-11-20' });
    expect(article?.authors[1]).toMatchObject({ name: 'Chidi Eze', orcid: '0000-0002-1825-0097' });
  });

  it('picks the author whose affiliation carries an email as corresponding', () => {
    const [article] = parsePubmedXml(XML);
    expect(pickPubmedCorresponding(article!)).toMatchObject({ author: { name: 'Chidi Eze' }, confirmed: true });
  });
});

describe('affiliation parsing', () => {
  const aff = "Key Laboratory of Resource Biology, Ministry of Education, College of Life Sciences, Northwest University, Xi'an, 710069, China. Electronic address: zhaojing@nwu.edu.cn.";
  it('picks the university, not the lab or ministry', () => {
    expect(institutionFromAffiliation(aff)).toBe('Northwest University');
    expect(rorQuery(aff)).toEqual({ query: 'Northwest University, China', country: 'CN' });
  });
  it('falls back to institutes and hospitals', () => {
    expect(institutionFromAffiliation('Department of Surgery, Aga Khan University Hospital, Karachi, Pakistan')).toBe('Aga Khan University Hospital');
    expect(institutionFromAffiliation('Division of Biology, Tata Institute of Social Sciences, Mumbai, India')).toBe('Tata Institute of Social Sciences');
  });
});

describe('country names', () => {
  it('maps names and aliases to ISO codes', () => {
    expect(countryCodeFromText('China')).toBe('CN');
    expect(countryCodeFromText('P.R. China')).toBe('CN');
    expect(countryCodeFromText('USA')).toBe('US');
    expect(countryCodeFromText('Pakistan')).toBe('PK');
    expect(countryCodeFromText('Turkey')).toBe('TR');
    expect(countryCodeFromText("Xi'an")).toBeUndefined();
  });
});
