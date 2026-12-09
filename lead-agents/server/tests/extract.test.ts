import { describe, expect, it } from 'vitest';
import { decodeObfuscatedEmails, extractContacts } from '../src/lib/extract.js';

describe('extractContacts', () => {
  it('reads mailto and tel links', () => {
    const html = `<html><body><p>Dr Jane Doe <a href="mailto:jane.doe@uni.edu?subject=Hi">Email</a>
      <a href="tel:+44 20 7946 0958">Call</a></p></body></html>`;
    const result = extractContacts(html);
    expect(result.emails.map((e) => e.value)).toEqual(['jane.doe@uni.edu']);
    expect(result.emails[0]?.method).toBe('mailto');
    expect(result.phones.map((p) => p.raw)).toContain('+44 20 7946 0958');
  });

  it('reads JSON-LD Person schema', () => {
    const html = `<html><head><script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Person","name":"Ali Khan","email":"mailto:a.khan@lums.edu.pk","telephone":"+92 42 3560 8000"}
    </script></head><body></body></html>`;
    const result = extractContacts(html);
    expect(result.persons[0]?.name).toBe('Ali Khan');
    expect(result.emails[0]).toMatchObject({ value: 'a.khan@lums.edu.pk', method: 'jsonld' });
    expect(result.phones[0]?.raw).toBe('+92 42 3560 8000');
  });

  it('decodes HTML entities in visible text', () => {
    const html = '<body><p>Contact: maria.silva&#64;usp.br</p></body>';
    expect(extractContacts(html).emails[0]?.value).toBe('maria.silva@usp.br');
  });

  it('decodes [at] / [dot], (at) and AT / DOT forms', () => {
    const html = `<body>
      <p>Email: john.smith [at] ox [dot] ac [dot] uk</p>
      <p>mail: k.tanaka(at)u-tokyo.ac.jp</p>
      <p>Write to lee AT kaist DOT ac DOT kr</p>
    </body>`;
    const values = extractContacts(html).emails.map((e) => e.value);
    expect(values).toEqual(expect.arrayContaining(['john.smith@ox.ac.uk', 'k.tanaka@u-tokyo.ac.jp', 'lee@kaist.ac.kr']));
  });

  it('does not treat ordinary prose with "at" as an email', () => {
    expect(decodeObfuscatedEmails('She is a professor at Stanford University. She works at home.')).toEqual([]);
  });

  it('decodes CSS-reversed and script-reversed addresses', () => {
    const html = `<body>
      <span style="unicode-bidi: bidi-override; direction: rtl;">ude.dravrah@nosnhoj.a</span>
      <script>document.write("ac.cbu.liam@gnaw.l".split("").reverse().join(""));</script>
    </body>`;
    const values = extractContacts(html).emails.map((e) => e.value);
    expect(values).toEqual(expect.arrayContaining(['a.johnson@harvard.edu', 'l.wang@mail.ubc.ca']));
  });

  it('reads addresses assembled by string concatenation in scripts', () => {
    const html = `<body><script>var e = 'p.kumar' + '@' + 'iitd.ac.in'; document.write(e);</script></body>`;
    expect(extractContacts(html).emails[0]).toMatchObject({ value: 'p.kumar@iitd.ac.in', method: 'script' });
  });

  it('flags fax numbers and ignores years', () => {
    const html = '<body><p>Tel: +1 617 495 1000</p><p>Fax: +1 617 495 8888</p><p>Published 2023-2024</p></body>';
    const phones = extractContacts(html).phones;
    expect(phones.find((p) => p.raw.includes('1000'))?.isFax).toBe(false);
    expect(phones.find((p) => p.raw.includes('8888'))?.isFax).toBe(true);
    expect(phones.some((p) => p.raw.includes('2023'))).toBe(false);
  });

  it('drops image filenames and placeholder addresses', () => {
    const html = '<body><img src="logo@2x.png"> icon@2x.png name@example.com real.person@uct.ac.za</body>';
    expect(extractContacts(html).emails.map((e) => e.value)).toEqual(['real.person@uct.ac.za']);
  });

  it('captures corresponding-author lines', () => {
    const html = '<body><p>*Correspondence: Dr. Wei Zhang, wzhang@zju.edu.cn</p></body>';
    const result = extractContacts(html);
    expect(result.correspondence[0]).toContain('wzhang@zju.edu.cn');
  });

  it('marks near-empty script-driven pages as JS-heavy', () => {
    const html = `<html><body><div id="__next"></div>${'<script src="/a.js"></script>'.repeat(6)}</body></html>`;
    expect(extractContacts(html).jsHeavy).toBe(true);
  });
});

describe('phone false positives and registry records', () => {
  it('does not read statistics tables as phone numbers', () => {
    const html = '<html><body><table><tr><td>PH 6 (11) 9 (16.7)</td></tr><tr><td>Office 3.4 (1.2)</td></tr></table></body></html>';
    expect(extractContacts(html).phones).toEqual([]);
  });

  it('reads a labelled phone next to the investigator name', () => {
    const html =
      '<html><body><p>Elsayed M Abdelkreem, MD, PhD (CONTACT) Phone: <a href="tel:01114232126">01114232126</a> Email: <a href="mailto:d.elsayedmohammed@med.sohag.edu.eg">d.elsayedmohammed@med.sohag.edu.eg</a></p></body></html>';
    const result = extractContacts(html);
    expect(result.phones.map((p) => p.raw.replace(/\D/g, ''))).toContain('01114232126');
    expect(result.phones[0]!.context.toLowerCase()).toContain('abdelkreem');
    expect(result.emails.map((e) => e.value)).toContain('d.elsayedmohammed@med.sohag.edu.eg');
  });
});

import { cleanCitationUrl } from '../src/lib/search.js';

describe('cleanCitationUrl', () => {
  it('removes the openai tracking parameter and PDF page fragment', () => {
    expect(cleanCitationUrl('https://a.org/x.pdf?utm_source=openai#page=16')).toBe('https://a.org/x.pdf');
    expect(cleanCitationUrl('https://a.org/p?FileName=a.pdf&utm_source=openai')).toBe('https://a.org/p?FileName=a.pdf');
  });
});
