/** Pure outreach rules shared by the outreach agent and the approve endpoint. */

export const MAX_BODY_WORDS = 120;

export const FOOTER_MARKER = '—';

export interface FooterBrand {
  name: string;
  websiteUrl: string;
}

const MACWILL: FooterBrand = { name: 'MacWill Publishers', websiteUrl: 'https://macwillpublishers.com' };

/** The sender's name, website and postal address, and the opt-out line, under every email. */
export function draftFooter(address: string, brand: FooterBrand = MACWILL): string {
  return [
    FOOTER_MARKER,
    `${brand.name} · ${brand.websiteUrl}`,
    ...(address ? [address] : []),
    'If you would prefer not to hear from us, reply "unsubscribe" and we will not contact you again.',
  ].join('\n');
}

/** The part of the draft a reviewer and the word limit care about (everything above the footer). */
export function bodyWithoutFooter(body: string): string {
  const index = body.lastIndexOf(`\n${FOOTER_MARKER}\n`);
  return (index >= 0 ? body.slice(0, index) : body).trim();
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

const PUBLISHER_BRANDS =
  /\b(wiley|elsevier|scopus|springer(\s+nature)?|nature\s+portfolio|taylor\s*(&|and)\s*francis|sage\s+publications|web\s+of\s+science|clarivate|pubmed\s+central|ieee|mdpi|frontiers\s+media|oxford\s+university\s+press|cambridge\s+university\s+press)\b/i;
const ACCEPTANCE_PROMISE =
  /\b(guarantee[sd]?|guaranteeing|assured?\s+(of\s+)?(acceptance|publication)|ensure\s+(your\s+)?(acceptance|publication)|100\s*%\s*(acceptance|success)|will\s+(definitely\s+)?be\s+(accepted|published)|certain(ly)?\s+(acceptance|publication)|promise\s+(acceptance|publication))\b/i;

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export interface DraftCheckInput {
  subject: string;
  body: string;
  /** The author's paper title, which the email must mention; empty for a business lead. */
  paperTitle: string;
  address: string;
  bannedNames: string[];
  /** Publishing-specific rules (no publisher / index names, no acceptance promises). Default on. */
  publishingRules?: boolean;
}

/** Returns a list of problems; an empty list means the draft may be sent. */
export function checkDraft(input: DraftCheckInput): string[] {
  const issues: string[] = [];
  const main = bodyWithoutFooter(input.body);
  const all = `${input.subject}\n${input.body}`;
  const words = countWords(main);
  if (words > MAX_BODY_WORDS) issues.push(`Body is ${words} words (max ${MAX_BODY_WORDS})`);
  if (!input.subject.trim()) issues.push('Subject is empty');

  const title = normalizeTitle(input.paperTitle);
  const text = normalizeTitle(main);
  // Long titles may be shortened, but the first eight words must appear verbatim.
  const titleStart = title.split(' ').slice(0, 8).join(' ');
  if (title && !text.includes(titleStart)) issues.push('Does not mention the author’s paper title');

  if (input.publishingRules !== false) {
    const brand = all.match(PUBLISHER_BRANDS);
    if (brand) issues.push(`Mentions a publisher/index (“${brand[0]}”): partnership claims are not allowed`);
    const promise = all.match(ACCEPTANCE_PROMISE);
    if (promise) issues.push(`Promises an outcome (“${promise[0]}”)`);
  } else {
    const guarantee = all.match(/\b(guarantee[sd]?|100\s*%\s*(success|approval|guaranteed))\b/i);
    if (guarantee) issues.push(`Promises an outcome (“${guarantee[0]}”)`);
  }
  for (const name of input.bannedNames) {
    if (name && all.toLowerCase().includes(name.toLowerCase())) issues.push(`Uses the name “${name}” from the website’s author list`);
  }
  if (!input.body.includes(input.address)) issues.push('Missing the postal address');
  if (!/unsubscribe/i.test(input.body)) issues.push('Missing the unsubscribe line');
  return issues;
}

/** Parse "Subject: ...\n\nbody" model output. */
export function parseDraftOutput(raw: string): { subject: string; body: string } {
  const text = raw.replace(/\r\n/g, '\n').trim();
  const match = text.match(/^subject\s*:\s*(.+)\n+([\s\S]*)$/i);
  if (match) return { subject: (match[1] ?? '').trim(), body: (match[2] ?? '').trim() };
  return { subject: '', body: text };
}
