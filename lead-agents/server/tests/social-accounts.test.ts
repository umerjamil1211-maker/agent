import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanDraft } from '../src/agents/social-replier.js';
import { escapeLittleText, linkedinHint, postAuthor, postBody, signState, verifyState } from '../src/lib/linkedin-api.js';
import { facebookComments, messagesToAnswer, MESSAGE_WINDOW_MS, sendMetaReply, withinMessageWindow, type PageConnection } from '../src/lib/meta-inbox.js';
import type { LinkedInSettings } from '@prisma/client';

const page: PageConnection = { token: 't', version: 'v21.0', pageId: '111', instagramUserId: '222', instagramUsername: 'ourbrand' };

afterEach(() => vi.unstubAllGlobals());

describe('LinkedIn OAuth state', () => {
  it('names the brand that started the sign-in', () => {
    expect(verifyState(signState('brand-1'))).toBe('brand-1');
  });

  it('refuses a forged, tampered or expired state', () => {
    const state = signState('brand-1', Date.now() - 16 * 60_000);
    expect(verifyState(state)).toBeNull();
    const [payload] = signState('brand-1').split('.');
    expect(verifyState(`${payload}.forged`)).toBeNull();
    const other = Buffer.from(JSON.stringify({ b: 'brand-2', t: Date.now(), n: 'x' })).toString('base64url');
    expect(verifyState(`${other}.${signState('brand-1').split('.')[1]}`)).toBeNull();
    expect(verifyState('nonsense')).toBeNull();
  });
});

describe('LinkedIn posts', () => {
  it('escapes little-text markup so the post shows as written', () => {
    expect(escapeLittleText('ERP (custom) for #builders @ 50% [new]')).toBe('ERP \\(custom\\) for \\#builders \\@ 50% \\[new\\]');
  });

  it('posts as the member or the chosen page, with a link preview or an image', () => {
    const s = { memberUrn: 'urn:li:person:abc', organizationUrn: 'urn:li:organization:9' } as LinkedInSettings;
    expect(postAuthor(s, 'linkedin')).toBe('urn:li:person:abc');
    expect(postAuthor(s, 'linkedin_page')).toBe('urn:li:organization:9');
    expect(() => postAuthor({ ...s, organizationUrn: null }, 'linkedin_page')).toThrow(/company page/);
    const withLink = postBody('urn:li:person:abc', { text: 'Hi', link: 'https://x.com' }, undefined, 'X');
    expect(withLink).toMatchObject({ author: 'urn:li:person:abc', lifecycleState: 'PUBLISHED', visibility: 'PUBLIC', content: { article: { source: 'https://x.com', title: 'X' } } });
    expect(postBody('a', { text: 'Hi', link: 'https://x.com' }, 'urn:li:image:1')).toMatchObject({ content: { media: { id: 'urn:li:image:1' } } });
  });

  it('says what to do when LinkedIn refuses', () => {
    expect(linkedinHint(401, 'Expired')).toMatch(/Connect LinkedIn again/);
    expect(linkedinHint(403, 'Not enough permissions')).toMatch(/Community Management/);
  });
});

describe('Meta inbox', () => {
  it('takes the last message of conversations the person sent last, with earlier messages as context', () => {
    const items = messagesToAnswer(
      [
        {
          id: 'c1',
          messages: {
            data: [
              { id: 'm3', message: 'What is the price?', created_time: '2026-12-17T10:00:00Z', from: { id: '900', name: 'Sara Khan' } },
              { id: 'm2', message: 'Thanks for writing!', from: { id: '111' } },
              { id: 'm1', message: 'Hi, I need an ERP', from: { id: '900' } },
            ],
          },
        },
        // We answered last: nothing to do.
        { id: 'c2', messages: { data: [{ id: 'm9', message: 'Sure, sent!', from: { id: '111' } }, { id: 'm8', message: 'Send the brochure', from: { id: '901' } }] } },
      ],
      'facebook',
      ['111', '222'],
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ externalId: 'm3', threadId: 'c1', replyTo: '900', authorName: 'Sara Khan', kind: 'message' });
    expect(items[0]!.context).toBe('Them: Hi, I need an ERP\nUs: Thanks for writing!');
  });

  it('allows message replies only within 24 hours', async () => {
    const now = Date.now();
    expect(withinMessageWindow(new Date(now - MESSAGE_WINDOW_MS + 60_000), now)).toBe(true);
    expect(withinMessageWindow(new Date(now - MESSAGE_WINDOW_MS - 1), now)).toBe(false);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await expect(sendMetaReply(page, { platform: 'facebook', kind: 'message', externalId: 'm', replyTo: '900', receivedAt: new Date(now - 2 * MESSAGE_WINDOW_MS) }, 'hi')).rejects.toThrow(/24 hours/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reads Facebook comments, skipping the Page’s own', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          data: [
            {
              id: 'p1',
              message: 'Our new ERP',
              comments: {
                data: [
                  { id: 'k1', message: 'How much?', created_time: '2026-12-17T09:00:00Z', from: { id: '5', name: 'Ali' } },
                  { id: 'k2', message: 'DM us!', from: { id: '111', name: 'Our Page' } },
                ],
              },
            },
          ],
        }),
      ),
    );
    const items = await facebookComments(page);
    expect(items).toEqual([expect.objectContaining({ platform: 'facebook', kind: 'comment', externalId: 'k1', threadId: 'p1', authorName: 'Ali', context: 'Our new ERP' })]);
  });
});

describe('Social replier', () => {
  it('never drafts a reply to spam, and spam is no lead', () => {
    expect(cleanDraft({ intent: 'spam', isLead: true, summary: 'crypto offer', reply: 'Thanks!' }, 'comment')).toEqual({ intent: 'spam', isLead: false, summary: 'crypto offer', reply: '' });
    expect(cleanDraft({ intent: 'lead', isLead: true, summary: 'wants ERP', reply: '  Thanks Ali, please message us.  ' }, 'comment').reply).toBe('Thanks Ali, please message us.');
  });
});
