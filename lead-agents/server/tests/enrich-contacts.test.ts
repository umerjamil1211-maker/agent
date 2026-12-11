import { describe, expect, it } from 'vitest';
import { EnrichmentSession } from '../src/agents/researcher/enrich.js';
import type { Prospect, RunContext } from '../src/orchestrator/types.js';

function prospect(): Prospect {
  return {
    key: 'k1',
    author: { name: 'Fatima Alharbi', institution: 'King Saud University', country: 'SA', correspondingConfirmed: true },
    paper: { title: 'A paper', source: 'openalex', topics: [] },
    isBookAuthor: false,
    sources: [],
    enrichAttempts: 1,
  };
}

function ctx(): RunContext & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    runId: 'r1',
    demo: false,
    fatalError: null,
    stats: {} as RunContext['stats'],
    control: { checkpoint: async () => undefined } as unknown as RunContext['control'],
    emit: async (_agent, type) => {
      events.push(type);
    },
  };
}

const phone = (raw: string, context: string, isFax = false) => ({ raw, method: 'text' as const, context, isFax });

function addPage(session: EnrichmentSession, url: string, phones: ReturnType<typeof phone>[], extra: Partial<{ title: string; sourceType: string }> = {}) {
  session.ledger.set(url, {
    url,
    sourceType: (extra.sourceType ?? 'FACULTY_PAGE') as never,
    title: extra.title ?? 'Staff directory',
    emails: [],
    phones,
    mentionsAuthor: true,
    titleMentionsAuthor: Boolean(extra.title?.includes('Alharbi')),
    correspondence: [],
  });
}

describe('researcher contact collection', () => {
  it('records several numbers of the author and points at the others on the page', async () => {
    const p = prospect();
    const session = new EnrichmentSession(p, ctx());
    addPage(session, 'https://ksu.edu.sa/fatima', [
      phone('+966 11 467 0001', 'Dr Fatima Alharbi Office: +966 11 467 0001'),
      phone('+966 50 123 4567', 'Alharbi Mobile: +966 50 123 4567'),
      phone('+966 11 467 9999', 'Alharbi Fax: +966 11 467 9999', true),
    ]);
    const first = (await session.run('record_contact', JSON.stringify({ kind: 'phone', value: '+966 11 467 0001', sourceUrl: 'https://ksu.edu.sa/fatima', reason: 'own page' }))) as Record<string, unknown>;
    expect(first.ok).toBe(true);
    expect(first.alsoOnThisPage).toEqual(['+966 50 123 4567']);
    await session.run('record_contact', JSON.stringify({ kind: 'phone', value: '+966 50 123 4567', sourceUrl: 'https://ksu.edu.sa/fatima', reason: 'own page' }));
    expect(p.phones?.map((ph) => ph.value)).toEqual(['+966114670001', '+966501234567']);
    expect(p.phone?.value).toBe('+966114670001');
  });

  it('sweeps numbers the model did not record, skipping fax and co-authors', async () => {
    const p = prospect();
    const c = ctx();
    const session = new EnrichmentSession(p, c);
    addPage(session, 'https://ksu.edu.sa/dir', [
      phone('+966 11 467 0001', 'Fatima Alharbi Tel: +966 11 467 0001'),
      phone('+966 11 467 0002', 'Omar Saleh Tel: +966 11 467 0002'),
      phone('+966 11 467 9999', 'Alharbi Fax: +966 11 467 9999', true),
    ]);
    const added = await session.sweep();
    expect(added.phones).toEqual(['+966114670001']);
    expect(p.phone?.value).toBe('+966114670001');
    expect(c.events).toContain('contacts_swept');
  });

  it('keeps at most three numbers and lets a personal number replace a switchboard', async () => {
    const p = prospect();
    const session = new EnrichmentSession(p, ctx());
    addPage(session, 'https://ksu.edu.sa/a', [
      phone('+966 11 467 1000', 'Alharbi switchboard +966 11 467 1000'),
      phone('+966 11 467 1001', 'Alharbi Tel: +966 11 467 1001'),
      phone('+966 11 467 1002', 'Alharbi Tel: +966 11 467 1002'),
    ]);
    addPage(session, 'https://ksu.edu.sa/b', [phone('+966 55 000 1111', 'Alharbi Mobile: +966 55 000 1111')]);
    await session.sweep();
    expect(p.phones).toHaveLength(3);
    expect(p.phones?.some((ph) => ph.isGeneric)).toBe(false);
    expect(p.phones?.map((ph) => ph.value)).toContain('+966550001111');
  });

  it('refuses one early finish while the phone is missing and phone sources are untried', async () => {
    const session = new EnrichmentSession(prospect(), ctx());
    const first = (await session.run('finish', JSON.stringify({ summary: 'done' }))) as { ok: boolean; error?: string };
    expect(first.ok).toBe(false);
    expect(first.error).toMatch(/get_clinical_trials_contacts/);
    expect(session.finished).toBe(false);
    const second = (await session.run('finish', JSON.stringify({ summary: 'done' }))) as { ok: boolean };
    expect(second.ok).toBe(true);
    expect(session.finished).toBe(true);
  });
});
