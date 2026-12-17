import { beforeEach, describe, expect, it, vi } from 'vitest';

const replies: unknown[] = [];
vi.mock('../src/lib/llm.js', () => ({
  parseStructured: vi.fn(async () => {
    if (!replies.length) throw new Error('no reply queued');
    return replies.shift();
  }),
}));

const { checkDraftInstructions, checkLeadInstructions, instructionReason, quotesRule } = await import('../src/agents/instruction-check.js');
const { instructionsBlock, instructionsReminder, teamRules } = await import('../src/lib/instructions.js');
import type { BrandInfo } from '../src/lib/brands.js';
import type { Prospect } from '../src/orchestrator/types.js';

const brand = (instructions: BrandInfo['instructions']['brand'] = {}): BrandInfo => ({
  id: 'b1',
  name: 'WebStudio',
  websiteUrl: 'https://webstudio.example',
  categoryId: 'c1',
  categoryName: 'IT services',
  engine: 'web',
  services: [{ key: 'web', name: 'Website design' }],
  senderName: 'The WebStudio team',
  address: null,
  logoUrl: null,
  countries: [],
  socials: [],
  sourceLinks: [],
  instructions: { category: {}, brand: instructions },
  summary: null,
  idealCustomers: [],
  buyingSignals: [],
});

const lead: Prospect = {
  key: 'k1',
  leadType: 'business',
  website: 'https://smileclinic.ae',
  author: { name: 'Smile Dental Clinic', institution: 'Smile Dental Clinic', country: 'AE', correspondingConfirmed: false },
  paper: { title: 'Opening a second branch in Dubai Marina', source: 'web', topics: [] },
  isBookAuthor: false,
  sources: [{ url: 'https://news.example/clinic', type: 'SEARCH' }],
  enrichAttempts: 1,
};

beforeEach(() => {
  replies.length = 0;
});

describe('team instructions in the prompts', () => {
  it('are written as binding orders, with the brand name', () => {
    const block = instructionsBlock(brand({ all: 'Only restaurants and cafés.' }), 'finder');
    expect(block).toContain('YOU MUST FOLLOW');
    expect(block).toContain('Only restaurants and cafés.');
    expect(instructionsReminder(brand({ all: 'Only restaurants and cafés.' }), 'analyst')).toContain('Only restaurants and cafés.');
    expect(instructionsReminder(brand(), 'analyst')).toBe('');
  });

  it('collect the rules of several agents once', () => {
    expect(teamRules(brand({ all: 'Only UAE.', finder: 'Skip hotel chains.', writer: 'Short emails.' }), ['finder', 'analyst'])).toBe('Only UAE.\nSkip hotel chains.');
  });
});

describe('quotesRule', () => {
  it('accepts the team’s words, nearly word for word, and nothing invented', () => {
    const rules = 'Only restaurants and cafés that opened in the last year.\nSkip hotel chains.';
    expect(quotesRule('Skip hotel chains', rules)).toBe(true);
    expect(quotesRule('only restaurants and cafes that opened in the last year', rules)).toBe(true);
    expect(quotesRule('Never contact dental clinics', rules)).toBe(false);
  });
});

describe('checkLeadInstructions', () => {
  it('does nothing when the team wrote no lead instructions', async () => {
    const result = await checkLeadInstructions(lead, brand({ writer: 'Short emails.' }));
    expect(result).toEqual({ rounds: [] });
  });

  it('rejects only when the critic agrees on a quoted rule', async () => {
    replies.push(
      { breaks: true, rule: 'Only restaurants and cafés', fact: 'Smile Dental Clinic', reason: 'A clinic, not a restaurant.' },
      { breaks: true, rule: 'Only restaurants and cafés', fact: 'a dental clinic', reason: 'It is a dental clinic.' },
    );
    const result = await checkLeadInstructions(lead, brand({ all: 'Only restaurants and cafés.' }));
    expect(result.rounds).toHaveLength(2);
    expect(instructionReason(result.broken!)).toBe('Against the team\'s instruction “Only restaurants and cafés”: a dental clinic');
  });

  it('keeps the lead when the critic does not see the break', async () => {
    replies.push(
      { breaks: true, rule: 'Only restaurants and cafés', fact: 'clinic', reason: '' },
      { breaks: false, rule: '', fact: '', reason: 'The type is not clear.' },
    );
    const result = await checkLeadInstructions(lead, brand({ all: 'Only restaurants and cafés.' }));
    expect(result.broken).toBeUndefined();
  });

  it('ignores a rule the team never wrote', async () => {
    replies.push({ breaks: true, rule: 'Never contact clinics', fact: 'clinic', reason: '' });
    const result = await checkLeadInstructions(lead, brand({ all: 'Only UAE businesses.' }));
    expect(result.broken).toBeUndefined();
    expect(result.rounds).toHaveLength(1);
  });
});

describe('checkDraftInstructions', () => {
  it('turns broken writing instructions into feedback, dropping invented ones', async () => {
    replies.push({
      broken: [
        { rule: 'Keep emails under 80 words', problem: 'The email has 140 words.' },
        { rule: 'Always mention our award', problem: 'No award.' },
      ],
    });
    const issues = await checkDraftInstructions({ subject: 'Hi', body: 'Long text' }, brand({ writer: 'Keep emails under 80 words.' }));
    expect(issues).toEqual(['Team instruction “Keep emails under 80 words”: The email has 140 words.']);
  });
});
