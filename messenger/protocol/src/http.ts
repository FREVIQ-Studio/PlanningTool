// HTTP API (설계 7.1, 7.6, 7.7, 6.3, 6.4, 6.5, 10.2, 12.7)
//
// 모든 경로는 하나의 표(ROUTES)에 있다. 서버는 이 표로 경로를 등록하고(정책 선언이 없으면 시작하지 않는다, 설계 11.2),
// pt와 앱의 Rust 전송 계층은 같은 경로·형식을 쓴다.
//
// 공통 규칙
// - 인증: Authorization: Bearer fm_sess_… (auth: 'none'인 경로 제외). 쿠키 없음.
// - Origin 헤더가 있는 요청은 PT403 origin_forbidden (설계 7.2).
// - 쓰기(write: true): x-pt-request-id(UUID)와 x-pt-input-hash가 필요하다(설계 7.6).
//   같은 요청 ID가 다시 오면: 같은 연산·해시·완료 → 200과 duplicate: true / 진행 중 → PT409 in_progress / 다름 → PT409 request_id_reused.
// - 오류 본문은 errors.ts ErrorBody.
// - 응답은 필드를 더할 수 있다. 클라이언트 스키마는 모르는 필드를 버린다(z.object 기본 동작).
import { z } from 'zod';
import { SignedBlob } from './auth';
import {
  ChannelId, Epoch, EventId, FileId, MessageId, PageCursor, Seq, SessionId, Timestamp, UserId,
} from './ids';
import {
  CallInfo, ChannelKind, ChannelMember, ChannelMode, ChannelName, ChannelView, ClientKind, Emoji, FileMeta, LIMITS,
  Message, MyMembership, NotificationItem, NotificationPrefs, NotifyLevel, SessionInfo, User, PresenceStatus, PresenceMode,
} from './models';

// ── 공통 조각 ───────────────────────────────────
const Empty = z.object({});
const Ok = z.object({ ok: z.literal(true) });
/** 쓰기 응답에 붙는 중복 표시(설계 7.6). 처음 실행이면 false */
const Dup = { duplicate: z.boolean() };
const Limit = z.coerce.number().int().min(1).max(LIMITS.pageLimitMax).default(LIMITS.pageLimitDefault);
const QBool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
const QInt = (s: z.ZodNumber) => z.coerce.number().pipe(s);

/** 포스트형 채널 글 제목: 앞뒤 공백 없이 1~100자, 제어 문자 없음 */
const PostTitle = z
  .string()
  .trim()
  .min(1)
  .max(LIMITS.postTitleMax)
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), { message: '제어 문자는 쓸 수 없습니다.' });

export const ChannelParams = z.object({ channel_id: QInt(ChannelId) });
export const MessageParams = z.object({ message_id: QInt(MessageId) });
export const FileParams = z.object({ file_id: FileId });

// ── 메타·상태 ──────────────────────────────────
export const HealthResponse = z.object({ ok: z.literal(true), version: z.string() });

export const MetaResponse = z.object({
  server_version: z.string(),
  protocol_version: z.number().int(),
  /** 이보다 낮은 앱·pt는 읽기만 한다(설계 7.9) */
  min_client_version: z.object({ app: z.string(), pt: z.string() }),
  epoch: Epoch,
  aud: z.string(),
  limits: z.object({
    message_body_max: z.number().int(),
    file_bytes_max: z.number().int(),
    image_side_max: z.number().int(),
  }),
  /** 서버가 지원하는 기능(SERVER_FEATURES 값). 옛 서버 응답에는 없다 */
  features: z.array(z.string()).default([]),
});

// ── 인증 (설계 5.3, 5.4) ──────────────────────────
export const ClientInfo = z.object({
  kind: ClientKind,
  version: z.string().max(32),
  /** CLI·MCP의 에이전트 이름(예: claude-code). 앱은 null */
  agent: z.string().max(64).nullable().default(null),
});
export type ClientInfo = z.infer<typeof ClientInfo>;

export const AuthTicketRequest = z.object({
  ticket: SignedBlob,
  directory: SignedBlob,
  client: ClientInfo,
});
export const AuthTicketResponse = z.object({
  /** fm_sess_… 이 응답에서만 한 번 나온다. 서버는 해시만 저장한다 */
  session_token: z.string(),
  session_id: SessionId,
  user: User,
  epoch: Epoch,
  /** 마지막 사용 뒤 7일 */
  expires_at: Timestamp,
  /** 이 시각 전에 reverify해야 한다(사람 2시간·AI 30분) */
  reverify_by: Timestamp,
  /** 관리 동작은 이 시각까지(재확인 뒤 30분). 사람 admin이 아니면 null */
  admin_until: Timestamp.nullable(),
});

export const AuthReverifyRequest = z.object({ ticket: SignedBlob, directory: SignedBlob });
export const AuthReverifyResponse = z.object({
  session_id: SessionId,
  user: User,
  reverified_at: Timestamp,
  reverify_by: Timestamp,
  admin_until: Timestamp.nullable(),
  /** 이번 명부를 실제로 적용했는가(더 새 명부가 이미 있으면 false) */
  directory_applied: z.boolean(),
});

export const SessionListResponse = z.object({ sessions: z.array(SessionInfo) });

// ── 동기화 (설계 7.5) ─────────────────────────────
export const SyncResponse = z.object({
  epoch: Epoch,
  /** 이 응답을 만든 읽기 트랜잭션 시점의 마지막 이벤트. 커서를 (epoch, sync_event_id)로 둔다 */
  sync_event_id: EventId,
  me: User,
  users: z.array(User),
  /** 내가 들어간 채널(me가 null이 아님). 들어가지 않은 공개 채널은 GET /v1/channels?scope=all */
  channels: z.array(ChannelView),
  prefs: NotificationPrefs,
  server_time: Timestamp,
  /** 지금 접속해 있는 사용자(presence 처음 값). 이후 바뀜은 presence.changed로 온다. 없으면 앱은 이벤트로만 채운다 */
  online_user_ids: z.array(UserId).optional(),
  /** 참여 전 초대된 공개 채널(me: null, invite 있음). 서버 0.3.0에 더함. 옛 앱이 channels만 보도록 따로 둔다 */
  invites: z.array(ChannelView).default([]),
  /** 내가 정한 채널·DM 목록 순서(채널 ID). 없는 채널은 끝에 기본 순서로 붙는다. 서버 0.3.0에 더함 */
  channel_order: z.array(ChannelId).default([]),
  /** 내 저장함에 든 메시지 ID(오름차순). 'saved' 기능이 있는 서버만 준다 */
  saved_message_ids: z.array(MessageId).optional(),
  /** 상태가 있는 사용자(자리 비움·방해 금지·한 줄 상태). 없으면 이 기능을 모르는 서버다 */
  user_statuses: z.array(PresenceStatus).optional(),
});

// ── 사용자 ─────────────────────────────────────
export const UserListResponse = z.object({ users: z.array(User) });

// ── 상태 ─────────────────────────────────────
/** 목록에 없는 사용자는 상태가 없다(auto, 빈 글, idle 아님) */
export const StatusListResponse = z.object({ statuses: z.array(PresenceStatus), online_user_ids: z.array(UserId) });
/** 내 상태를 통째로 바꾼다. {mode:'auto', text:''}이면 지운다 */
export const StatusSetRequest = z.object({
  mode: PresenceMode.default('auto'),
  text: z.string().trim().max(LIMITS.statusTextMax).default(''),
  /** 지금보다 뒤여야 한다 */
  expires_at: Timestamp.nullable().default(null),
});
export const StatusSetResponse = z.object({ status: PresenceStatus, ...Dup });

// ── 채널 ─────────────────────────────────────
export const ChannelListQuery = z.object({
  /** joined: 들어간 채널만(기본), all: 들어가지 않은 공개 채널 포함 */
  scope: z.enum(['joined', 'all']).default('joined'),
  include_dm: QBool.default(true),
  include_archived: QBool.default(false),
});
export const ChannelListResponse = z.object({ channels: z.array(ChannelView) });

export const ChannelCreateRequest = z.object({
  kind: z.enum(['public', 'private']),
  name: ChannelName,
  topic: z.string().max(LIMITS.channelTopicMax).default(''),
  /** 처음 함께 넣을 사람(비공개 채널 초대) */
  member_ids: z.array(UserId).max(100).default([]),
  /** 채널 종류. 만든 뒤 바꾸지 않는다 */
  mode: ChannelMode.default('chat'),
  /** 공개 채널의 초대 대상(서버 0.3.0). all(기본): 지금과 나중에 들어올 팀원 모두, selected: invite_ids만.
   *  초대받은 사람은 '참여'를 눌러야 구성원이 된다. 비공개 채널은 그대로 member_ids를 바로 넣는다 */
  invite: z.enum(['all', 'selected']).default('all'),
  invite_ids: z.array(UserId).max(100).default([]),
});
export const ChannelResponse = z.object({ channel: ChannelView, ...Dup });

/** DM·그룹 DM 열기(있으면 그대로 돌려준다). AI는 새로 열 수 없다(PT403 ai_cannot_open_dm) */
export const DmOpenRequest = z.object({
  /** 나를 뺀 상대. 1명이면 dm, 2명 이상이면 group_dm */
  user_ids: z.array(UserId).min(1).max(8),
});

export const ChannelUpdateRequest = z
  .object({ name: ChannelName.optional(), topic: z.string().max(LIMITS.channelTopicMax).optional() })
  .refine((v) => v.name !== undefined || v.topic !== undefined, { message: '바꿀 값이 없습니다.' });

export const ChannelMembersResponse = z.object({ members: z.array(ChannelMember) });
export const ChannelInviteRequest = z.object({ user_ids: z.array(UserId).min(1).max(100) });
export const ChannelInviteResponse = z.object({ added: z.array(UserId), ...Dup });
export const ChannelKickParams = ChannelParams.extend({ user_id: UserId });

/** 초대 거절(서버 0.3.0): 목록에서 숨긴다. 공개 채널은 '채널 찾아보기'에서 나중에 참여할 수 있다 */
export const ChannelDeclineResponse = z.object({ channel_id: ChannelId, ...Dup });

/** 내 채널·DM 목록 순서(서버 0.3.0). 사용자마다 서버에 둔다. 통째로 바꾼다 */
export const ChannelOrderRequest = z.object({ channel_ids: z.array(ChannelId).max(LIMITS.channelOrderMax) });
export const ChannelOrderResponse = z.object({ channel_ids: z.array(ChannelId), ...Dup });

/** 내 채널 설정(알림 수준, 음소거, 즐겨찾기) */
export const MyChannelPrefsRequest = z
  .object({ notify_level: NotifyLevel.optional(), muted: z.boolean().optional(), starred: z.boolean().optional() });
export const MyChannelPrefsResponse = z.object({ me: MyMembership, ...Dup });

// ── 메시지 (설계 7.7) ────────────────────────────
/** before_seq·after_seq·around_seq 중 하나. 없으면 최신 것부터 */
export const MessageListQuery = z
  .object({
    before_seq: QInt(Seq).optional(),
    after_seq: QInt(Seq).optional(),
    around_seq: QInt(Seq).optional(),
    limit: Limit,
  })
  .refine((q) => [q.before_seq, q.after_seq, q.around_seq].filter((v) => v !== undefined).length <= 1, {
    message: 'before_seq, after_seq, around_seq 중 하나만 줄 수 있습니다.',
  });
/** messages는 seq 오름차순. has_more_before/after로 더 읽을지 정한다 */
export const MessageListResponse = z.object({
  messages: z.array(Message),
  has_more_before: z.boolean(),
  has_more_after: z.boolean(),
});

export const MessageSendRequest = z.object({
  body: z.string().max(LIMITS.messageBodyMax),
  /** 답글이면 뿌리 메시지 ID(같은 채널, 답글이 아님, 삭제되지 않음) */
  thread_root_id: MessageId.nullable().default(null),
  /** 올린 사람이 본인이고 아직 붙지 않은 ready 파일만 */
  file_ids: z.array(FileId).max(LIMITS.filesPerMessageMax).default([]),
  /** 포스트형 채널의 새 글에만(필수). 그 밖에는 null */
  title: PostTitle.nullable().default(null),
}).refine((v) => v.body.trim().length > 0 || v.file_ids.length > 0, { message: '본문이나 파일이 있어야 합니다.' });
/** client_msg_id = x-pt-request-id. 따로 보내지 않는다 */
export const MessageResponse = z.object({ message: Message, ...Dup });

export const MessageGetResponse = z.object({ message: Message });

/** 음성 채널 입장(0.7.0): LiveKit 입장 토큰. 앱은 로컬 중계의 /rtc로 붙는다 */
export const VoiceJoinResponse = z.object({
  token: z.string().min(1).max(8192),
  /** LiveKit 방 이름(ch-<채널 ID>) */
  room: z.string().min(1).max(64),
  /** 토큰 만료(입장에만 쓴다) */
  expires_at: Timestamp,
});
export const MessageEditRequest = z.object({
  body: z.string().min(1).max(LIMITS.messageBodyMax),
  /** 포스트형 채널 글의 제목을 함께 바꿀 때만 */
  title: PostTitle.optional(),
});
export const MessageDeleteResponse = z.object({
  id: MessageId,
  channel_id: ChannelId,
  seq: Seq.nullable(),
  thread_root_id: MessageId.nullable(),
  deleted_at: Timestamp,
  ...Dup,
});

export const RepliesQuery = z.object({ after_id: QInt(MessageId).optional(), limit: Limit });
/** 뿌리 메시지와 답글(id 오름차순) */
export const RepliesResponse = z.object({ root: Message, replies: z.array(Message), has_more: z.boolean() });

export const ReactionRequest = z.object({ emoji: Emoji });
export const ReactionParams = MessageParams.extend({ emoji: Emoji });
export const ReactionResponse = z.object({ message_id: MessageId, emoji: Emoji, ...Dup });

// ── 고정·저장함 (설계 6.7) ──────────────────────────
export const PinItem = z.object({ message: Message, pinned_by: UserId, pinned_at: Timestamp });
/** 최근에 고정한 것부터. 한 채널 max개까지라 나눠 읽지 않는다 */
export const PinListResponse = z.object({ pins: z.array(PinItem), max: z.number().int().positive() });
/** 이미 고정했거나 풀려 있으면 그대로 성공한다 */
export const PinResponse = z.object({
  message_id: MessageId,
  channel_id: ChannelId,
  pinned: z.boolean(),
  pinned_at: Timestamp.nullable(),
  pin_count: z.number().int().nonnegative(),
  ...Dup,
});
export const SavedListQuery = z.object({ cursor: PageCursor.optional(), limit: Limit, include_dm: QBool.default(true) });
export const SavedItem = z.object({ message: Message, channel_name: z.string().nullable(), channel_kind: ChannelKind, saved_at: Timestamp });
/** 최근에 저장한 것부터. 본인 것만. 지금 구성원인 채널의 글만 나온다 */
export const SavedListResponse = z.object({ items: z.array(SavedItem), next_cursor: PageCursor.nullable() });
export const SavedResponse = z.object({ message_id: MessageId, saved: z.boolean(), saved_at: Timestamp.nullable(), ...Dup });

// ── 읽음·안 읽은 수 (설계 6.3) ─────────────────────
export const MarkReadRequest = z.object({
  /** 없으면 지금 채널의 last_seq까지. 내려가지 않는다 */
  upto_seq: Seq.optional(),
});
export const MarkReadResponse = z.object({
  channel_id: ChannelId,
  last_read_seq: Seq,
  unread_count: z.number().int().nonnegative(),
  mention_count: z.number().int().nonnegative(),
  ...Dup,
});

export const UnreadQuery = z.object({
  /** 쉼표로 나눈 채널 ID. 없으면 내 모든 채널 */
  channel_ids: z
    .string()
    .regex(/^\d+(,\d+)*$/)
    .transform((s) => s.split(',').map(Number))
    .optional(),
  include_dm: QBool.default(true),
});
export const UnreadItem = z.object({
  channel_id: ChannelId,
  last_seq: Seq,
  last_read_seq: Seq,
  unread_count: z.number().int().nonnegative(),
  mention_count: z.number().int().nonnegative(),
});
export const UnreadResponse = z.object({ channels: z.array(UnreadItem) });

// ── inbox·스레드 (설계 10.2, 6.2 thread_subs) ─────────
export const InboxQuery = z.object({
  cursor: PageCursor.optional(),
  limit: Limit,
  include_dm: QBool.default(false),
  /** AI가 쓴 글도 넣는다(기본 뺀다, 설계 10.4) */
  include_ai: QBool.default(false),
});
/** 최신순. next_cursor가 null이면 끝 */
export const InboxResponse = z.object({ items: z.array(NotificationItem), next_cursor: PageCursor.nullable() });

export const ThreadSummary = z.object({
  root: Message,
  last_read_reply_id: MessageId.nullable(),
  unread_reply_count: z.number().int().nonnegative(),
});
export const ThreadListQuery = z.object({ cursor: PageCursor.optional(), limit: Limit });
export const ThreadListResponse = z.object({ threads: z.array(ThreadSummary), next_cursor: PageCursor.nullable() });
export const ThreadReadRequest = z.object({ last_read_reply_id: MessageId });
export const ThreadReadResponse = z.object({ root_id: MessageId, last_read_reply_id: MessageId, ...Dup });
export const ThreadSubscriptionResponse = z.object({ root_id: MessageId, subscribed: z.boolean(), ...Dup });

// ── 검색 (설계 6.4) ─────────────────────────────
export const SearchQuery = z.object({
  q: z.string().trim().min(1).max(LIMITS.searchQueryMax),
  channel_id: QInt(ChannelId).optional(),
  include_dm: QBool.default(false),
  cursor: PageCursor.optional(),
  limit: Limit,
});
export const SearchHit = z.object({ message: Message, channel_name: z.string().nullable(), channel_kind: ChannelKind });
export const SearchResponse = z.object({ hits: z.array(SearchHit), next_cursor: PageCursor.nullable() });

// ── 언급된 대화: 공유 코드를 인용한 메시지 (메시지별 참조 refs 표) ──
export const RefKind = z.enum(['doc', 'item', 'issue', 'build']);
export type RefKind = z.infer<typeof RefKind>;
/** kind별 대상: doc·item·issue는 번호, build는 이름(0.0.3). 대소문자를 가리지 않는다 */
export const RefMessagesQuery = z.object({
  kind: RefKind,
  target: z.string().regex(/^(?:[1-9]\d{0,17}|\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9]{1,20})?)$/),
  /** 이 버전을 인용한 것만(DOC-12@v3). 없으면 버전과 상관없이 모두 */
  version: QInt(z.number().int().min(1).max(999_999_999)).optional(),
  include_dm: QBool.default(false),
  cursor: PageCursor.optional(),
  limit: Limit,
});
/** versions: 그 메시지가 인용한 버전들(버전 없이 인용했으면 빈 배열) */
export const RefHit = SearchHit.extend({ versions: z.array(z.number().int().positive()) });
/** 요청한 사람이 구성원인 채널만. 최신순. total은 같은 조건의 전체 수 */
export const RefMessagesResponse = z.object({ hits: z.array(RefHit), total: z.number().int().nonnegative(), next_cursor: PageCursor.nullable() });

// ── 파일 (설계 6.5, 11.4) ───────────────────────
// POST /v1/files: 본문은 파일 바이트 그대로. 헤더 content-type, content-length,
// x-pt-file-name(encodeURIComponent), x-pt-file-sha256. 파일 ID는 요청 ID에서 만든다(fileIdFromRequestId).
/** DM 통화(0.7.1). 끝났거나 없으면 call: null */
export const CallStartRequest = z.object({
  /** 받을 사람이 방해 금지 중이어도 건다(벨은 울리지 않고 부재중 기록이 남는다) */
  force: z.boolean().default(false),
});
export const CallResponse = z.object({ call: CallInfo.nullable() });
// GET /v1/files/{id}: 바이트. Content-Disposition: attachment, X-Content-Type-Options: nosniff.
export const FileUploadHeaders = z.object({
  name: z.string().min(1).max(LIMITS.fileNameMax),
  content_type: z.string().min(1).max(128),
  size: z.number().int().positive().max(LIMITS.fileBytesMax),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export const FileResponse = z.object({ file: FileMeta, ...Dup });
export const FileMetaResponse = z.object({ file: FileMeta });

// ── 알림 설정 (설계 8.1) ────────────────────────
export const PrefsResponse = z.object({ prefs: NotificationPrefs });
export const PrefsUpdateRequest = NotificationPrefs.partial();
export const PrefsUpdateResponse = z.object({ prefs: NotificationPrefs, ...Dup });

// ── 운영 상태 (설계 12.7). 사람 admin, 재확인 30분 안 ──
export const UsageLevel = z.enum(['ok', 'caution', 'limit', 'critical']);
export const AdminStatsResponse = z.object({
  server_version: z.string(),
  uptime_s: z.number().int().nonnegative(),
  connections: z.object({ authed: z.number().int(), unauthed: z.number().int() }),
  db_bytes: z.number().int().nonnegative(),
  files_bytes: z.number().int().nonnegative(),
  files_limit_bytes: z.number().int().nonnegative(),
  files_usage_level: UsageLevel,
  disk_free_bytes: z.number().int().nonnegative(),
  last_backup_at: Timestamp.nullable(),
  cert_expires_at: Timestamp.nullable(),
  recent_error_count: z.number().int().nonnegative(),
});

// ── 경로 표 ─────────────────────────────────────
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
/**
 * none: 인증 없음(인증 전 경로). session: 세션. admin: 사람 admin + 재확인 30분 안(설계 5.4).
 * 판정 자체(구성원, 작성자, AI 능력)는 서버 권한 모듈이 한다. 이 값은 경로의 최소 조건이다.
 */
export type RouteAuth = 'none' | 'session' | 'admin';
/** 요청·응답 본문이 JSON이 아님(파일 바이트) */
export type BodyKind = 'json' | 'binary' | 'none';

export interface RouteDef {
  /** 멱등 키·입력 해시의 op 값이기도 하다. 바꾸지 않는다 */
  op: string;
  method: HttpMethod;
  /** {name}은 params의 키 */
  path: string;
  auth: RouteAuth;
  /** true면 x-pt-request-id·x-pt-input-hash 필요 */
  write: boolean;
  /** AI 계정에 필요한 능력(설계 10.3). 안내용이 아니라 서버가 확인한다. 읽기는 null */
  aiCap: 'chat.write' | 'chat.manage' | 'chat.admin' | null;
  /** 1단계 MVP 범위인가(아니면 2단계). 서버는 1단계 경로를 모두 구현한다 */
  phase: 1 | 2;
  params: z.ZodType;
  query: z.ZodType;
  body: z.ZodType | 'binary';
  response: z.ZodType | 'binary';
}

const r = <T extends RouteDef>(d: T) => d;
// rest를 제네릭으로 받아 경로마다 스키마 타입을 잃지 않는다(RouteResponse 등이 unknown이 되지 않게)
const P = <const R extends Omit<RouteDef, 'op' | 'method' | 'path'>>(o: string, m: HttpMethod, p: string, rest: R) =>
  r({ op: o, method: m, path: p, ...rest });

const N = { params: Empty, query: Empty, body: Empty } as const;

export const ROUTES = {
  health: P('health', 'GET', '/healthz', { auth: 'none', write: false, aiCap: null, phase: 1, ...N, response: HealthResponse }),
  meta: P('meta', 'GET', '/v1/meta', { auth: 'none', write: false, aiCap: null, phase: 1, ...N, response: MetaResponse }),

  authTicket: P('auth.ticket', 'POST', '/v1/auth/ticket', { auth: 'none', write: false, aiCap: null, phase: 1, ...N, body: AuthTicketRequest, response: AuthTicketResponse }),
  authReverify: P('auth.reverify', 'POST', '/v1/auth/reverify', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, body: AuthReverifyRequest, response: AuthReverifyResponse }),
  authLogout: P('auth.logout', 'POST', '/v1/auth/logout', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, response: Ok }),
  sessionList: P('sessions.list', 'GET', '/v1/auth/sessions', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, response: SessionListResponse }),
  sessionRevoke: P('sessions.revoke', 'DELETE', '/v1/auth/sessions/{session_id}', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: z.object({ session_id: SessionId }), response: Ok }),

  sync: P('sync', 'GET', '/v1/sync', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, response: SyncResponse }),
  userList: P('users.list', 'GET', '/v1/users', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, response: UserListResponse }),

  channelList: P('channels.list', 'GET', '/v1/channels', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, query: ChannelListQuery, response: ChannelListResponse }),
  channelCreate: P('channels.create', 'POST', '/v1/channels', { auth: 'session', write: true, aiCap: 'chat.manage', phase: 1, ...N, body: ChannelCreateRequest, response: ChannelResponse }),
  dmOpen: P('dms.open', 'POST', '/v1/dms', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, body: DmOpenRequest, response: ChannelResponse }),
  channelGet: P('channels.get', 'GET', '/v1/channels/{channel_id}', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: ChannelParams, response: ChannelResponse }),
  channelUpdate: P('channels.update', 'PATCH', '/v1/channels/{channel_id}', { auth: 'session', write: true, aiCap: 'chat.manage', phase: 1, ...N, params: ChannelParams, body: ChannelUpdateRequest, response: ChannelResponse }),
  channelArchive: P('channels.archive', 'POST', '/v1/channels/{channel_id}/archive', { auth: 'session', write: true, aiCap: 'chat.manage', phase: 1, ...N, params: ChannelParams, response: ChannelResponse }),
  channelJoin: P('channels.join', 'POST', '/v1/channels/{channel_id}/join', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: ChannelParams, response: ChannelResponse }),
  channelLeave: P('channels.leave', 'POST', '/v1/channels/{channel_id}/leave', { auth: 'session', write: true, aiCap: 'chat.manage', phase: 1, ...N, params: ChannelParams, response: z.object({ channel_id: ChannelId, ...Dup }) }),
  channelMembers: P('channels.members', 'GET', '/v1/channels/{channel_id}/members', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: ChannelParams, response: ChannelMembersResponse }),
  channelInvite: P('channels.invite', 'POST', '/v1/channels/{channel_id}/members', { auth: 'session', write: true, aiCap: 'chat.manage', phase: 1, ...N, params: ChannelParams, body: ChannelInviteRequest, response: ChannelInviteResponse }),
  channelKick: P('channels.kick', 'DELETE', '/v1/channels/{channel_id}/members/{user_id}', { auth: 'session', write: true, aiCap: 'chat.manage', phase: 2, ...N, params: ChannelKickParams, response: z.object({ channel_id: ChannelId, user_id: UserId, ...Dup }) }),
  channelMyPrefs: P('channels.my_prefs', 'PATCH', '/v1/channels/{channel_id}/me', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: ChannelParams, body: MyChannelPrefsRequest, response: MyChannelPrefsResponse }),
  channelDecline: P('channels.decline_invite', 'POST', '/v1/channels/{channel_id}/invite/decline', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: ChannelParams, response: ChannelDeclineResponse }),
  channelOrder: P('channels.order', 'PUT', '/v1/me/channel-order', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, body: ChannelOrderRequest, response: ChannelOrderResponse }),
  voiceJoin: P('voice.join', 'POST', '/v1/channels/{channel_id}/voice/join', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, params: ChannelParams, response: VoiceJoinResponse }),
  callStart: P('calls.start', 'POST', '/v1/channels/{channel_id}/call', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, params: ChannelParams, body: CallStartRequest, response: CallResponse }),
  callAnswer: P('calls.answer', 'POST', '/v1/channels/{channel_id}/call/answer', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, params: ChannelParams, response: CallResponse }),
  callDecline: P('calls.decline', 'POST', '/v1/channels/{channel_id}/call/decline', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, params: ChannelParams, response: CallResponse }),
  callEnd: P('calls.end', 'POST', '/v1/channels/{channel_id}/call/end', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, params: ChannelParams, response: CallResponse }),
  markRead: P('channels.mark_read', 'POST', '/v1/channels/{channel_id}/read', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: ChannelParams, body: MarkReadRequest, response: MarkReadResponse }),

  messageList: P('messages.list', 'GET', '/v1/channels/{channel_id}/messages', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: ChannelParams, query: MessageListQuery, response: MessageListResponse }),
  messageSend: P('messages.send', 'POST', '/v1/channels/{channel_id}/messages', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: ChannelParams, body: MessageSendRequest, response: MessageResponse }),
  messageGet: P('messages.get', 'GET', '/v1/messages/{message_id}', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: MessageParams, response: MessageGetResponse }),
  messageEdit: P('messages.edit', 'PATCH', '/v1/messages/{message_id}', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: MessageParams, body: MessageEditRequest, response: MessageResponse }),
  messageDelete: P('messages.delete', 'DELETE', '/v1/messages/{message_id}', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: MessageParams, response: MessageDeleteResponse }),
  replies: P('messages.replies', 'GET', '/v1/messages/{message_id}/replies', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: MessageParams, query: RepliesQuery, response: RepliesResponse }),
  reactionAdd: P('reactions.add', 'POST', '/v1/messages/{message_id}/reactions', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: MessageParams, body: ReactionRequest, response: ReactionResponse }),
  reactionRemove: P('reactions.remove', 'DELETE', '/v1/messages/{message_id}/reactions/{emoji}', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: ReactionParams, response: ReactionResponse }),

  pinList: P('pins.list', 'GET', '/v1/channels/{channel_id}/pins', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, params: ChannelParams, response: PinListResponse }),
  pinAdd: P('pins.add', 'PUT', '/v1/messages/{message_id}/pin', { auth: 'session', write: true, aiCap: 'chat.write', phase: 2, ...N, params: MessageParams, response: PinResponse }),
  pinRemove: P('pins.remove', 'DELETE', '/v1/messages/{message_id}/pin', { auth: 'session', write: true, aiCap: 'chat.write', phase: 2, ...N, params: MessageParams, response: PinResponse }),
  savedList: P('saved.list', 'GET', '/v1/saved', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, query: SavedListQuery, response: SavedListResponse }),
  savedAdd: P('saved.add', 'PUT', '/v1/messages/{message_id}/saved', { auth: 'session', write: true, aiCap: 'chat.write', phase: 2, ...N, params: MessageParams, response: SavedResponse }),
  savedRemove: P('saved.remove', 'DELETE', '/v1/messages/{message_id}/saved', { auth: 'session', write: true, aiCap: 'chat.write', phase: 2, ...N, params: MessageParams, response: SavedResponse }),

  unread: P('unread', 'GET', '/v1/unread', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, query: UnreadQuery, response: UnreadResponse }),
  inbox: P('inbox', 'GET', '/v1/inbox', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, query: InboxQuery, response: InboxResponse }),
  threadList: P('threads.list', 'GET', '/v1/threads', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, query: ThreadListQuery, response: ThreadListResponse }),
  threadRead: P('threads.read', 'POST', '/v1/threads/{message_id}/read', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: MessageParams, body: ThreadReadRequest, response: ThreadReadResponse }),
  threadSubscribe: P('threads.subscribe', 'PUT', '/v1/threads/{message_id}/subscription', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: MessageParams, response: ThreadSubscriptionResponse }),
  threadUnsubscribe: P('threads.unsubscribe', 'DELETE', '/v1/threads/{message_id}/subscription', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, params: MessageParams, response: ThreadSubscriptionResponse }),

  search: P('search', 'GET', '/v1/search', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, query: SearchQuery, response: SearchResponse }),
  refMessages: P('refs.messages', 'GET', '/v1/refs', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, query: RefMessagesQuery, response: RefMessagesResponse }),

  fileUpload: P('files.upload', 'POST', '/v1/files', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, body: 'binary', response: FileResponse }),
  fileMeta: P('files.meta', 'GET', '/v1/files/{file_id}/meta', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: FileParams, response: FileMetaResponse }),
  fileGet: P('files.get', 'GET', '/v1/files/{file_id}', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, params: FileParams, response: 'binary' }),

  prefsGet: P('prefs.get', 'GET', '/v1/prefs', { auth: 'session', write: false, aiCap: null, phase: 1, ...N, response: PrefsResponse }),
  prefsUpdate: P('prefs.update', 'PATCH', '/v1/prefs', { auth: 'session', write: true, aiCap: 'chat.write', phase: 1, ...N, body: PrefsUpdateRequest, response: PrefsUpdateResponse }),

  statusList: P('status.list', 'GET', '/v1/statuses', { auth: 'session', write: false, aiCap: null, phase: 2, ...N, response: StatusListResponse }),
  statusSet: P('status.set', 'PUT', '/v1/me/status', { auth: 'session', write: true, aiCap: 'chat.write', phase: 2, ...N, body: StatusSetRequest, response: StatusSetResponse }),

  adminStats: P('admin.stats', 'GET', '/v1/admin/stats', { auth: 'admin', write: false, aiCap: 'chat.admin', phase: 1, ...N, response: AdminStatsResponse }),
} as const satisfies Record<string, RouteDef>;

export type RouteName = keyof typeof ROUTES;
type Out<S> = S extends z.ZodType ? z.output<S> : never;
type In<S> = S extends z.ZodType ? z.input<S> : never;
export type RouteResponse<K extends RouteName> = Out<(typeof ROUTES)[K]['response']>;
export type RouteBody<K extends RouteName> = In<(typeof ROUTES)[K]['body']>;
export type RouteQuery<K extends RouteName> = In<(typeof ROUTES)[K]['query']>;
export type RouteParams<K extends RouteName> = In<(typeof ROUTES)[K]['params']>;

/** '/v1/channels/{channel_id}/messages' + { channel_id: 12 } → '/v1/channels/12/messages' */
export function buildPath(path: string, params: Record<string, string | number> = {}): string {
  return path.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = params[k];
    if (v === undefined) throw new Error(`경로 인자 ${k}가 없습니다.`);
    return encodeURIComponent(String(v));
  });
}

