// DB 행 → 응답 모양(protocol/src/models.ts). 권한 판정은 하지 않는다: 부르는 쪽이 이미 행위자 조건으로 읽은 행만 넘긴다.
import type { Channel, ChannelInvite, ChannelView, FileMeta, Message, MyMembership, NotificationPrefs, User } from '@folio/messenger-protocol';
import type { Db } from '../db/db';
import { bool, iso, isoOrNull, qs } from '../util/misc';
import { voiceUserIds } from './voice';

export interface UserRow {
  id: string;
  display_name: string;
  role: User['role'];
  status: User['status'];
  job: string | null;
  is_ai: number;
  temp_password: number;
  delegate_id: string | null;
  effective_role: string | null;
  chat_caps: string;
  deleted: number;
  first_login_at: number | null;
}

export function userView(u: UserRow): User {
  return {
    id: u.id,
    display_name: u.display_name,
    role: u.role,
    status: u.status,
    job: u.job,
    is_ai: bool(u.is_ai),
    delegate_id: u.delegate_id,
    deleted: bool(u.deleted),
  };
}

export interface ChannelRow {
  id: number;
  kind: Channel['kind'];
  name: string | null;
  topic: string;
  created_by: string | null;
  created_at: number;
  archived_at: number | null;
  last_seq: number;
  dm_key: string | null;
  is_default: number;
  mode: Channel['mode'];
  invite_all: number;
}

export interface MemberRow {
  channel_id: number;
  user_id: string;
  role: 'owner' | 'member';
  joined_at: number;
  last_read_seq: number;
  notify_level: 'all' | 'mentions' | 'none';
  muted: number;
  starred: number;
}

export function channelView(db: Db, c: ChannelRow): Channel {
  const count = db.get<{ n: number }>('select count(*) as n from channel_members where channel_id = ?', c.id)!.n;
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    topic: c.topic,
    created_by: c.created_by,
    created_at: iso(c.created_at),
    archived_at: isoOrNull(c.archived_at),
    is_default: bool(c.is_default),
    last_seq: c.last_seq,
    member_count: count,
    dm_user_ids: c.dm_key ? c.dm_key.split(',') : [],
    mode: c.mode,
    voice_user_ids: c.mode === 'voice' || c.kind === 'dm' || c.kind === 'group_dm' ? voiceUserIds(db, c.id) : [],
    pin_count: db.get<{ n: number }>('select count(*) as n from pins where channel_id = ?', c.id)!.n,
  };
}

/** 서버가 센 안 읽은 수 (설계 6.3) */
export function unreadCounts(db: Db, c: { id: number; kind: string }, userId: string, lastReadSeq: number): { unread: number; mentions: number } {
  const unread = db.get<{ n: number }>(
    `select count(*) as n from messages where channel_id = ? and seq > ? and deleted_at is null and (user_id is null or user_id <> ?)`,
    c.id, lastReadSeq, userId,
  )!.n;
  if (c.kind === 'dm' || c.kind === 'group_dm') return { unread, mentions: unread };
  const mentions = db.get<{ n: number }>(
    `select count(*) as n from notifications n join messages m on m.id = n.message_id
     where n.user_id = ? and n.channel_id = ? and n.kind = 'mention' and m.seq > ? and m.deleted_at is null`,
    userId, c.id, lastReadSeq,
  )!.n;
  return { unread, mentions };
}

export function membershipView(db: Db, c: ChannelRow, m: MemberRow): MyMembership {
  const { unread, mentions } = unreadCounts(db, c, m.user_id, m.last_read_seq);
  return {
    role: m.role,
    joined_at: iso(m.joined_at),
    last_read_seq: m.last_read_seq,
    notify_level: m.notify_level,
    muted: bool(m.muted),
    starred: bool(m.starred),
    unread_count: unread,
    mention_count: mentions,
  };
}

export interface InviteRow {
  channel_id: number;
  user_id: string;
  invited_by: string | null;
  invited_at: number;
  state: 'pending' | 'declined';
}

/** 참여 전 초대(구성원이 아닐 때만 부른다). 보관된 채널·공개가 아닌 채널·거절한 초대는 null */
export function inviteFor(db: Db, c: ChannelRow, userId: string): ChannelInvite | null {
  if (c.kind !== 'public' || c.archived_at != null || c.is_default) return null;
  const i = db.get<InviteRow>('select * from channel_invites where channel_id = ? and user_id = ?', c.id, userId);
  if (i) return i.state === 'pending' ? { invited_by: i.invited_by, invited_at: iso(i.invited_at) } : null;
  return c.invite_all ? { invited_by: c.created_by, invited_at: iso(c.created_at) } : null;
}

export function channelViewFor(db: Db, c: ChannelRow, userId: string): ChannelView {
  const m = db.get<MemberRow>('select * from channel_members where channel_id = ? and user_id = ?', c.id, userId);
  return { ...channelView(db, c), me: m ? membershipView(db, c, m) : null, invite: m ? null : inviteFor(db, c, userId) };
}

export interface MessageRow {
  id: number;
  channel_id: number;
  seq: number | null;
  thread_root_id: number | null;
  user_id: string | null;
  body: string;
  client_msg_id: string | null;
  kind: 'user' | 'system';
  via_route: 'app' | 'cli' | 'mcp' | null;
  via_agent: string | null;
  is_ai: number;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  reply_count: number;
  last_reply_at: number | null;
  last_reply_id: number | null;
  title: string | null;
}

export interface FileRow {
  id: string;
  uploaded_by: string;
  name: string;
  content_type: string;
  size: number;
  sha256: string;
  width: number | null;
  height: number | null;
  status: 'ready' | 'blocked';
  message_id: number | null;
  created_at: number;
}

export function fileView(f: FileRow): FileMeta {
  return {
    id: f.id,
    name: f.name,
    content_type: f.content_type,
    size: f.size,
    sha256: f.sha256,
    width: f.width,
    height: f.height,
    status: f.status,
    uploaded_by: f.uploaded_by,
    message_id: f.message_id,
    created_at: iso(f.created_at),
  };
}

/** 메시지 여러 개를 멘션·파일·반응과 함께 만든다(질의 네 번) */
export function messageViews(db: Db, rows: MessageRow[]): Message[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const ph = qs(ids.length);
  const mentions = db.all<{ message_id: number; kind: 'user' | 'channel' | 'here'; target: string }>(
    `select message_id, kind, target from mentions where message_id in (${ph}) order by kind, target`, ...ids);
  const files = db.all<FileRow>(`select * from files where message_id in (${ph}) order by created_at, id`, ...ids);
  const reactions = db.all<{ message_id: number; emoji: string; user_id: string }>(
    `select message_id, emoji, user_id from reactions where message_id in (${ph}) order by created_at, user_id`, ...ids);
  const pins = new Map(db.all<{ message_id: number; pinned_at: number }>(`select message_id, pinned_at from pins where message_id in (${ph})`, ...ids).map((p) => [p.message_id, p.pinned_at]));
  const mm = new Map<number, Message['mentions']>();
  for (const m of mentions) {
    const a = mm.get(m.message_id) ?? [];
    a.push({ kind: m.kind, target: m.kind === 'user' ? m.target : null });
    mm.set(m.message_id, a);
  }
  const fm = new Map<number, FileMeta[]>();
  for (const f of files) {
    const a = fm.get(f.message_id!) ?? [];
    a.push(fileView(f));
    fm.set(f.message_id!, a);
  }
  const rm = new Map<number, Map<string, string[]>>();
  for (const r of reactions) {
    const byEmoji = rm.get(r.message_id) ?? new Map<string, string[]>();
    const a = byEmoji.get(r.emoji) ?? [];
    a.push(r.user_id);
    byEmoji.set(r.emoji, a);
    rm.set(r.message_id, byEmoji);
  }
  return rows.map((r) => {
    const deleted = r.deleted_at != null;
    return {
      id: r.id,
      channel_id: r.channel_id,
      seq: r.seq,
      thread_root_id: r.thread_root_id,
      user_id: r.user_id,
      kind: r.kind,
      body: deleted ? '' : r.body,
      client_msg_id: r.client_msg_id,
      via: r.via_route ? { route: r.via_route, agent: r.via_agent } : null,
      is_ai: bool(r.is_ai),
      created_at: iso(r.created_at),
      edited_at: isoOrNull(r.edited_at),
      deleted_at: isoOrNull(r.deleted_at),
      reply_count: r.reply_count,
      last_reply_at: isoOrNull(r.last_reply_at),
      mentions: deleted ? [] : (mm.get(r.id) ?? []),
      files: deleted ? [] : (fm.get(r.id) ?? []),
      reactions: deleted
        ? []
        : [...(rm.get(r.id) ?? new Map<string, string[]>()).entries()].map(([emoji, users]) => ({ emoji, count: users.length, user_ids: users })),
      title: deleted ? null : r.title,
      pinned_at: deleted ? null : isoOrNull(pins.get(r.id) ?? null),
    };
  });
}

export function messageView(db: Db, row: MessageRow): Message {
  return messageViews(db, [row])[0]!;
}

export interface PrefsRow {
  enabled: number;
  dm: number;
  mention: number;
  thread_reply: number;
}

export function prefsOf(db: Db, userId: string): NotificationPrefs {
  const p = db.get<PrefsRow>('select * from user_prefs where user_id = ?', userId);
  if (!p) return { enabled: true, dm: true, mention: true, thread_reply: true };
  return { enabled: bool(p.enabled), dm: bool(p.dm), mention: bool(p.mention), thread_reply: bool(p.thread_reply) };
}
