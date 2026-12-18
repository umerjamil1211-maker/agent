import { afterEach, describe, expect, it, vi } from 'vitest';
import { commentIdOf } from '../src/lib/linkedin-api.js';
import { deletePublishedPost } from '../src/lib/meta.js';
import { moderateMetaComment, type PageConnection } from '../src/lib/meta-inbox.js';

const page: PageConnection = { token: 't', version: 'v21.0', pageId: '111', instagramUserId: '222', instagramUsername: 'ourbrand' };

/** Records every Graph call and answers success. */
function stubGraph() {
  const calls: { method: string; url: URL; body: string }[] = [];
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? String(init.body) : '' });
    const payload = url.searchParams.get('fields') === 'access_token' ? { access_token: 'page-token' } : { success: true };
    return new Response(JSON.stringify(payload), { status: 200 });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('comment actions on Facebook and Instagram', () => {
  it('likes, hides and deletes a Facebook comment', async () => {
    const calls = stubGraph();
    const item = { platform: 'facebook', kind: 'comment', externalId: '5_9' };
    await moderateMetaComment(page, item, 'like');
    await moderateMetaComment(page, item, 'hide');
    await moderateMetaComment(page, item, 'delete');
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual(['POST /v21.0/5_9/likes', 'POST /v21.0/5_9', 'DELETE /v21.0/5_9']);
    expect(calls[1].body).toBe('is_hidden=true');
  });

  it('hides and deletes an Instagram comment but refuses to like it', async () => {
    const calls = stubGraph();
    const item = { platform: 'instagram', kind: 'comment', externalId: '1789' };
    await moderateMetaComment(page, item, 'unhide');
    await moderateMetaComment(page, item, 'delete');
    expect(calls.map((c) => `${c.method} ${c.url.pathname} ${c.body}`)).toEqual(['POST /v21.0/1789 hide=false', 'DELETE /v21.0/1789 ']);
    await expect(moderateMetaComment(page, item, 'like')).rejects.toThrow(/Instagram app/);
  });

  it('never moderates a direct message', async () => {
    stubGraph();
    await expect(moderateMetaComment(page, { platform: 'facebook', kind: 'message', externalId: 'm1' }, 'delete')).rejects.toThrow(/Only comments/);
  });
});

describe('deleting published posts', () => {
  it('deletes a Facebook post as the Page', async () => {
    const calls = stubGraph();
    await deletePublishedPost(page, { platform: 'facebook', externalId: '111_42' });
    const del = calls.find((c) => c.method === 'DELETE')!;
    expect(del.url.pathname).toBe('/v21.0/111_42');
  });

  it('says where to delete an Instagram post instead', async () => {
    const calls = stubGraph();
    await expect(deletePublishedPost(page, { platform: 'instagram', externalId: '1' })).rejects.toThrow(/Instagram app/);
    expect(calls).toHaveLength(0);
  });

  it('reads the comment id out of a LinkedIn comment URN', () => {
    expect(commentIdOf('urn:li:comment:(urn:li:activity:7012,6998)')).toBe('6998');
    expect(commentIdOf('urn:li:comment:(urn:li:ugcPost:1, 22)')).toBe('22');
    expect(commentIdOf('urn:li:activity:7012')).toBeNull();
  });
});
