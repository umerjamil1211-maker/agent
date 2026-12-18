import type { MetaAdsSettings } from '@prisma/client';
import { graph, MetaError } from './meta.js';
import { decryptSecret } from './secret.js';

/**
 * The brand's Facebook Page and Instagram inbox through Meta's Graph API: comments on its posts and
 * the direct messages people send it (Messenger, Instagram Direct). Replies go out only after the
 * operator presses Send.
 *
 * Permissions the token needs: pages_read_engagement, pages_manage_engagement (Facebook comments),
 * pages_messaging (Messenger), instagram_manage_comments (Instagram comments),
 * instagram_manage_messages (Instagram Direct), plus pages_show_list / instagram_basic.
 *
 * Meta's rule for messages: a business may answer within 24 hours of the person's last message.
 * Later messages are refused, so the agent does not offer to send them.
 */

export const MESSAGE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface PageConnection {
  token: string;
  version: string;
  pageId: string;
  instagramUserId: string | null;
  instagramUsername: string | null;
}

/** The Page connection: unlike ads, the inbox needs no ad account. */
export function pageConnectionOf(s: MetaAdsSettings): PageConnection {
  if (!s.pageId || !s.accessTokenEnc) throw new MetaError('Connect Meta first: fill in the Page ID and access token under Marketing → Connections');
  return { token: decryptSecret(s.accessTokenEnc), version: s.apiVersion, pageId: s.pageId, instagramUserId: s.instagramUserId, instagramUsername: s.instagramUsername };
}

/** The Page's own token: commenting and messaging as the Page need it. */
export async function asPage(conn: PageConnection): Promise<PageConnection> {
  const page = await graph<{ access_token?: string }>(conn, 'GET', conn.pageId, { fields: 'access_token' });
  if (!page.access_token) throw new MetaError('The token cannot act as this Page: give it the Page’s permissions (pages_manage_engagement, pages_messaging)');
  return { ...conn, token: page.access_token };
}

export interface InboxItem {
  platform: 'facebook' | 'instagram';
  kind: 'comment' | 'message';
  externalId: string;
  threadId: string;
  replyTo?: string;
  context: string;
  authorName: string;
  authorId?: string;
  text: string;
  receivedAt: Date;
}

type FbComment = { id: string; message?: string; created_time?: string; from?: { id?: string; name?: string } };
type FbPost = { id: string; message?: string; comments?: { data?: FbComment[] } };

/** New comments on the Page's recent posts (people's comments only, not the Page's own). */
export async function facebookComments(page: PageConnection): Promise<InboxItem[]> {
  const feed = await graph<{ data?: FbPost[] }>(page, 'GET', `${page.pageId}/published_posts`, {
    fields: 'id,message,comments.order(reverse_chronological).limit(25){id,message,created_time,from{id,name}}',
    limit: 15,
  });
  const items: InboxItem[] = [];
  for (const post of feed.data ?? []) {
    for (const c of post.comments?.data ?? []) {
      if (!c.message?.trim() || c.from?.id === page.pageId) continue;
      items.push({
        platform: 'facebook',
        kind: 'comment',
        externalId: c.id,
        threadId: post.id,
        context: post.message ?? '',
        authorName: c.from?.name ?? 'Facebook user',
        authorId: c.from?.id,
        text: c.message,
        receivedAt: new Date(c.created_time ?? Date.now()),
      });
    }
  }
  return items;
}

type IgComment = { id: string; text?: string; timestamp?: string; username?: string; from?: { id?: string; username?: string } };
type IgMedia = { id: string; caption?: string; comments?: { data?: IgComment[] } };

/** New comments on the Instagram account's recent posts. */
export async function instagramComments(page: PageConnection): Promise<InboxItem[]> {
  if (!page.instagramUserId) return [];
  const media = await graph<{ data?: IgMedia[] }>(page, 'GET', `${page.instagramUserId}/media`, {
    fields: 'id,caption,comments.limit(25){id,text,timestamp,username,from{id,username}}',
    limit: 15,
  });
  const own = page.instagramUsername?.toLowerCase();
  const items: InboxItem[] = [];
  for (const m of media.data ?? []) {
    for (const c of m.comments?.data ?? []) {
      const username = c.username ?? c.from?.username;
      if (!c.text?.trim() || (own && username?.toLowerCase() === own)) continue;
      items.push({
        platform: 'instagram',
        kind: 'comment',
        externalId: c.id,
        threadId: m.id,
        context: m.caption ?? '',
        authorName: username ? `@${username}` : 'Instagram user',
        authorId: c.from?.id,
        text: c.text,
        receivedAt: new Date(c.timestamp ?? Date.now()),
      });
    }
  }
  return items;
}

type Msg = { id: string; message?: string; created_time?: string; from?: { id?: string; name?: string; username?: string } };
type Conversation = { id: string; messages?: { data?: Msg[] } };

/**
 * The latest message of each conversation the person sent last (one item per conversation needing an
 * answer), with the earlier messages as context.
 */
export function messagesToAnswer(conversations: Conversation[], platform: 'facebook' | 'instagram', ownIds: string[]): InboxItem[] {
  const items: InboxItem[] = [];
  for (const conv of conversations) {
    const msgs = conv.messages?.data ?? []; // newest first
    const last = msgs[0];
    if (!last?.message?.trim() || !last.from?.id || ownIds.includes(last.from.id)) continue;
    const earlier = msgs
      .slice(1, 6)
      .reverse()
      .filter((m) => m.message?.trim())
      .map((m) => `${m.from?.id && ownIds.includes(m.from.id) ? 'Us' : 'Them'}: ${m.message}`)
      .join('\n');
    items.push({
      platform,
      kind: 'message',
      externalId: last.id,
      threadId: conv.id,
      replyTo: last.from.id,
      context: earlier,
      authorName: last.from.name ?? (last.from.username ? `@${last.from.username}` : platform === 'instagram' ? 'Instagram user' : 'Facebook user'),
      authorId: last.from.id,
      text: last.message,
      receivedAt: new Date(last.created_time ?? Date.now()),
    });
  }
  return items;
}

/** Messenger (and Instagram Direct) conversations waiting for an answer. */
export async function directMessages(page: PageConnection, platform: 'facebook' | 'instagram'): Promise<InboxItem[]> {
  if (platform === 'instagram' && !page.instagramUserId) return [];
  const data = await graph<{ data?: Conversation[] }>(page, 'GET', `${page.pageId}/conversations`, {
    platform: platform === 'instagram' ? 'instagram' : 'messenger',
    fields: 'id,updated_time,messages.limit(6){id,message,created_time,from}',
    limit: 25,
  });
  return messagesToAnswer(data.data ?? [], platform, [page.pageId, ...(page.instagramUserId ? [page.instagramUserId] : [])]);
}

/** Can a message still be answered? Meta allows it within 24 hours of the person's last message. */
export function withinMessageWindow(receivedAt: Date, now = Date.now()): boolean {
  return now - receivedAt.getTime() < MESSAGE_WINDOW_MS;
}

/** Send the approved reply. Returns the reply's id on Meta. */
export async function sendMetaReply(
  page: PageConnection,
  item: { platform: string; kind: string; externalId: string; replyTo: string | null; receivedAt: Date },
  text: string,
): Promise<string> {
  if (item.kind === 'message') {
    if (!withinMessageWindow(item.receivedAt)) throw new MetaError('More than 24 hours since their last message: Meta no longer allows a reply here. Answer them from the Meta Business Suite inbox.');
    if (!item.replyTo) throw new MetaError('This message has no sender to answer');
    const sent = await graph<{ message_id?: string }>(page, 'POST', `${page.pageId}/messages`, { recipient: { id: item.replyTo }, messaging_type: 'RESPONSE', message: { text } });
    return sent.message_id ?? '';
  }
  if (item.platform === 'instagram') {
    const reply = await graph<{ id: string }>(page, 'POST', `${item.externalId}/replies`, { message: text });
    return reply.id;
  }
  const reply = await graph<{ id: string }>(page, 'POST', `${item.externalId}/comments`, { message: text });
  return reply.id;
}

export type CommentAction = 'like' | 'hide' | 'unhide' | 'delete';

/**
 * Like, hide, show again or delete a comment as the Page. Instagram lets apps hide and delete
 * comments but not like them; messages cannot be moderated this way.
 */
export async function moderateMetaComment(page: PageConnection, item: { platform: string; kind: string; externalId: string }, action: CommentAction): Promise<void> {
  if (item.kind !== 'comment') throw new MetaError('Only comments can be liked, hidden or deleted');
  if (item.platform === 'instagram') {
    if (action === 'like') throw new MetaError('Instagram does not let apps like a comment: like it in the Instagram app');
    if (action === 'delete') await graph(page, 'DELETE', item.externalId);
    else await graph(page, 'POST', item.externalId, { hide: action === 'hide' });
    return;
  }
  if (action === 'like') await graph(page, 'POST', `${item.externalId}/likes`);
  else if (action === 'delete') await graph(page, 'DELETE', item.externalId);
  else await graph(page, 'POST', item.externalId, { is_hidden: action === 'hide' });
}
