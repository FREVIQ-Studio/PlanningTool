// 메시지·스레드·반응·멘션·알림 (설계 6.2, 6.3, 7.3, 7.6, 7.7, 10.4)
import { LIMITS, type Message, type NotificationItem } from '@folio/messenger-protocol';
import type { Actor, AppContext } from '../context';
import { authorize, messageFor, readableChannelFor } from '../authz';
import { E } from '../util/errors';
import { iso, qs } from '../util/misc';
import { emit } from './events';
import { extractMentions, extractRefs, indexTokens, preview, toSearchText } from './text';
import { messageView, messageViews, prefsOf, type ChannelRow, type FileRow, type MemberRow, type MessageRow } from './views';

const AI_HOURLY = 60;
const AI_DAILY = 300;
const AI_PER_CHANNEL_MIN = 6;

function rateCheck(ctx: AppContext, actor: Actor, channelId: number): void {
  if (!actor.isAi) {
    const retry = ctx.limiter.messageHuman.take(actor.id);
    if (retry !== null) throw E.rate(retry);
    return;
  }
  const now = ctx.clock.now();
  const count = (since: number, ch?: number) =>
    ctx.db.get<{ n: number }>(
      `select count(*) as n from messages where user_id = ? and created_at > ? ${ch ? 'and channel_id = ?' : ''}`,
      ...(ch ? [actor.id, since, ch] : [actor.id, since]),
    )!.n;
  if (count(now - 60_000, channelId) >= AI_PER_CHANNEL_MIN) throw E.rate(now + 60_000);
  if (count(now - 3600_000) >= AI_HOURLY) throw E.rate(now + 3600_000);
  if (count(now - 86400_000) >= AI_DAILY) throw E.rate(now + 86400_000);
}

function getRow(ctx: AppContext, id: number): MessageRow {
  return ctx.db.get<MessageRow>('select * from messages where id = ?', id)!;
}

/** 멘션 행을 맞춘다. 사람 멘션은 지금 채널 구성원만(설계 6.2-4). 새로 들어간 사람 목록을 돌려준다 */
function syncMentions(ctx: AppContext, actor: Actor, c: ChannelRow, messageId: number, body: string): { added: string[]; removed: string[]; channel: boolean; here: boolean } {
  const { db } = ctx;
  const p = extractMentions(body);
  if ((p.channel || p.here) && actor.isAi) authorize(actor, 'message.broadcast');
  const memberIds = p.users.length
    ? new Set(db.all<{ user_id: string }>(`select user_id from channel_members where channel_id = ? and user_id in (${qs(p.users.length)})`, c.id, ...p.users).map((r) => r.user_id))
    : new Set<string>();
  const want = new Set([...p.users.filter((u) => memberIds.has(u)).map((u) => `user:${u}`), ...(p.channel ? ['channel:'] : []), ...(p.here ? ['here:'] : [])]);
  const have = new Set(db.all<{ kind: string; target: string }>('select kind, target from mentions where message_id = ?', messageId).map((r) => `${r.kind}:${r.target}`));
  const added: string[] = [];
  const removed: string[] = [];
  for (const k of have) {
    if (want.has(k)) continue;
    const [kind, target] = k.split(':') as [string, string];
    db.run('delete from mentions where message_id = ? and kind = ? and target = ?', messageId, kind, target);
    if (kind === 'user') removed.push(target);
  }
  for (const k of want) {
    if (have.has(k)) continue;
    const [kind, target] = k.split(':') as [string, string];
    db.run('insert into mentions (message_id, kind, target) values (?, ?, ?)', messageId, kind, target);
    if (kind === 'user') added.push(target);
  }
  return { added, removed, channel: p.channel, here: p.here };
}

function syncRefs(ctx: AppContext, messageId: number, body: string): void {
  ctx.db.run('delete from refs where message_id = ?', messageId);
  for (const r of extractRefs(body)) ctx.db.run('insert or ignore into refs (message_id, kind, target, version) values (?, ?, ?, ?)', messageId, r.kind, r.target, r.version);
}

function indexMessage(ctx: AppContext, messageId: number, body: string, title: string | null = null): void {
  // 포스트형 글의 제목도 찾을 수 있게 본문 앞에 붙여 색인한다
  const st = toSearchText(title ? `${title}\n${body}` : body);
  ctx.db.run('update messages set search_text = ? where id = ?', st, messageId);
  ctx.db.run('delete from message_fts where rowid = ?', messageId);
  ctx.db.run('insert into message_fts (rowid, tokens) values (?, ?)', messageId, indexTokens(st));
}

function subscribe(ctx: AppContext, rootId: number, userId: string, force = false): void {
  ctx.db.run(
    `insert into thread_subs (root_id, user_id, subscribed, updated_at) values (?, ?, 1, ?)
     on conflict (root_id, user_id) do update set subscribed = case when ? then 1 else subscribed end, updated_at = excluded.updated_at`,
    rootId, userId, ctx.clock.now(), force ? 1 : 0,
  );
}

interface Recipient {
  userId: string;
  kind: NotificationItem['kind'];
}

/**
 * 알림 대상 (설계 7.3, 8.1, 10.4). 한 메시지에서 한 사람에게 한 번. 순위: dm > mention > thread_reply > channel_all.
 * inbox(notifications 표)에는 mention·dm·thread_reply를 알림 설정과 상관없이 넣고,
 * notification 이벤트(토스트)는 알림 설정·채널 알림 수준·음소거를 따른다.
 * AI가 쓴 메시지는 다른 AI 계정에 알림을 만들지 않는다.
 */
function notify(ctx: AppContext, actor: Actor, c: ChannelRow, msg: MessageRow, mention: { users: string[]; channel: boolean; here: boolean }, isNew: boolean): void {
  const { db } = ctx;
  const members = db.all<MemberRow & { is_ai: number }>(
    'select m.*, u.is_ai from channel_members m join users u on u.id = m.user_id where m.channel_id = ? and m.user_id <> ?',
    c.id, actor.id,
  );
  const subs = msg.thread_root_id
    ? new Set(db.all<{ user_id: string }>('select user_id from thread_subs where root_id = ? and subscribed = 1', msg.thread_root_id).map((r) => r.user_id))
    : new Set<string>();
  const mentioned = new Set(mention.users);
  const out: Recipient[] = [];
  for (const m of members) {
    if (actor.isAi && m.is_ai) continue;
    let kind: Recipient['kind'] | null = null;
    if (c.kind === 'dm' || c.kind === 'group_dm') kind = isNew ? 'dm' : null;
    if (!kind && (mentioned.has(m.user_id) || mention.channel || (mention.here && ctx.sink.isOnline(m.user_id)))) kind = 'mention';
    if (!kind && isNew && subs.has(m.user_id)) kind = 'thread_reply';
    if (!kind && isNew && !msg.thread_root_id && m.notify_level === 'all') kind = 'channel_all';
    if (!kind) continue;
    // 한 메시지에서 한 사람에게 한 번(수정으로 멘션이 새로 생겨도)
    const r = db.run(
      'insert into notifications (user_id, message_id, kind, channel_id, created_at) values (?, ?, ?, ?, ?) on conflict do nothing',
      m.user_id, msg.id, kind, c.id, ctx.clock.now(),
    );
    if (r.changes === 0) continue;
    const prefs = prefsOf(db, m.user_id);
    const allowed =
      prefs.enabled &&
      m.notify_level !== 'none' &&
      !(m.muted && kind !== 'dm' && kind !== 'mention') &&
      (kind === 'dm' ? prefs.dm : kind === 'mention' ? prefs.mention : kind === 'thread_reply' ? prefs.thread_reply : true);
    if (allowed) out.push({ userId: m.user_id, kind });
  }
  if (!out.length) return;
  const author = db.get<{ display_name: string }>('select display_name from users where id = ?', actor.id);
  for (const r of out) {
    const item: NotificationItem = {
      kind: r.kind,
      channel_id: c.id,
      channel_kind: c.kind,
      channel_name: c.name,
      message_id: msg.id,
      thread_root_id: msg.thread_root_id,
      author_id: actor.id,
      author_name: author?.display_name ?? '',
      author_is_ai: actor.isAi,
      preview: preview(msg.body, LIMITS.notificationPreviewMax),
      created_at: iso(msg.created_at),
    };
    emit(ctx, 'notification', c.id, r.userId, { item });
  }
}

function threadUpdated(ctx: AppContext, rootId: number): void {
  const root = getRow(ctx, rootId);
  const last = ctx.db.get<{ id: number; created_at: number }>(
    'select id, created_at from messages where thread_root_id = ? and deleted_at is null order by id desc limit 1', rootId);
  const count = ctx.db.get<{ n: number }>('select count(*) as n from messages where thread_root_id = ? and deleted_at is null', rootId)!.n;
  ctx.db.run('update messages set reply_count = ?, last_reply_at = ?, last_reply_id = ? where id = ?', count, last?.created_at ?? null, last?.id ?? null, rootId);
  emit(ctx, 'thread.updated', root.channel_id, null, {
    root_id: rootId,
    channel_id: root.channel_id,
    reply_count: count,
    last_reply_at: last ? iso(last.created_at) : null,
    last_reply_id: last?.id ?? null,
  });
}

export interface SendInput {
  body: string;
  thread_root_id: number | null;
  file_ids: string[];
  /** 포스트형 채널의 새 글에만 */
  title?: string | null;
}

/** 채널 종류 규칙 (selfhost-voice-design 5.2): 음성 채널엔 쓸 수 없고, 포스트형 새 글은 제목이 필수, 그 밖에는 제목을 받지 않는다 */
function checkModeRules(channel: { mode: 'chat' | 'forum' | 'voice' }, isRoot: boolean, title: string | null): string | null {
  if (channel.mode === 'voice') throw E.invalid('channel_is_voice', '음성 채널에는 메시지를 쓸 수 없습니다.');
  const t = title?.normalize('NFC').trim() || null;
  if (channel.mode === 'forum' && isRoot) {
    if (!t) throw E.invalid('post_title_required', '포스트형 채널의 글에는 제목이 필요합니다.');
    if ([...t].length > LIMITS.postTitleMax) throw E.invalid('post_title_too_long', `제목은 ${LIMITS.postTitleMax}자까지입니다.`);
    return t;
  }
  if (t) throw E.invalid('title_not_allowed', '제목은 포스트형 채널의 글에만 쓸 수 있습니다.');
  return null;
}

/** 메시지 만들기: 설계 6.2의 다섯 조건을 한 트랜잭션에서 검사한다 */
export function sendMessage(ctx: AppContext, actor: Actor, channelId: number, input: SendInput, requestId: string): number {
  const { db } = ctx;
  // 1. 보내는 사람이 그 채널의 현재 구성원(보관된 채널은 거부)
  const a = readableChannelFor(db, actor, channelId);
  authorize(actor, 'channel.post', a);
  if ([...input.body].length > LIMITS.messageBodyMax) throw E.invalid('body_too_long', `본문은 ${LIMITS.messageBodyMax}자까지입니다.`);
  rateCheck(ctx, actor, channelId);
  // 2. 답글이면 뿌리가 같은 채널, 뿌리는 답글이 아님, 삭제되지 않음
  let root: MessageRow | null = null;
  if (input.thread_root_id != null) {
    root = db.get<MessageRow>('select * from messages where id = ?', input.thread_root_id) ?? null;
    if (!root || root.channel_id !== channelId || root.thread_root_id != null || root.deleted_at != null || root.kind !== 'user') {
      throw E.invalid('thread_root_invalid', '답글을 달 수 없는 메시지입니다.');
    }
  }
  const title = checkModeRules(a.channel, root == null, input.title ?? null);
  // 3. 붙이는 파일: 올린 사람이 본인, 아직 어디에도 붙지 않음, ready
  const fileIds = [...new Set(input.file_ids.map((f) => f.toLowerCase()))];
  if (fileIds.length) {
    const files = db.all<FileRow>(`select * from files where id in (${qs(fileIds.length)})`, ...fileIds);
    const ok = files.filter((f) => f.uploaded_by === actor.id && f.message_id == null && f.status === 'ready');
    if (ok.length !== fileIds.length) throw E.invalid('file_not_attachable', '붙일 수 없는 파일이 있습니다.');
  }
  const now = ctx.clock.now();
  let seq: number | null = null;
  if (!root) {
    seq = a.channel.last_seq + 1;
    db.run('update channels set last_seq = ? where id = ?', seq, channelId);
  }
  const id = db.run(
    `insert into messages (channel_id, seq, thread_root_id, user_id, body, client_msg_id, kind, via_route, via_agent, is_ai, created_at, title)
     values (?, ?, ?, ?, ?, ?, 'user', ?, ?, ?, ?, ?)`,
    channelId, seq, root?.id ?? null, actor.id, input.body, requestId, actor.session.kind, actor.session.agent, actor.isAi ? 1 : 0, now, title,
  ).lastInsertRowid;
  for (const f of fileIds) db.run('update files set message_id = ? where id = ?', id, f);
  // 4·5. 멘션(구성원만, @채널·@여기는 사람만)
  const mention = syncMentions(ctx, actor, a.channel, id, input.body);
  syncRefs(ctx, id, input.body);
  indexMessage(ctx, id, input.body, title);
  if (root) {
    subscribe(ctx, root.id, actor.id, true);
    if (root.user_id) subscribe(ctx, root.id, root.user_id);
    for (const u of mention.added) subscribe(ctx, root.id, u);
  }
  const row = getRow(ctx, id);
  // 내가 쓴 최상위 메시지까지는 읽은 것으로
  if (seq != null) db.run('update channel_members set last_read_seq = max(last_read_seq, ?) where channel_id = ? and user_id = ?', seq, channelId, actor.id);
  emit(ctx, 'message.created', channelId, null, { message: messageView(db, row) });
  if (root) threadUpdated(ctx, root.id);
  notify(ctx, actor, a.channel, row, { users: mention.added, channel: mention.channel, here: mention.here }, true);
  return id;
}

export function getMessage(ctx: AppContext, actor: Actor, id: number): Message {
  const { message } = messageFor(ctx.db, actor, id);
  return messageView(ctx.db, message);
}

export function messageById(ctx: AppContext, id: number): Message {
  return messageView(ctx.db, getRow(ctx, id));
}

export function editMessage(ctx: AppContext, actor: Actor, id: number, body: string, title?: string): void {
  const { db } = ctx;
  const a = messageFor(db, actor, id);
  if (a.message.deleted_at != null) throw E.notFound('메시지를 찾을 수 없습니다.');
  authorize(actor, 'message.edit', a);
  authorize(actor, 'channel.post', a);
  if ([...body].length > LIMITS.messageBodyMax) throw E.invalid('body_too_long', `본문은 ${LIMITS.messageBodyMax}자까지입니다.`);
  // 제목은 포스트형 글(최상위)에서만 바꿀 수 있다. 주지 않으면 그대로
  const newTitle = title === undefined ? a.message.title : checkModeRules(a.channel, a.message.thread_root_id == null, title);
  if (body === a.message.body && newTitle === a.message.title) return;
  const now = ctx.clock.now();
  const n = db.get<{ n: number }>('select count(*) as n from message_edits where message_id = ?', id)!.n;
  db.run('insert into message_edits (message_id, n, body, edited_at) values (?, ?, ?, ?)', id, n + 1, a.message.body, now);
  db.run('update messages set body = ?, title = ?, edited_at = ? where id = ?', body, newTitle, now, id);
  const mention = syncMentions(ctx, actor, a.channel, id, body);
  // 빠진 사람은 멘션 알림(inbox)에서도 지운다. 이미 뜬 토스트는 거두지 않는다
  for (const u of mention.removed) db.run("delete from notifications where user_id = ? and message_id = ? and kind = 'mention'", u, id);
  syncRefs(ctx, id, body);
  indexMessage(ctx, id, body, newTitle);
  const row = getRow(ctx, id);
  emit(ctx, 'message.updated', a.channel.id, null, { message: messageView(db, row) });
  if (row.thread_root_id) for (const u of mention.added) subscribe(ctx, row.thread_root_id, u);
  // 새로 멘션된 사람에게만 알림(한 사람에게 한 번)
  if (mention.added.length || mention.channel || mention.here) {
    notify(ctx, actor, a.channel, row, { users: mention.added, channel: false, here: false }, false);
  }
}

/** 소프트 삭제: 본문·검색글·색인·첨부 연결·멘션·참조·반응을 지우고 자리만 남긴다 */
export function deleteMessage(ctx: AppContext, actor: Actor, id: number): MessageRow {
  const { db } = ctx;
  const a = messageFor(db, actor, id);
  if (a.message.deleted_at != null) return a.message;
  authorize(actor, 'message.delete', a);
  const now = ctx.clock.now();
  db.run("update messages set body = '', search_text = '', deleted_at = ? where id = ?", now, id);
  db.run('delete from message_fts where rowid = ?', id);
  db.run('update files set detached_at = ? where message_id = ?', now, id);
  db.run('delete from mentions where message_id = ?', id);
  db.run('delete from refs where message_id = ?', id);
  db.run('delete from reactions where message_id = ?', id);
  db.run('insert into audit_log (actor, action, target, route, created_at) values (?, ?, ?, ?, ?)', actor.id, 'message.delete', String(id), 'messages.delete', now);
  const row = getRow(ctx, id);
  emit(ctx, 'message.deleted', a.channel.id, null, {
    id,
    channel_id: a.channel.id,
    seq: row.seq,
    author_id: row.user_id,
    thread_root_id: row.thread_root_id,
  });
  if (row.thread_root_id) threadUpdated(ctx, row.thread_root_id);
  return row;
}

export function listMessages(ctx: AppContext, actor: Actor, channelId: number, q: { before_seq?: number; after_seq?: number; around_seq?: number; limit: number }) {
  const { db } = ctx;
  readableChannelFor(db, actor, channelId);
  const base = 'select * from messages where channel_id = ? and seq is not null';
  let rows: MessageRow[];
  if (q.after_seq !== undefined) {
    rows = db.all<MessageRow>(`${base} and seq > ? order by seq asc limit ?`, channelId, q.after_seq, q.limit);
  } else if (q.around_seq !== undefined) {
    const half = Math.floor(q.limit / 2);
    const before = db.all<MessageRow>(`${base} and seq < ? order by seq desc limit ?`, channelId, q.around_seq, half).reverse();
    const after = db.all<MessageRow>(`${base} and seq >= ? order by seq asc limit ?`, channelId, q.around_seq, q.limit - before.length);
    rows = [...before, ...after];
  } else if (q.before_seq !== undefined) {
    rows = db.all<MessageRow>(`${base} and seq < ? order by seq desc limit ?`, channelId, q.before_seq, q.limit).reverse();
  } else {
    rows = db.all<MessageRow>(`${base} order by seq desc limit ?`, channelId, q.limit).reverse();
  }
  const first = rows[0]?.seq;
  const last = rows[rows.length - 1]?.seq;
  const hasBefore = first != null ? !!db.get(`${base} and seq < ? limit 1`, channelId, first) : q.before_seq !== undefined ? false : false;
  const hasAfter = last != null ? !!db.get(`${base} and seq > ? limit 1`, channelId, last) : false;
  return { messages: messageViews(db, rows), has_more_before: hasBefore, has_more_after: hasAfter };
}

export function replies(ctx: AppContext, actor: Actor, rootId: number, q: { after_id?: number; limit: number }) {
  const { db } = ctx;
  const a = messageFor(db, actor, rootId);
  if (a.message.thread_root_id != null) throw E.invalid('thread_root_invalid', '스레드 뿌리 메시지가 아닙니다.');
  const rows = db.all<MessageRow>('select * from messages where thread_root_id = ? and id > ? order by id asc limit ?', rootId, q.after_id ?? 0, q.limit + 1);
  const more = rows.length > q.limit;
  return { root: messageView(db, a.message), replies: messageViews(db, rows.slice(0, q.limit)), has_more: more };
}

export function addReaction(ctx: AppContext, actor: Actor, messageId: number, emoji: string): void {
  const { db } = ctx;
  const a = messageFor(db, actor, messageId);
  if (a.message.deleted_at != null) throw E.notFound('메시지를 찾을 수 없습니다.');
  authorize(actor, 'channel.post', a);
  const e = emoji.normalize('NFC');
  if (db.get('select 1 from reactions where message_id = ? and user_id = ? and emoji = ?', messageId, actor.id, e)) return;
  const kinds = db.get<{ n: number }>('select count(distinct emoji) as n from reactions where message_id = ? and emoji <> ?', messageId, e)!.n;
  const exists = !!db.get('select 1 from reactions where message_id = ? and emoji = ?', messageId, e);
  if (!exists && kinds >= LIMITS.reactionsPerMessageMax) throw E.invalid('too_many_reactions', `한 메시지에 이모지는 ${LIMITS.reactionsPerMessageMax}종까지입니다.`);
  db.run('insert into reactions (message_id, user_id, emoji, created_at) values (?, ?, ?, ?)', messageId, actor.id, e, ctx.clock.now());
  emit(ctx, 'reaction.added', a.channel.id, null, { message_id: messageId, channel_id: a.channel.id, thread_root_id: a.message.thread_root_id, user_id: actor.id, emoji: e });
}

export function removeReaction(ctx: AppContext, actor: Actor, messageId: number, emoji: string): void {
  const { db } = ctx;
  const a = messageFor(db, actor, messageId);
  const e = emoji.normalize('NFC');
  const r = db.run('delete from reactions where message_id = ? and user_id = ? and emoji = ?', messageId, actor.id, e);
  if (r.changes === 0) return;
  emit(ctx, 'reaction.removed', a.channel.id, null, { message_id: messageId, channel_id: a.channel.id, thread_root_id: a.message.thread_root_id, user_id: actor.id, emoji: e });
}

// ── 스레드 목록·읽음·구독 ─────────────────────────────

function threadRoot(ctx: AppContext, actor: Actor, rootId: number): MessageRow {
  const a = messageFor(ctx.db, actor, rootId);
  if (a.message.thread_root_id != null) throw E.invalid('thread_root_invalid', '스레드 뿌리 메시지가 아닙니다.');
  return a.message;
}

export function threadRead(ctx: AppContext, actor: Actor, rootId: number, lastReadReplyId: number): number {
  threadRoot(ctx, actor, rootId);
  const { db } = ctx;
  const cur = db.get<{ last_read_reply_id: number | null }>('select last_read_reply_id from thread_subs where root_id = ? and user_id = ?', rootId, actor.id);
  const next = Math.max(cur?.last_read_reply_id ?? 0, lastReadReplyId);
  db.run(
    `insert into thread_subs (root_id, user_id, subscribed, last_read_reply_id, updated_at) values (?, ?, 0, ?, ?)
     on conflict (root_id, user_id) do update set last_read_reply_id = excluded.last_read_reply_id, updated_at = excluded.updated_at`,
    rootId, actor.id, next, ctx.clock.now(),
  );
  return next;
}

export function threadSubscribe(ctx: AppContext, actor: Actor, rootId: number, on: boolean): void {
  threadRoot(ctx, actor, rootId);
  ctx.db.run(
    `insert into thread_subs (root_id, user_id, subscribed, updated_at) values (?, ?, ?, ?)
     on conflict (root_id, user_id) do update set subscribed = excluded.subscribed, updated_at = excluded.updated_at`,
    rootId, actor.id, on ? 1 : 0, ctx.clock.now(),
  );
}

export function isSubscribed(ctx: AppContext, actor: Actor, rootId: number): boolean {
  return !!ctx.db.get('select 1 from thread_subs where root_id = ? and user_id = ? and subscribed = 1', rootId, actor.id);
}

export function threadList(ctx: AppContext, actor: Actor, q: { cursor?: string; limit: number }) {
  const { db } = ctx;
  let after: { at: number; id: number } | null = null;
  if (q.cursor) {
    const m = /^(\d+):(\d+)$/.exec(q.cursor);
    if (!m) throw E.validation([{ path: 'cursor', message: '커서가 올바르지 않습니다.' }]);
    after = { at: Number(m[1]), id: Number(m[2]) };
  }
  const rows = db.all<MessageRow & { last_read_reply_id: number | null; sort_at: number }>(
    `select msg.*, s.last_read_reply_id, coalesce(msg.last_reply_at, msg.created_at) as sort_at
     from thread_subs s
     join messages msg on msg.id = s.root_id
     join channel_members cm on cm.channel_id = msg.channel_id and cm.user_id = s.user_id
     where s.user_id = ? and s.subscribed = 1 and msg.reply_count > 0
       ${after ? 'and (coalesce(msg.last_reply_at, msg.created_at) < ? or (coalesce(msg.last_reply_at, msg.created_at) = ? and msg.id < ?))' : ''}
     order by sort_at desc, msg.id desc limit ?`,
    actor.id, ...(after ? [after.at, after.at, after.id] : []), q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const views = messageViews(db, page);
  const threads = page.map((r, i) => ({
    root: views[i]!,
    last_read_reply_id: r.last_read_reply_id,
    unread_reply_count: db.get<{ n: number }>(
      'select count(*) as n from messages where thread_root_id = ? and id > ? and deleted_at is null and (user_id is null or user_id <> ?)',
      r.id, r.last_read_reply_id ?? 0, actor.id,
    )!.n,
  }));
  const lastRow = page[page.length - 1];
  return { threads, next_cursor: rows.length > q.limit && lastRow ? `${lastRow.sort_at}:${lastRow.id}` : null };
}

// ── inbox (설계 10.2): 나를 부른 메시지 ─────────────────────

export function inbox(ctx: AppContext, actor: Actor, q: { cursor?: string; limit: number; include_dm: boolean; include_ai: boolean }) {
  const { db } = ctx;
  let before = Number.MAX_SAFE_INTEGER;
  if (q.cursor) {
    if (!/^\d+$/.test(q.cursor)) throw E.validation([{ path: 'cursor', message: '커서가 올바르지 않습니다.' }]);
    before = Number(q.cursor);
  }
  const rows = db.all<MessageRow & { n_kind: NotificationItem['kind']; c_kind: ChannelRow['kind']; c_name: string | null; a_name: string | null }>(
    `select msg.*, n.kind as n_kind, c.kind as c_kind, c.name as c_name, u.display_name as a_name
     from notifications n
     join messages msg on msg.id = n.message_id
     join channels c on c.id = msg.channel_id
     join channel_members cm on cm.channel_id = c.id and cm.user_id = n.user_id
     left join users u on u.id = msg.user_id
     where n.user_id = ? and n.kind <> 'channel_all' and msg.deleted_at is null and msg.id < ?
       ${q.include_dm ? '' : "and c.kind in ('public','private')"}
       ${q.include_ai ? '' : 'and msg.is_ai = 0'}
     order by msg.id desc limit ?`,
    actor.id, before, q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const items: NotificationItem[] = page.map((r) => ({
    kind: r.n_kind,
    channel_id: r.channel_id,
    channel_kind: r.c_kind,
    channel_name: r.c_name,
    message_id: r.id,
    thread_root_id: r.thread_root_id,
    author_id: r.user_id,
    author_name: r.a_name ?? '',
    author_is_ai: !!r.is_ai,
    preview: preview(r.body, LIMITS.notificationPreviewMax),
    created_at: iso(r.created_at),
  }));
  const last = page[page.length - 1];
  return { items, next_cursor: rows.length > q.limit && last ? String(last.id) : null };
}

/**
 * 시스템 메시지(DM 통화 기록, 0.7.1). author는 그 일을 한 사람(통화를 건 사람)이고 kind는 system이다.
 * readBy는 이 메시지까지 읽은 것으로 둔다. notifyIds에는 DM 알림(토스트·알림함)을 보낸다.
 */
export function postSystemMessage(ctx: AppContext, channelId: number, authorId: string, body: string, opts: { readBy?: string[]; notifyIds?: string[] } = {}): number | null {
  const { db } = ctx;
  return db.tx(() => {
    const c = db.get<ChannelRow>('select * from channels where id = ?', channelId);
    if (!c || c.archived_at != null) return null;
    const now = ctx.clock.now();
    const seq = c.last_seq + 1;
    db.run('update channels set last_seq = ? where id = ?', seq, channelId);
    const text = body.slice(0, LIMITS.messageBodyMax);
    const id = db.run(
      `insert into messages (channel_id, seq, thread_root_id, user_id, body, client_msg_id, kind, via_route, via_agent, is_ai, created_at, title)
       values (?, ?, null, ?, ?, null, 'system', null, null, 0, ?, null)`,
      channelId, seq, authorId, text, now,
    ).lastInsertRowid;
    indexMessage(ctx, id, text);
    for (const u of new Set([authorId, ...(opts.readBy ?? [])])) {
      db.run('update channel_members set last_read_seq = max(last_read_seq, ?) where channel_id = ? and user_id = ?', seq, channelId, u);
    }
    const row = getRow(ctx, id);
    emit(ctx, 'message.created', channelId, null, { message: messageView(db, row) });
    const author = db.get<{ display_name: string }>('select display_name from users where id = ?', authorId);
    for (const u of new Set(opts.notifyIds ?? [])) {
      const m = db.get<MemberRow>('select * from channel_members where channel_id = ? and user_id = ?', channelId, u);
      if (!m || u === authorId) continue;
      const r = db.run(
        'insert into notifications (user_id, message_id, kind, channel_id, created_at) values (?, ?, ?, ?, ?) on conflict do nothing',
        u, id, 'dm', channelId, now,
      );
      if (r.changes === 0) continue;
      const prefs = prefsOf(db, u);
      if (!prefs.enabled || !prefs.dm || m.notify_level === 'none') continue;
      const item: NotificationItem = {
        kind: 'dm',
        channel_id: channelId,
        channel_kind: c.kind,
        channel_name: c.name,
        message_id: id,
        thread_root_id: null,
        author_id: authorId,
        author_name: author?.display_name ?? '',
        author_is_ai: false,
        preview: preview(text, LIMITS.notificationPreviewMax),
        created_at: iso(now),
      };
      emit(ctx, 'notification', channelId, u, { item });
    }
    return id;
  });
}
