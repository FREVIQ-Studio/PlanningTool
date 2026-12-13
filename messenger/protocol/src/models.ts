// 응답·이벤트에 공통으로 쓰는 자료 모양 (설계 6.2, 6.3, 5.6)
import { z } from 'zod';
import { ChannelId, FileId, MessageId, Seq, SessionId, Timestamp, UserId } from './ids';

// ── 한도 (설계 6.6, 11.3) ─────────────────────────────
export const LIMITS = {
  messageBodyMax: 8000,
  channelNameMax: 80,
  channelTopicMax: 250,
  /** 포스트형 채널 글 제목 */
  postTitleMax: 100,
  channelsMax: 500,
  /** 내 채널 순서에 둘 수 있는 채널 수(서버 0.3.0) */
  channelOrderMax: 2000,
  reactionsPerMessageMax: 50,
  /** 한 채널에 고정할 수 있는 메시지 */
  pinsPerChannelMax: 50,
  /** 한 사람의 저장함 */
  savedPerUserMax: 1000,
  emojiMax: 64,
  fileBytesMax: 25 * 1024 * 1024,
  fileNameMax: 255,
  imageSideMax: 16384,
  filesPerMessageMax: 10,
  pageLimitDefault: 50,
  pageLimitMax: 200,
  searchQueryMax: 200,
  /** 한 줄 상태 글자 수 */
  statusTextMax: 80,
  notificationPreviewMax: 200,
  unauthBodyBytesMax: 16 * 1024,
  wsFrameBytesMax: 64 * 1024,
  wsHelloTimeoutMs: 3000,
  heartbeatMs: 25000,
} as const;

// ── 사용자 ─────────────────────────────────────────
export const Role = z.enum(['admin', 'editor', 'viewer', 'ai_drafter']);
export type Role = z.infer<typeof Role>;
export const UserStatus = z.enum(['pending', 'active', 'disabled']);
export type UserStatus = z.infer<typeof UserStatus>;
/** AI 능력 가운데 메신저 것 (설계 10.3). 1단계는 chat.write 하나. */
export const ChatCapability = z.enum(['chat.write', 'chat.manage', 'chat.admin']);
export type ChatCapability = z.infer<typeof ChatCapability>;

/** 클라이언트에 보이는 사용자 (명부에서 온다). 삭제된 사용자는 deleted: true로 남는다. */
export const User = z.object({
  id: UserId,
  display_name: z.string(),
  role: Role,
  status: UserStatus,
  job: z.string().nullable(), // 직군
  is_ai: z.boolean(),
  delegate_id: UserId.nullable(), // AI의 위임자
  deleted: z.boolean(),
});
export type User = z.infer<typeof User>;

// ── 채널 ─────────────────────────────────────────
export const ChannelKind = z.enum(['public', 'private', 'dm', 'group_dm']);
export type ChannelKind = z.infer<typeof ChannelKind>;
/** 채널 종류: 일반 채팅형, 포스트형(포럼), 음성. kind(공개 범위)와 따로 간다. DM은 늘 chat */
export const ChannelMode = z.enum(['chat', 'forum', 'voice']);
export type ChannelMode = z.infer<typeof ChannelMode>;
export const NotifyLevel = z.enum(['all', 'mentions', 'none']);
export type NotifyLevel = z.infer<typeof NotifyLevel>;
export const MemberRole = z.enum(['owner', 'member']);
export type MemberRole = z.infer<typeof MemberRole>;

/** 채널 이름: NFC 정규화, 앞뒤 공백 없음, 1~80자, 한글 허용. 서버가 NFC로 다시 정규화한다. */
export const ChannelName = z
  .string()
  .trim()
  .min(1)
  .max(LIMITS.channelNameMax)
  .refine((s) => !/[\u0000-\u001f\u007f#@]/.test(s), { message: '제어 문자와 #, @는 쓸 수 없습니다.' });

export const Channel = z.object({
  id: ChannelId,
  kind: ChannelKind,
  /** dm·group_dm은 null. 화면은 구성원 이름으로 그린다 */
  name: z.string().nullable(),
  topic: z.string(),
  created_by: UserId.nullable(),
  created_at: Timestamp,
  archived_at: Timestamp.nullable(),
  is_default: z.boolean(), // #일반
  last_seq: Seq,
  member_count: z.number().int().nonnegative(),
  /** dm·group_dm의 구성원 ID(정렬). 그 밖에는 빈 배열 */
  dm_user_ids: z.array(UserId),
  /** 0.7.0에 더함. 옛 서버 응답에는 없으므로 기본값 chat */
  mode: ChannelMode.default('chat'),
  /** 음성 채널에 지금 들어와 있는 사람(정렬). 그 밖에는 빈 배열 */
  voice_user_ids: z.array(UserId).default([]),
  /** 고정한 메시지 수. 'pins' 기능이 있는 서버만 준다 */
  pin_count: z.number().int().nonnegative().optional(),
});
export type Channel = z.infer<typeof Channel>;

/** 내 구성원 상태와 서버가 센 안 읽은 수 (설계 6.3) */
export const MyMembership = z.object({
  role: MemberRole,
  joined_at: Timestamp,
  last_read_seq: Seq,
  notify_level: NotifyLevel,
  muted: z.boolean(),
  starred: z.boolean(),
  unread_count: z.number().int().nonnegative(),
  mention_count: z.number().int().nonnegative(),
});
export type MyMembership = z.infer<typeof MyMembership>;

/** 참여 전 초대(서버 0.3.0). 초대 알림(토스트·소리·안 읽은 수)은 없다. 참여(join)하면 구성원이 되고 초대는 사라진다 */
export const ChannelInvite = z.object({
  invited_by: UserId.nullable(),
  invited_at: Timestamp,
});
export type ChannelInvite = z.infer<typeof ChannelInvite>;

/** 채널 + 내 상태. 들어가지 않은 공개 채널이면 me: null.
 *  invite: 들어가지 않았고 나를 초대한 공개 채널이면 값이 있다(서버 0.3.0에 더함. 옛 서버 응답에는 없으므로 기본값 null) */
export const ChannelView = Channel.extend({ me: MyMembership.nullable(), invite: ChannelInvite.nullable().default(null) });
export type ChannelView = z.infer<typeof ChannelView>;

export const ChannelMember = z.object({
  user_id: UserId,
  role: MemberRole,
  joined_at: Timestamp,
});
export type ChannelMember = z.infer<typeof ChannelMember>;

// ── 상태: 자리 비움·방해 금지·한 줄 상태 ──────────────
// 접속 여부(presence.changed)와 따로 둔다. 옛 앱은 이것을 모르고 접속 여부만 본다.
/** auto: 접속 상태 그대로(입력이 없으면 idle), away: 자리 비움으로 고정, dnd: 방해 금지 */
export const PresenceMode = z.enum(['auto', 'away', 'dnd']);
export type PresenceMode = z.infer<typeof PresenceMode>;
export const PresenceStatus = z.object({
  user_id: UserId,
  mode: PresenceMode,
  /** 한 줄 상태. 없으면 빈 글 */
  text: z.string(),
  /** 이 시각에 mode와 text를 함께 지운다. null이면 지우지 않는다 */
  expires_at: Timestamp.nullable(),
  /** 접속해 있지만 PC 입력이 한동안 없다(자동 자리 비움) */
  idle: z.boolean(),
});
export type PresenceStatus = z.infer<typeof PresenceStatus>;

// ── DM 통화 (0.7.1) ─────────────────────────────────
// 1:1 DM과 그룹 DM에서 거는 음성 통화. 서버 메모리에만 있다(다시 뜨면 사라진다). 음성은 음성 채널과 같은 LiveKit 방(ch-<채널 ID>)을 쓴다.
export const CallPhase = z.enum(['ringing', 'active']);
export const CallInfo = z.object({
  id: z.string().min(1).max(64),
  channel_id: ChannelId,
  caller_id: UserId,
  /** ringing: 받기를 기다림. active: 누군가 받았다 */
  state: CallPhase,
  /** 벨이 울리는 사람(건 사람 뺀 구성원) */
  invited_ids: z.array(UserId),
  /** 거절한 사람 */
  declined_ids: z.array(UserId),
  started_at: Timestamp,
  answered_at: Timestamp.nullable(),
  /** 걸 때 방해 금지 중이던 사람. 그 사람의 앱은 벨을 울리지 않는다 */
  dnd_ids: z.array(UserId).optional(),
});
export type CallInfo = z.infer<typeof CallInfo>;
/** 통화가 끝난 까닭. ended: 통화한 뒤 끝남, declined: 거절, missed: 아무도 받지 않음(시간 초과), canceled: 건 사람이 받기 전에 끊음 */
export const CallEndReason = z.enum(['ended', 'declined', 'missed', 'canceled']);
export type CallEndReason = z.infer<typeof CallEndReason>;

// ── 메시지 ───────────────────────────────────────
export const MessageKind = z.enum(['user', 'system']);
export const ClientKind = z.enum(['app', 'cli', 'mcp']);
export type ClientKind = z.infer<typeof ClientKind>;

/** 쓴 경로 (기존 via 방식). AI 메시지에는 "CLI · claude-code"처럼 보인다 */
export const Via = z.object({
  route: ClientKind,
  agent: z.string().max(64).nullable(),
});
export type Via = z.infer<typeof Via>;

export const MentionKind = z.enum(['user', 'channel', 'here']);
/** 서버가 본문에서 뽑은 멘션. user면 target은 사용자 ID, channel·here면 null */
export const Mention = z.object({ kind: MentionKind, target: UserId.nullable() });
export type Mention = z.infer<typeof Mention>;

export const FileStatus = z.enum(['ready', 'blocked']);
export const FileMeta = z.object({
  id: FileId,
  name: z.string(),
  /** 서버가 판별한 MIME 형식 */
  content_type: z.string(),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** 이미지일 때 서버가 헤더에서 읽은 값. 아니면 null */
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  status: FileStatus,
  uploaded_by: UserId,
  message_id: MessageId.nullable(),
  created_at: Timestamp,
});
export type FileMeta = z.infer<typeof FileMeta>;

export const Emoji = z.string().min(1).max(LIMITS.emojiMax);
export const ReactionSummary = z.object({
  emoji: Emoji,
  count: z.number().int().positive(),
  user_ids: z.array(UserId),
});
export type ReactionSummary = z.infer<typeof ReactionSummary>;

export const Message = z.object({
  id: MessageId,
  channel_id: ChannelId,
  /** 최상위 메시지만 가진다. 답글은 null */
  seq: Seq.nullable(),
  thread_root_id: MessageId.nullable(),
  /** 시스템 메시지는 null */
  user_id: UserId.nullable(),
  kind: MessageKind,
  /** 삭제되면 빈 문자열. 저장 형식: @[이름](uuid), @[채널](channel), @[여기](here), #[이름](c:12) */
  body: z.string().max(LIMITS.messageBodyMax),
  /** 요청 ID와 같은 값(설계 7.6). 시스템 메시지는 null */
  client_msg_id: z.string().nullable(),
  via: Via.nullable(),
  is_ai: z.boolean(),
  created_at: Timestamp,
  edited_at: Timestamp.nullable(),
  deleted_at: Timestamp.nullable(),
  reply_count: z.number().int().nonnegative(),
  last_reply_at: Timestamp.nullable(),
  mentions: z.array(Mention),
  files: z.array(FileMeta),
  reactions: z.array(ReactionSummary),
  /** 포스트형 채널의 글(최상위 메시지) 제목. 그 밖에는 null. 0.7.0에 더함 */
  title: z.string().nullable().default(null),
  /** 채널에 고정한 시각(고정하지 않았으면 null). 'pins' 기능이 있는 서버만 준다 */
  pinned_at: Timestamp.nullable().optional(),
});
export type Message = z.infer<typeof Message>;

// ── 알림 (설계 7.3, 8.1, 10.2 inbox) ──────────────────
export const NotificationKind = z.enum(['mention', 'dm', 'thread_reply', 'channel_all']);
export type NotificationKind = z.infer<typeof NotificationKind>;

export const NotificationItem = z.object({
  kind: NotificationKind,
  channel_id: ChannelId,
  channel_kind: ChannelKind,
  channel_name: z.string().nullable(),
  message_id: MessageId,
  thread_root_id: MessageId.nullable(),
  author_id: UserId.nullable(),
  author_name: z.string(),
  author_is_ai: z.boolean(),
  /** 본문 앞 200자(멘션은 이름으로 바꾼 글) */
  preview: z.string().max(LIMITS.notificationPreviewMax),
  created_at: Timestamp,
});
export type NotificationItem = z.infer<typeof NotificationItem>;

/** 알림 설정 (설계 8.1, user_prefs) */
export const NotificationPrefs = z.object({
  enabled: z.boolean(),
  dm: z.boolean(),
  mention: z.boolean(),
  thread_reply: z.boolean(),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;

// ── 세션 (설계 5.4) ──────────────────────────────
export const SessionInfo = z.object({
  id: SessionId,
  kind: ClientKind,
  agent: z.string().nullable(),
  client_version: z.string().nullable(),
  created_at: Timestamp,
  last_used_at: Timestamp,
  reverified_at: Timestamp,
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;
