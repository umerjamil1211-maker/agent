import { z } from 'zod';
import type { BrandInfo } from '../lib/brands.js';
import { instructionsBlock } from '../lib/instructions.js';
import { parseStructured } from '../lib/llm.js';
import { truncate } from '../lib/util.js';
import { brandBrief } from './web-hunter.js';

/**
 * Social replier: reads one comment or direct message the brand received and drafts the answer a
 * good community manager would write. It never sends: the operator reads, edits and presses Send.
 */

export const INTENTS = ['lead', 'question', 'complaint', 'praise', 'spam', 'other'] as const;
export type Intent = (typeof INTENTS)[number];

export interface InteractionInput {
  platform: string;
  kind: string;
  authorName: string;
  text: string;
  context: string;
}

export interface ReplyDraft {
  intent: Intent;
  isLead: boolean;
  summary: string;
  /** Empty when no reply should be sent (spam, or nothing to answer). */
  reply: string;
}

const ReplySchema = z.object({
  intent: z.enum(INTENTS),
  isLead: z.boolean(),
  summary: z.string(),
  reply: z.string(),
});

const LIMITS: Record<string, number> = { comment: 600, message: 1000 };

export function replierPrompt(brand: BrandInfo): string {
  return `You are the community manager of ${brand.name} (${brand.websiteUrl}). You read one ${'comment or direct message'} the brand received on social media and draft the reply. A person reviews your draft before it is sent.

${brandBrief(brand)}

Return:
- intent: "lead" (wants to buy, asks for a price, quote, demo or meeting), "question" (asks something about the brand or its services), "complaint", "praise", "spam" (scam, bot, unrelated promotion, offers to sell the brand something, abuse), or "other".
- isLead: true when the person (or their business) could become a customer.
- summary: one short line, what they want.
- reply: the answer, or "" for spam and for comments that need no answer (a lone emoji, a tag of a friend).

How to reply:
- Write in the language and script they wrote in (English, Urdu, Roman Urdu, Arabic ...). Short and human: a comment reply 1-3 sentences, a message reply 2-5 sentences. Address them by first name when it is clear.
- Use ONLY facts from the brand profile above. Never invent prices, discounts, delivery times, guarantees, client names or availability: when they ask for something you do not know, say the team will share it and ask for what the team needs (their requirement, an email or a phone number) in a message.
- A lead in a public comment: thank them and invite them to message the page (or share an email) for details; never ask for personal details in a public comment. In a direct message, ask one or two useful questions about their need.
- A complaint: acknowledge it, apologise without admitting fault or blame, and move it to a private message; never argue.
- Praise: thank them warmly, no sales pitch.
- No hashtags, no links unless they asked for the website (${brand.websiteUrl}), at most one emoji.${instructionsBlock(brand, 'writer')}`;
}

/** Draft the reply for one comment or message. */
export async function draftSocialReply(brand: BrandInfo, input: InteractionInput): Promise<ReplyDraft> {
  const parsed = await parseStructured(ReplySchema, 'social_reply', [
    { role: 'system', content: replierPrompt(brand) },
    {
      role: 'user',
      content: JSON.stringify(
        {
          network: input.platform,
          type: input.kind === 'message' ? 'direct message' : 'comment on our post',
          from: input.authorName,
          theyWrote: truncate(input.text, 2000),
          [input.kind === 'message' ? 'earlierMessages' : 'ourPost']: truncate(input.context, 1500) || null,
        },
        null,
        2,
      ),
    },
  ]);
  return cleanDraft(parsed, input.kind);
}

export function cleanDraft(parsed: z.infer<typeof ReplySchema>, kind: string): ReplyDraft {
  const reply = parsed.intent === 'spam' ? '' : truncate(parsed.reply.trim(), LIMITS[kind] ?? 800);
  return { intent: parsed.intent, isLead: parsed.intent === 'spam' ? false : parsed.isLead, summary: truncate(parsed.summary.trim(), 200), reply };
}
