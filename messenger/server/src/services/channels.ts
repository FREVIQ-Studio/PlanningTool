// 채널·구성원·읽음 (설계 6.2, 6.3, 5.6, 9.1)
import { LIMITS, type ChannelMode, type ChannelView, type MyChannelPrefsRequest } from '@folio/messenger-protocol';
import type { z } from 'zod';
import { kickFromVoice } from './voice';
import type { Actor, AppContext } from '../context';
import { authorize, channelFor, readableChannelFor } from '../authz';
import { E } from '../util/errors';
import { iso, qs } from '../util/misc';
import { emit } from './events';
import { channelView, channelViewFor, membershipView, unreadCounts, type ChannelRow, type MemberRow, type UserRow } from './views';

export const DEFAULT_CHANNEL_NAME = '일반';

export const nameKey = (name: string): string => name.normalize('NFC').trim().toLowerCase();

export function ensureDefaultChannel(ctx: AppContext): ChannelRow {
  const { db } = ctx;
  const c = db.get<ChannelRow>('select * from channels where is_default = 1');
  if (c) return c;
  return db.tx(() => {
    const id = db.run(
      `insert into channels (kind, name, name_key, topic, created_by, created_at, is_default) values ('public', ?, ?, '', null, ?, 1)`,
      DEFAULT_CHANNEL_NAME, nameKey(DEFAULT_CHANNEL_NAME), ctx.clock.now(),
    ).lastInsertRowid;
    return db.get<ChannelRow>('select * from channels where id = ?', id)!;
  });
}

function channelRow(ctx: AppContext, id: number): ChannelRow {
  return ctx.db.get<ChannelRow>('select * from channels where id = ?', id)!;
}

function memberCount(ctx: AppContext, channelId: number): number {
  return ctx.db.get<{ n: number }>('select count(*) as n from channel_members where channel_id = ?', channelId)!.n;
}

/** 구성원으로 넣는다(이미 있으면 false). member.joined를 채널 구성원에게 보낸다 */
export function joinChannel(ctx: AppContext, c: ChannelRow, userId: string, role: 'owner' | 'member', notify: 'all' | 'mentions' = 'mentions'): boolean {
  const r = ctx.db.run(
    `insert into channel_members (channel_id, user_id, role, joined_at, notify_level) values (?, ?, ?, ?, ?) on conflict do nothing`,
    c.id, userId, role, ctx.clock.now(), notify,
  );
  if (r.changes === 0) return false;
  ctx.db.run('delete from channel_invites where channel_id = ? and user_id = ?', c.id, userId);
  emit(ctx, 'member.joined', c.id, null, { channel_id: c.id, user_id: userId, member_count: memberCount(ctx, c.id) });
  return true;
}

function activeUsers(ctx: AppContext, ids: string[], reason: 'dm_target_invalid' | 'validation'): UserRow[] {
  const uniq = [...new Set(ids.map((s) => s.toLowerCase()))];
  if (uniq.length === 0) return [];
  const rows = ctx.db.all<UserRow>(`select * from users where id in (${qs(uniq.length)}) and deleted = 0 and status = 'active'`, ...uniq);
  if (rows.length !== uniq.length) {
    if (reason === 'dm_target_invalid') throw E.invalid('dm_target_invalid', '대화할 수 없는 사용자가 있습니다.');
    throw E.validation([{ path: 'user_ids', message: '없거나 비활성인 사용자가 있습니다.' }]);
  }
  return rows;
}

export function listChannels(ctx: AppContext, actor: Actor, q: { scope: 'joined' | 'all'; include_dm: boolean; include_archived: boolean }): ChannelView[] {
  const { db } = ctx;
  const rows = db.all<ChannelRow>(
    `select c.* from channels c
     where (c.id in (select channel_id from channel_members where user_id = ?) ${q.scope === 'all' ? "or c.kind = 'public'" : ''})
       ${q.include_dm ? '' : "and c.kind in ('public','private')"}
       ${q.include_archived ? '' : 'and c.archived_at is null'}
     order by c.is_default desc, c.kind, c.name_key, c.id`,
    actor.id,
  );
  return rows.map((c) => channelViewFor(db, c, actor.id));
}

/** 참여 전 초대된 공개 채널(sync의 invites). 구성원이 아니고 거절하지 않은 것만 */
export function listInvites(ctx: AppContext, actor: Actor): ChannelView[] {
  const { db } = ctx;
  const rows = db.all<ChannelRow>(
    `select c.* from channels c
     left join channel_invites i on i.channel_id = c.id and i.user_id = ?
     where c.kind = 'public' and c.archived_at is null and c.is_default = 0
       and not exists (select 1 from channel_members m where m.channel_id = c.id and m.user_id = ?)
       and ((i.state is null and c.invite_all = 1) or i.state = 'pending')
     order by c.id`,
    actor.id, actor.id,
  );
  return rows.map((c) => channelViewFor(db, c, actor.id));
}

/** 초대 거절: 목록에서 숨긴다. 내 다른 기기에 channel.uninvited. 구성원이면 거절할 것이 없다 */
export function declineInvite(ctx: AppContext, actor: Actor, id: number): void {
  const { db } = ctx;
  const a = channelFor(db, actor, id);
  if (a.member) throw E.invalid('already_member', '이미 참여한 채널입니다.');
  markDeclined(ctx, id, actor.id);
  emit(ctx, 'channel.uninvited', id, actor.id, { channel_id: id });
}

/** 나가거나 거절한 사람에게 공개 채널이 다시 '초대됨'으로 뜨지 않게 한다 */
function markDeclined(ctx: AppContext, channelId: number, userId: string): void {
  ctx.db.run(
    `insert into channel_invites (channel_id, user_id, invited_by, invited_at, state) values (?, ?, null, ?, 'declined')
     on conflict (channel_id, user_id) do update set state = 'declined'`,
    channelId, userId, ctx.clock.now(),
  );
}

/** 공개 채널에 초대를 건다(이미 구성원이거나 거절한 사람은 건너뛴다). 알림 없이 목록에만 보이게 channel.invited를 보낸다 */
function inviteToPublic(ctx: AppContext, actor: Actor, c: ChannelRow, all: boolean, ids: string[]): void {
  const { db } = ctx;
  const now = ctx.clock.now();
  const targets = all
    ? db.all<{ id: string }>(
      `select u.id from users u where u.deleted = 0 and u.status = 'active'
         and not exists (select 1 from channel_members m where m.channel_id = ? and m.user_id = u.id) order by u.id`, c.id).map((u) => u.id)
    : activeUsers(ctx, ids, 'validation').map((u) => u.id)
      .filter((u) => !db.get('select 1 from channel_members where channel_id = ? and user_id = ?', c.id, u));
  for (const uid of targets) {
    if (!all) {
      db.run(
        `insert into channel_invites (channel_id, user_id, invited_by, invited_at, state) values (?, ?, ?, ?, 'pending')
         on conflict (channel_id, user_id) do nothing`,
        c.id, uid, actor.id, now,
      );
    }
    const view = channelViewFor(db, c, uid);
    if (view.invite) emit(ctx, 'channel.invited', c.id, uid, { channel: view });
  }
}

/** 내 채널·DM 목록 순서. 없으면 빈 배열(앱이 기본 순서로 그린다) */
export function channelOrder(ctx: AppContext, userId: string): number[] {
  const r = ctx.db.get<{ channel_ids: string }>('select channel_ids from channel_order where user_id = ?', userId);
  if (!r) return [];
  try {
    const v = JSON.parse(r.channel_ids) as unknown;
    return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x) && x > 0) : [];
  } catch {
    return [];
  }
}

/** 순서를 통째로 바꾼다(겹친 ID는 처음 것만). 내 다른 기기에 channel_order.updated */
export function setChannelOrder(ctx: AppContext, actor: Actor, ids: number[]): number[] {
  const order = [...new Set(ids)];
  ctx.db.run(
    `insert into channel_order (user_id, channel_ids, updated_at) values (?, ?, ?)
     on conflict (user_id) do update set channel_ids = excluded.channel_ids, updated_at = excluded.updated_at`,
    actor.id, JSON.stringify(order), ctx.clock.now(),
  );
  emit(ctx, 'channel_order.updated', null, actor.id, { channel_ids: order });
  return order;
}

export function getChannel(ctx: AppContext, actor: Actor, id: number): ChannelView {
  const a = channelFor(ctx.db, actor, id, { adminMeta: true });
  return channelViewFor(ctx.db, a.channel, actor.id);
}

export function createChannel(
  ctx: AppContext, actor: Actor,
  body: { kind: 'public' | 'private'; name: string; topic: string; member_ids: string[]; mode?: ChannelMode; invite?: 'all' | 'selected'; invite_ids?: string[] },
): { id: number } {
  authorize(actor, 'channel.create');
  const { db } = ctx;
  const name = body.name.normalize('NFC').trim();
  if (db.get('select 1 from channels where name_key = ?', nameKey(name))) throw E.conflict('name_taken', '이미 쓰는 채널 이름입니다.');
  const n = db.get<{ n: number }>("select count(*) as n from channels where kind in ('public','private')")!.n;
  if (n >= LIMITS.channelsMax) throw E.invalid('channel_limit', `채널은 ${LIMITS.channelsMax}개까지 만들 수 있습니다.`);
  const others = activeUsers(ctx, body.member_ids.filter((u) => u.toLowerCase() !== actor.id), 'validation');
  const now = ctx.clock.now();
  const inviteAll = body.kind === 'public' && (body.invite ?? 'all') === 'all';
  const id = db.run(
    'insert into channels (kind, name, name_key, topic, created_by, created_at, mode, invite_all) values (?, ?, ?, ?, ?, ?, ?, ?)',
    body.kind, name, nameKey(name), body.topic, actor.id, now, body.mode ?? 'chat', inviteAll ? 1 : 0,
  ).lastInsertRowid;
  const c = channelRow(ctx, id);
  // AI는 채널 소유자가 될 수 없다(설계 10.3)
  db.run('insert into channel_members (channel_id, user_id, role, joined_at) values (?, ?, ?, ?)', id, actor.id, actor.isAi ? 'member' : 'owner', now);
  for (const u of others) db.run('insert into channel_members (channel_id, user_id, role, joined_at) values (?, ?, ?, ?)', id, u.id, 'member', now);
  for (const uid of [actor.id, ...others.map((u) => u.id)]) emit(ctx, 'channel.created', id, uid, { channel: channelViewFor(db, c, uid) });
  if (body.kind === 'public') inviteToPublic(ctx, actor, c, inviteAll, body.invite_ids ?? []);
  return { id };
}

export function openDm(ctx: AppContext, actor: Actor, userIds: string[]): { id: number; created: boolean } {
  const { db } = ctx;
  const set = [...new Set([actor.id, ...userIds.map((u) => u.toLowerCase())])].sort();
  const key = set.join(',');
  const existing = db.get<ChannelRow>('select * from channels where dm_key = ?', key);
  if (existing) return { id: existing.id, created: false };
  authorize(actor, 'dm.open_new');
  const others = set.filter((u) => u !== actor.id);
  activeUsers(ctx, others, 'dm_target_invalid');
  const now = ctx.clock.now();
  const kind = set.length <= 2 ? 'dm' : 'group_dm';
  const id = db.run('insert into channels (kind, topic, created_by, created_at, dm_key) values (?, ?, ?, ?, ?)', kind, '', actor.id, now, key).lastInsertRowid;
  for (const u of set) db.run(`insert into channel_members (channel_id, user_id, role, joined_at, notify_level) values (?, ?, 'member', ?, 'all')`, id, u, now);
  const c = channelRow(ctx, id);
  for (const u of set) emit(ctx, 'channel.created', id, u, { channel: channelViewFor(db, c, u) });
  return { id, created: true };
}

function audit(ctx: AppContext, actor: Actor, action: string, target: string, route: string): void {
  ctx.db.run('insert into audit_log (actor, action, target, route, created_at) values (?, ?, ?, ?, ?)', actor.id, action, target, route, ctx.clock.now());
}

export function updateChannel(ctx: AppContext, actor: Actor, id: number, body: { name?: string; topic?: string }): void {
  const { db } = ctx;
  const a = channelFor(db, actor, id, { adminMeta: true });
  authorize(actor, 'channel.manage', a);
  if (a.channel.archived_at != null) throw E.invalid('channel_archived', '보관된 채널입니다.');
  if (body.name !== undefined) {
    const name = body.name.normalize('NFC').trim();
    const clash = db.get<{ id: number }>('select id from channels where name_key = ?', nameKey(name));
    if (clash && clash.id !== id) throw E.conflict('name_taken', '이미 쓰는 채널 이름입니다.');
    db.run('update channels set name = ?, name_key = ? where id = ?', name, nameKey(name), id);
  }
  if (body.topic !== undefined) db.run('update channels set topic = ? where id = ?', body.topic, id);
  if (a.member?.role !== 'owner') audit(ctx, actor, 'channel.update_as_admin', String(id), 'channels.update');
  emit(ctx, 'channel.updated', id, null, { channel: channelView(db, channelRow(ctx, id)) });
}

export function archiveChannel(ctx: AppContext, actor: Actor, id: number): void {
  const { db } = ctx;
  const a = channelFor(db, actor, id, { adminMeta: true });
  authorize(actor, 'channel.manage', a);
  if (a.channel.is_default) throw E.forbidden('forbidden', '기본 채널은 보관할 수 없습니다.');
  if (a.channel.archived_at != null) return;
  const now = ctx.clock.now();
  db.run('update channels set archived_at = ? where id = ?', now, id);
  if (a.member?.role !== 'owner') audit(ctx, actor, 'channel.archive_as_admin', String(id), 'channels.archive');
  emit(ctx, 'channel.archived', id, null, { channel_id: id, archived_at: iso(now) });
}

export function joinPublic(ctx: AppContext, actor: Actor, id: number): boolean {
  const a = channelFor(ctx.db, actor, id);
  if (a.member) return false;
  authorize(actor, 'channel.join', a);
  return joinChannel(ctx, a.channel, actor.id, 'member');
}

export function leaveChannel(ctx: AppContext, actor: Actor, id: number): boolean {
  const { db } = ctx;
  const a = channelFor(db, actor, id);
  if (!a.member && a.channel.kind === 'public') return false; // 이미 나감(멱등)
  authorize(actor, 'channel.leave', a);
  db.run('delete from channel_members where channel_id = ? and user_id = ?', id, actor.id);
  if (a.channel.kind === 'public') markDeclined(ctx, id, actor.id);
  emit(ctx, 'member.left', id, actor.id, { channel_id: id, user_id: actor.id, reason: 'left' });
  kickFromVoice(ctx, id, actor.id);
  return true;
}

export function members(ctx: AppContext, actor: Actor, id: number) {
  const a = channelFor(ctx.db, actor, id);
  if (!a.member && a.channel.kind !== 'public') throw E.notFound('채널을 찾을 수 없습니다.');
  return ctx.db
    .all<MemberRow>('select * from channel_members where channel_id = ? order by joined_at, user_id', id)
    .map((m) => ({ user_id: m.user_id, role: m.role, joined_at: iso(m.joined_at) }));
}

export function invite(ctx: AppContext, actor: Actor, id: number, userIds: string[]): string[] {
  const { db } = ctx;
  const a = channelFor(db, actor, id);
  authorize(actor, 'channel.invite', a);
  const users = activeUsers(ctx, userIds, 'validation');
  const added: string[] = [];
  for (const u of users) {
    if (joinChannel(ctx, a.channel, u.id, 'member')) {
      added.push(u.id);
      emit(ctx, 'channel.created', id, u.id, { channel: channelViewFor(db, channelRow(ctx, id), u.id) });
    }
  }
  return added;
}

export function kick(ctx: AppContext, actor: Actor, id: number, userId: string): void {
  const { db } = ctx;
  const a = channelFor(db, actor, id, { adminMeta: true });
  authorize(actor, 'channel.kick', a);
  const target = userId.toLowerCase();
  if (a.channel.is_default) throw E.forbidden('forbidden', '기본 채널에서는 내보낼 수 없습니다.');
  const r = db.run('delete from channel_members where channel_id = ? and user_id = ?', id, target);
  if (r.changes === 0) return;
  if (a.channel.kind === 'public') markDeclined(ctx, id, target);
  audit(ctx, actor, 'channel.kick', `${id}:${target}`, 'channels.kick');
  emit(ctx, 'member.left', id, target, { channel_id: id, user_id: target, reason: 'kicked' });
  kickFromVoice(ctx, id, target);
}

export function setMyPrefs(ctx: AppContext, actor: Actor, id: number, body: z.infer<typeof MyChannelPrefsRequest>) {
  const { db } = ctx;
  const a = readableChannelFor(db, actor, id);
  if (body.notify_level !== undefined) db.run('update channel_members set notify_level = ? where channel_id = ? and user_id = ?', body.notify_level, id, actor.id);
  if (body.muted !== undefined) db.run('update channel_members set muted = ? where channel_id = ? and user_id = ?', body.muted ? 1 : 0, id, actor.id);
  if (body.starred !== undefined) db.run('update channel_members set starred = ? where channel_id = ? and user_id = ?', body.starred ? 1 : 0, id, actor.id);
  return myMembership(ctx, a.channel, actor.id);
}

export function myMembership(ctx: AppContext, c: ChannelRow, userId: string) {
  const m = ctx.db.get<MemberRow>('select * from channel_members where channel_id = ? and user_id = ?', c.id, userId);
  if (!m) throw E.notFound('채널을 찾을 수 없습니다.');
  return membershipView(ctx.db, c, m);
}

/** 읽음은 올리기만 한다. 내 다른 기기에 read.updated */
export function markRead(ctx: AppContext, actor: Actor, id: number, upto: number | undefined) {
  const { db } = ctx;
  const a = readableChannelFor(db, actor, id);
  const target = Math.min(upto ?? a.channel.last_seq, a.channel.last_seq);
  const next = Math.max(a.member!.last_read_seq, target);
  if (next !== a.member!.last_read_seq) db.run('update channel_members set last_read_seq = ? where channel_id = ? and user_id = ?', next, id, actor.id);
  const { unread, mentions } = unreadCounts(db, a.channel, actor.id, next);
  if (next !== a.member!.last_read_seq) {
    emit(ctx, 'read.updated', id, actor.id, { channel_id: id, last_read_seq: next, unread_count: unread, mention_count: mentions });
  }
  return { channel_id: id, last_read_seq: next, unread_count: unread, mention_count: mentions };
}

export function unreadList(ctx: AppContext, actor: Actor, q: { channel_ids?: number[]; include_dm: boolean; hide_voice?: boolean }) {
  const { db } = ctx;
  const rows = db.all<ChannelRow & { last_read_seq: number }>(
    `select c.*, m.last_read_seq from channels c join channel_members m on m.channel_id = c.id and m.user_id = ?
     where c.archived_at is null ${q.include_dm ? '' : "and c.kind in ('public','private')"}
     ${q.channel_ids?.length ? `and c.id in (${qs(q.channel_ids.length)})` : ''}
     order by c.id`,
    actor.id, ...(q.channel_ids ?? []),
  );
  return rows.map((c) => {
    const { unread, mentions } = q.hide_voice && c.mode === 'voice' ? { unread: 0, mentions: 0 } : unreadCounts(db, c, actor.id, c.last_read_seq);
    return { channel_id: c.id, last_seq: c.last_seq, last_read_seq: c.last_read_seq, unread_count: unread, mention_count: mentions };
  });
}

export function channelViewById(ctx: AppContext, actor: Actor, id: number): ChannelView {
  return channelViewFor(ctx.db, channelRow(ctx, id), actor.id);
}
