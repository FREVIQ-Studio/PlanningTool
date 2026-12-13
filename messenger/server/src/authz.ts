// 권한 판정 (설계 11.2: RLS에 해당하는 것)
//  1. 판정은 이 모듈에만 있다: authorize(행위자, 동작, 대상). 처리기는 역할을 직접 비교하지 않는다.
//  2. 기본은 거부다. 경로마다 정책(ROUTE_POLICIES)을 선언하지 않으면 서버가 시작되지 않는다(http/routes.ts).
//  3. 자료 접근 함수는 행위자를 인자로 받고 구성원 조건이 SQL 안에 들어간다(아래 *For 함수).
//  4. 볼 수 없는 것은 없는 것처럼 답한다(비공개 채널·DM은 404). 예외: 채널 이름 충돌.
//  5. 이벤트 전달도 같은 판정(services/events.ts canReceive: 현재 구성원 또는 대상 사용자).
import type { RouteDef } from '@folio/messenger-protocol';
import type { Actor } from './context';
import type { Db } from './db/db';
import { E } from './util/errors';
import type { ChannelRow, FileRow, MemberRow, MessageRow } from './services/views';

const RANK = { viewer: 1, editor: 2, admin: 3 } as const;

export type Action =
  | 'channel.create'
  | 'channel.post'
  | 'channel.manage'
  | 'channel.join'
  | 'channel.leave'
  | 'channel.invite'
  | 'channel.kick'
  | 'message.edit'
  | 'message.delete'
  | 'message.pin'
  | 'message.unpin'
  | 'message.broadcast'
  | 'dm.open_new'
  | 'file.upload_over_caution';

export interface Target {
  channel?: ChannelRow;
  member?: MemberRow | null;
  message?: MessageRow;
  pin?: { pinned_by: string };
  usageLevel?: 'ok' | 'caution' | 'limit' | 'critical';
}

/** 판정 하나. 통과하지 않으면 ApiError를 던진다 */
export function authorize(actor: Actor, action: Action, t: Target = {}): void {
  switch (action) {
    case 'channel.create':
      // 만들기는 editor 이상(O-8). AI는 chat.manage(경로 수준에서 확인) + 위임자 기준 editor 이상
      if (RANK[actor.effectiveRole] < RANK.editor) throw E.forbidden('role_required', '채널은 편집자 이상만 만들 수 있습니다.', { role: 'editor' });
      return;
    case 'channel.post':
      requireMember(t);
      if (t.channel!.archived_at != null) throw E.invalid('channel_archived', '보관된 채널입니다.');
      return;
    case 'channel.manage':
      // 소유자 또는 워크스페이스 관리자(재확인 30분 안). DM은 이름·보관이 없다
      if (t.channel!.kind === 'dm' || t.channel!.kind === 'group_dm') throw E.forbidden('forbidden', 'DM은 이름을 바꾸거나 보관할 수 없습니다.');
      if (t.member?.role === 'owner' && !actor.isAi) return;
      if (actor.role === 'admin' && !actor.isAi) {
        if (!actor.adminWindow) throw E.unauth('reverify_required', '관리 동작은 30분 안에 다시 확인해야 합니다.');
        return;
      }
      throw E.forbidden('forbidden', '채널 소유자나 관리자만 할 수 있습니다.');
    case 'channel.join':
      if (t.channel!.kind !== 'public') throw E.notFound('채널을 찾을 수 없습니다.');
      if (t.channel!.archived_at != null) throw E.invalid('channel_archived', '보관된 채널입니다.');
      return;
    case 'channel.leave':
      requireMember(t);
      if (t.channel!.kind === 'dm' || t.channel!.kind === 'group_dm') throw E.forbidden('forbidden', 'DM은 나갈 수 없습니다.');
      if (t.channel!.is_default) throw E.forbidden('forbidden', '기본 채널은 나갈 수 없습니다.');
      return;
    case 'channel.invite':
      requireMember(t);
      if (t.channel!.kind === 'dm' || t.channel!.kind === 'group_dm') throw E.forbidden('forbidden', 'DM에는 초대할 수 없습니다.');
      if (t.channel!.archived_at != null) throw E.invalid('channel_archived', '보관된 채널입니다.');
      return;
    case 'channel.kick':
      if (t.channel!.kind === 'dm' || t.channel!.kind === 'group_dm') throw E.forbidden('forbidden', 'DM에서는 내보낼 수 없습니다.');
      if (t.member?.role === 'owner' && !actor.isAi) return;
      if (actor.role === 'admin' && !actor.isAi) {
        if (!actor.adminWindow) throw E.unauth('reverify_required', '관리 동작은 30분 안에 다시 확인해야 합니다.');
        return;
      }
      throw E.forbidden('forbidden', '채널 소유자나 관리자만 내보낼 수 있습니다.');
    case 'message.edit':
    case 'message.delete':
      if (t.message!.kind !== 'user' || t.message!.user_id !== actor.id) throw E.forbidden('not_author', '본인 메시지만 고칠 수 있습니다.');
      return;
    case 'message.pin':
      authorize(actor, 'channel.post', t);
      return;
    case 'message.unpin':
      // 고정한 사람·글쓴이·채널 소유자·관리자(재확인 30분). DM은 구성원 모두. AI는 자기가 고정했거나 쓴 것만
      authorize(actor, 'channel.post', t);
      if (t.pin!.pinned_by === actor.id || t.message!.user_id === actor.id) return;
      if (!actor.isAi) {
        if (t.channel!.kind === 'dm' || t.channel!.kind === 'group_dm' || t.member!.role === 'owner') return;
        if (actor.role === 'admin') {
          if (!actor.adminWindow) throw E.unauth('reverify_required', '관리 동작은 30분 안에 다시 확인해야 합니다.');
          return;
        }
      }
      throw E.forbidden('unpin_forbidden', '고정한 사람, 글쓴이, 채널 소유자나 관리자만 고정을 풀 수 있습니다.');
    case 'message.broadcast':
      if (actor.isAi) throw E.forbidden('ai_broadcast_forbidden', 'AI는 @채널·@여기를 쓸 수 없습니다.');
      return;
    case 'dm.open_new':
      if (actor.isAi) throw E.forbidden('ai_cannot_open_dm', 'AI는 새 DM을 열 수 없습니다. 사람이 먼저 연 DM에서만 씁니다.');
      return;
    case 'file.upload_over_caution':
      if (t.usageLevel === 'critical') throw E.storage('storage', '파일 저장소가 가득 찼습니다.');
      if (t.usageLevel === 'limit' && !(actor.role === 'admin' && !actor.isAi)) throw E.storage('storage', '파일 저장소 한도에 가까워 관리자만 올릴 수 있습니다.');
      return;
    default: {
      const never: never = action;
      throw new Error(`정책 없는 동작: ${String(never)}`);
    }
  }
}

function requireMember(t: Target): void {
  if (!t.member) {
    // 공개 채널은 존재가 보이므로 403, 그 밖은 존재를 숨긴다
    if (t.channel!.kind === 'public') throw E.forbidden('not_member', '채널 구성원이 아닙니다.');
    throw E.notFound('채널을 찾을 수 없습니다.');
  }
}

// ── 경로 수준 판정 (경로 표의 auth·aiCap) ──────────────────────

export function authorizeRoute(actor: Actor, route: RouteDef): void {
  if (route.auth === 'admin') {
    if (actor.isAi) {
      if (!actor.caps.has('chat.admin') || actor.effectiveRole !== 'admin') throw E.forbidden('capability_missing', '이 동작에는 chat.admin 능력이 필요합니다.', { capability: 'chat.admin' });
    } else if (actor.role !== 'admin') {
      throw E.forbidden('role_required', '관리자만 할 수 있습니다.', { role: 'admin' });
    } else if (!actor.adminWindow) {
      throw E.unauth('reverify_required', '관리 동작은 30분 안에 다시 확인해야 합니다.');
    }
  }
  if (actor.isAi && route.aiCap && (route.write || route.auth === 'admin') && !actor.caps.has(route.aiCap)) {
    throw E.forbidden('capability_missing', `이 동작에는 ${route.aiCap} 능력이 필요합니다.`, { capability: route.aiCap });
  }
}

// ── 행위자 조건이 SQL 안에 든 자료 접근 ─────────────────────────

export interface ChannelAccess {
  channel: ChannelRow;
  member: MemberRow | null;
}

/** 채널과 내 구성원 행. 공개 채널이거나 내가 구성원일 때만 돌려준다. 관리자는 비공개 채널 머리 정보도(본문 아님) */
export function channelFor(db: Db, actor: Actor, channelId: number, opts: { adminMeta?: boolean } = {}): ChannelAccess {
  const c = db.get<ChannelRow & { m_user: string | null }>(
    `select c.*, m.user_id as m_user from channels c
     left join channel_members m on m.channel_id = c.id and m.user_id = ?
     where c.id = ? and (c.kind = 'public' or m.user_id is not null ${opts.adminMeta && actor.role === 'admin' && !actor.isAi ? "or c.kind = 'private'" : ''})`,
    actor.id, channelId,
  );
  if (!c) throw E.notFound('채널을 찾을 수 없습니다.');
  const { m_user, ...channel } = c;
  const member = m_user ? db.get<MemberRow>('select * from channel_members where channel_id = ? and user_id = ?', channelId, actor.id)! : null;
  return { channel, member };
}

/** 메시지를 읽을 수 있는 채널(구성원)만. 아니면 404 */
export function readableChannelFor(db: Db, actor: Actor, channelId: number): ChannelAccess {
  const a = channelFor(db, actor, channelId);
  if (!a.member) requireMember(a);
  return a;
}

/** 메시지와 그 채널. 내가 구성원인 채널의 메시지만 */
export function messageFor(db: Db, actor: Actor, messageId: number): ChannelAccess & { message: MessageRow } {
  const m = db.get<MessageRow>(
    `select msg.* from messages msg join channel_members cm on cm.channel_id = msg.channel_id and cm.user_id = ?
     where msg.id = ?`,
    actor.id, messageId,
  );
  if (!m) throw E.notFound('메시지를 찾을 수 없습니다.');
  const a = channelFor(db, actor, m.channel_id);
  return { ...a, message: m };
}

/** 파일: 붙기 전에는 올린 사람만, 붙은 뒤에는 그 메시지 채널의 구성원만 */
export function fileFor(db: Db, actor: Actor, fileId: string): FileRow {
  const f = db.get<FileRow>(
    `select f.* from files f
     left join messages msg on msg.id = f.message_id and msg.deleted_at is null
     left join channel_members cm on cm.channel_id = msg.channel_id and cm.user_id = ?
     where f.id = ? and ((f.message_id is null and f.uploaded_by = ?) or cm.user_id is not null)`,
    actor.id, fileId, actor.id,
  );
  if (!f) throw E.notFound('파일을 찾을 수 없습니다.');
  return f;
}

/** 내가 구성원인 채널 ID(검색·inbox·unread가 조인한다) */
export const MY_CHANNELS_SQL = 'select channel_id from channel_members where user_id = ?';
