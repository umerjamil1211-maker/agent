import { load, type CheerioAPI } from 'cheerio';

/**
 * Contact extraction from fetched HTML.
 *
 * Everything returned here was read from the page itself: either verbatim, or decoded from an
 * obfuscated form that is itself printed on the page ("name [at] uni [dot] edu", reversed text,
 * string concatenation in an inline script). Nothing is ever generated from a name pattern.
 */

export type EmailMethod = 'mailto' | 'jsonld' | 'text' | 'obfuscated' | 'reversed' | 'script';
export type PhoneMethod = 'tel' | 'jsonld' | 'text';

export interface ExtractedEmail {
  value: string; // lowercase address
  raw: string; // the exact string found on the page (obfuscated form when decoded)
  method: EmailMethod;
  context: string;
}

export interface ExtractedPhone {
  raw: string; // exactly as printed
  method: PhoneMethod;
  context: string;
  isFax: boolean;
}

export interface PageLink {
  text: string;
  href: string;
}

export interface PageExtraction {
  title: string;
  text: string;
  emails: ExtractedEmail[];
  phones: ExtractedPhone[];
  persons: { name?: string; email?: string; telephone?: string }[];
  correspondence: string[];
  links: PageLink[];
  jsHeavy: boolean;
}

const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,24}/gi;
const STRICT_EMAIL = /^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,24}$/;

// "name [at] uni [dot] edu", "name(at)uni.edu", "name {at} uni {dot} ac {dot} uk", "name [@] uni.edu"
const BRACKET_AT = String.raw`\s*(?:\[\s*(?:at|@)\s*\]|\(\s*(?:at|@)\s*\)|\{\s*(?:at|@)\s*\}|<\s*at\s*>)\s*`;
const DOT_TOKEN = String.raw`(?:\s*(?:\[\s*(?:dot|\.)\s*\]|\(\s*(?:dot|\.)\s*\)|\{\s*(?:dot|\.)\s*\})\s*|\s+(?:dot|DOT)\s+|\.)`;
const OBFUSCATED_BRACKET = new RegExp(
  String.raw`([a-z0-9][a-z0-9._%+-]*)${BRACKET_AT}([a-z0-9-]+(?:${DOT_TOKEN}[a-z0-9-]+)+)`,
  'gi',
);
// "name AT uni DOT edu" / "name at uni dot edu": the word form needs at least one spelled-out "dot",
// otherwise ordinary prose ("professor at university.") would match.
const OBFUSCATED_WORDS = /\b([a-z0-9][a-z0-9._%+-]*)\s+(?:at|AT)\s+([a-z0-9-]+(?:\s+(?:dot|DOT)\s+[a-z0-9-]+)+)\b/g;

const JUNK_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example\.(com|org|net)|sentry|wixpress\.com|domain\.com|email\.com)$|^(name|firstname|first\.last|your\.?name|user)@/i;

// Long labels may be followed directly by the number; the short, ambiguous ones ("Ph", "Office",
// "T", "M") only count with a colon or dot, so table text like "PH 6 (11) 9 (16.7)" is not a phone.
const PHONE_LABELLED =
  /\b(tel(?:ephone)?|phone|mob(?:ile)?|cell(?:phone)?|direct(?:\s+line)?|fax|landline|(?:ph|office|t|m)(?=\s*[.:]))\b\.?\s*(?:no\.?|number)?\s*[:.]?\s*((?:\+|00)?\s?\(?\d[\d\s().\-\/]{5,20}\d)/gi;
const PHONE_INTERNATIONAL = /(?<![\w\d])\+\d{1,3}[\s.\-]?\(?\d[\d\s().\-]{5,18}\d/g;

const BLOCK_ELEMENTS = 'p,div,li,td,th,tr,dd,dt,h1,h2,h3,h4,h5,h6,section,article,header,footer,address,blockquote,span,a,strong,em,b,small,label';

const NAV_HINT = /(faculty|staff|people|person|profile|directory|team|members|lab|group|contact|department|dept|academic|researcher|about)/i;

function cleanEmail(value: string): string | undefined {
  const v = value.trim().replace(/^mailto:/i, '').replace(/[.,;:)\]]+$/, '').toLowerCase();
  if (!STRICT_EMAIL.test(v) || JUNK_EMAIL.test(v)) return undefined;
  return v;
}

function contextAround(text: string, index: number, length: number, radius = 110): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

function decodeObfuscatedDomain(domain: string): string {
  return domain
    .replace(/\s*(?:\[\s*(?:dot|\.)\s*\]|\(\s*(?:dot|\.)\s*\)|\{\s*(?:dot|\.)\s*\})\s*/gi, '.')
    .replace(/\s+(?:dot)\s+/gi, '.')
    .replace(/\s+/g, '');
}

/** Decode the common written-out email obfuscations. Exported for tests. */
export function decodeObfuscatedEmails(text: string): { value: string; raw: string; index: number }[] {
  const out: { value: string; raw: string; index: number }[] = [];
  for (const re of [OBFUSCATED_BRACKET, OBFUSCATED_WORDS]) {
    re.lastIndex = 0;
    for (const match of text.matchAll(re)) {
      const local = match[1] ?? '';
      const domain = decodeObfuscatedDomain(match[2] ?? '');
      const value = cleanEmail(`${local}@${domain}`);
      if (value) out.push({ value, raw: match[0], index: match.index ?? 0 });
    }
  }
  return out;
}

function walkJsonLd(node: unknown, persons: PageExtraction['persons']): void {
  if (Array.isArray(node)) {
    for (const item of node) walkJsonLd(item, persons);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  const type = obj['@type'];
  const types = Array.isArray(type) ? type : [type];
  if (types.some((t) => typeof t === 'string' && /person/i.test(t))) {
    const str = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined);
    persons.push({ name: str(obj.name), email: str(obj.email), telephone: str(obj.telephone) });
  }
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') walkJsonLd(value, persons);
  }
}

function scriptDecodedStrings(script: string): string[] {
  const out: string[] = [];
  // "moc.liamg@eman".split("").reverse().join("")
  for (const m of script.matchAll(/(['"`])([^'"`]{5,120})\1\s*\.split\(\s*(['"`])\3\s*\)\s*\.reverse\(\)\s*\.join\(\s*(['"`])\4\s*\)/g)) {
    out.push((m[2] ?? '').split('').reverse().join(''));
  }
  // 'name' + '@' + 'uni.edu'
  const joined = script.replace(/(['"])\s*\+\s*(['"])/g, '');
  for (const m of joined.matchAll(/['"]([^'"]{5,160})['"]/g)) out.push(m[1] ?? '');
  return out;
}

export function extractContacts(html: string, baseUrl?: string): PageExtraction {
  const $: CheerioAPI = load(html);
  const emails = new Map<string, ExtractedEmail>();
  const phones = new Map<string, ExtractedPhone>();
  const persons: PageExtraction['persons'] = [];

  const addEmail = (candidate: string, raw: string, method: EmailMethod, context: string) => {
    const value = cleanEmail(candidate);
    if (!value || emails.has(value)) return;
    emails.set(value, { value, raw, method, context: context.slice(0, 260) });
  };
  const addPhone = (raw: string, method: PhoneMethod, context: string) => {
    const trimmed = raw.trim().replace(/[\s.\-\/]+$/, '');
    const digits = trimmed.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return;
    // Decimals and table cells like "6 (11) 9 (16.7)" are statistics, not phone numbers.
    if (/\d\.\d(?!\d{2})|\(\d{1,2}\)\s*\d{1,2}\s*\(/.test(trimmed)) return;
    if (/^(19|20)\d{2}$/.test(digits.slice(0, 4)) && digits.length <= 8) return; // years / date ranges
    const key = digits;
    if (phones.has(key)) return;
    const at = context.indexOf(trimmed);
    const labelBefore = at > 0 ? context.slice(Math.max(0, at - 25), at) : '';
    const isFax = /fax/i.test(labelBefore);
    phones.set(key, { raw: trimmed, method, context: context.slice(0, 260), isFax });
  };

  // JSON-LD (Person schema)
  $('script[type="application/ld+json"]').each((_i, el) => {
    try {
      walkJsonLd(JSON.parse($(el).text()), persons);
    } catch {
      /* malformed JSON-LD is common; ignore */
    }
  });
  for (const p of persons) {
    const ctx = `JSON-LD Person: ${p.name ?? ''}`;
    if (p.email) addEmail(p.email, p.email, 'jsonld', ctx);
    if (p.telephone) addPhone(p.telephone, 'jsonld', ctx);
  }

  // mailto: and tel: links
  $('a[href]').each((_i, el) => {
    const href = $(el).attr('href') ?? '';
    const ctx = $(el).parent().text().replace(/\s+/g, ' ').trim();
    if (/^mailto:/i.test(href)) {
      let target = href.slice(7);
      try {
        target = decodeURIComponent(target);
      } catch {
        /* keep raw */
      }
      const address = target.split('?')[0] ?? '';
      addEmail(address, address, 'mailto', ctx || $(el).text());
    } else if (/^tel:/i.test(href)) {
      const number = href.slice(4).trim();
      addPhone(decodeURIComponent(number), 'tel', ctx || $(el).text());
    }
  });

  // Reversed text via CSS (unicode-bidi: bidi-override; direction: rtl)
  $('[style]').each((_i, el) => {
    const style = $(el).attr('style') ?? '';
    if (/direction\s*:\s*rtl/i.test(style) && /bidi-override/i.test(style)) {
      const shown = $(el).text().trim();
      const reversed = shown.split('').reverse().join('');
      for (const m of reversed.matchAll(EMAIL_RE)) addEmail(m[0], shown, 'reversed', `CSS-reversed text: ${shown}`);
    }
  });

  // Inline scripts: reversed strings and concatenations
  const scripts = $('script:not([src])')
    .map((_i, el) => $(el).text())
    .get()
    .filter((s) => !/^\s*[{[]/.test(s) || s.includes('reverse'));
  for (const script of scripts) {
    for (const str of scriptDecodedStrings(script)) {
      for (const m of str.matchAll(EMAIL_RE)) {
        const method: EmailMethod = script.includes('reverse') ? 'reversed' : 'script';
        addEmail(m[0], str, method, 'Assembled by an inline script on the page');
      }
    }
  }

  const title = $('title').first().text().trim() || $('h1').first().text().trim();
  const scriptCount = $('script').length;

  // Links that help the researcher navigate to profile / directory pages
  const links: PageLink[] = [];
  const seenLinks = new Set<string>();
  $('a[href]').each((_i, el) => {
    if (links.length >= 25) return;
    const rawHref = $(el).attr('href') ?? '';
    if (/^(mailto|tel|javascript):|^#/i.test(rawHref)) return;
    const text = $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80);
    let href = rawHref;
    try {
      href = baseUrl ? new URL(rawHref, baseUrl).toString() : rawHref;
    } catch {
      return;
    }
    if (!/^https?:/i.test(href) || seenLinks.has(href)) return;
    if (!NAV_HINT.test(text) && !NAV_HINT.test(href)) return;
    seenLinks.add(href);
    links.push({ text, href });
  });

  // Visible text: drop non-content, separate block elements so words do not run together.
  $('script,style,noscript,template,svg').remove();
  $('br').replaceWith('\n');
  $(BLOCK_ELEMENTS).append(' ');
  const text = $('body').length ? $('body').text() : $.root().text();
  const flat = text.replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

  for (const m of flat.matchAll(EMAIL_RE)) {
    addEmail(m[0], m[0], 'text', contextAround(flat, m.index ?? 0, m[0].length));
  }
  for (const d of decodeObfuscatedEmails(flat)) {
    addEmail(d.value, d.raw, 'obfuscated', contextAround(flat, d.index, d.raw.length));
  }

  for (const m of flat.matchAll(PHONE_LABELLED)) {
    const raw = m[2] ?? '';
    const ctx = contextAround(flat, m.index ?? 0, m[0].length, 60);
    const isFaxLabel = /fax/i.test(m[1] ?? '');
    const before = phones.size;
    addPhone(raw, 'text', ctx);
    if (isFaxLabel && phones.size > before) {
      const key = raw.replace(/\D/g, '');
      const entry = phones.get(key);
      if (entry) entry.isFax = true;
    }
  }
  for (const m of flat.matchAll(PHONE_INTERNATIONAL)) {
    const ctx = contextAround(flat, m.index ?? 0, m[0].length, 60);
    addPhone(m[0], 'text', ctx);
  }

  const correspondence: string[] = [];
  for (const m of flat.matchAll(/(?:correspond(?:ing|ence)?(?:\s+author)?|\*\s*to whom correspondence)/gi)) {
    if (correspondence.length >= 4) break;
    correspondence.push(contextAround(flat, m.index ?? 0, m[0].length, 200));
  }

  const jsHeavy =
    flat.length < 800 &&
    (scriptCount >= 5 || /id=["'](__next|root|app)["']|ng-app|data-reactroot|__NUXT__|data-v-app/i.test(html));

  return {
    title: title.slice(0, 200),
    text: flat,
    emails: [...emails.values()],
    phones: [...phones.values()],
    persons,
    correspondence,
    links,
    jsHeavy,
  };
}
