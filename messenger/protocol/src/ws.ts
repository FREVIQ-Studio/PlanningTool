// WebSocket /v1/ws (설계 7.2, 7.3, 7.5, 7.8)
//
// 흐름
//   C → S  hello {v, token, resume?, client}            (3초 안에. 토큰은 주소에 넣지 않는다)
//   S → C  ready {v, epoch, heartbeat_ms, resumed, resync_reason}
//     resumed: true  → 이어서 id > last_event_id 인 이벤트가 순서대로 온다(재전송 → 실시간, 번호가 뒤집히지 않는다)
//     resumed: false → 서버는 이벤트를 보내지 않는다. 클라이언트는 GET /v1/sync 로 상태를 바꾸고
//                      커서 (epoch, sync_event_id)로 같은 연결에 hello를 다시 보낸다(다시 연결해도 된다)
//   S → C  ping (25초마다)   C → S  pong.  두 번 연속 pong이 없으면 서버가 닫는다.
//   클라이언트는 60초 동안 아무 프레임이 없으면 끊고 다시 붙는다.
//
// 커서: 실제로 적용을 끝낸 이벤트의 id로만 올린다. 커서 이하 번호는 무시한다(설계 7.4).
// 닫기 코드: errors.ts WS_CLOSE.
import { z } from 'zod';
import { ChannelId, Epoch, EventId, MessageId, ResumeCursor, Seq, Timestamp, UserId } from './ids';
import { CallEndReason, CallInfo, Channel, ChannelView, ClientKind, Emoji, Message, NotificationItem, PresenceStatus } from './models';
import { PROTOCOL_VERSION } from './version';

// ── 클라이언트 → 서버 ────────────────────────────
export const HelloFrame = z.object({
  t: z.literal('hello'),
  v: z.number().int(),
  token: z.string().min(1).max(256),
  resume: ResumeCursor.nullable().optional(),
  client: z.object({ kind: ClientKind, version: z.string().max(32), agent: z.string().max(64).nullable().optional(),
    /** 앱이 아는 기능(CLIENT_FEATURES 값). 없으면 옛 앱 */
    features: z.array(z.string().max(64)).max(32).optional(),
  }),
});
export const PongFrame = z.object({ t: z.literal('pong') });
/** 입력 중 신호(2단계 화면). 서버는 채널 구성원에게 typing으로 전한다 */
export const TypingFrame = z.object({ t: z.literal('typing'), channel_id: ChannelId, thread_root_id: MessageId.nullable().optional() });
/**
 * 활동 신호(자동 자리 비움). 앱 연결만. 붙은 직후와 30초마다 보낸다. 한 번도 보내지 않는 연결(옛 앱)은 늘 활동 중으로 본다.
 * idle_ms: 이 PC의 마지막 입력 뒤 지난 시간. 없으면 지금 입력이 있다는 뜻이다
 */
export const ActivityFrame = z.object({ t: z.literal('activity'), idle_ms: z.number().int().nonnegative().optional() });
/** 지금 보고 있는 채널(서버 쪽 알림 판단에 쓸 수 있다. 없어도 된다) */
export const FocusFrame = z.object({ t: z.literal('focus'), channel_id: ChannelId.nullable() });

export const ClientFrame = z.discriminatedUnion('t', [HelloFrame, PongFrame, TypingFrame, ActivityFrame, FocusFrame]);
export type ClientFrame = z.infer<typeof ClientFrame>;
export type HelloFrame = z.infer<typeof HelloFrame>;

// ── 서버 → 클라이언트: 제어 ─────────────────────────
export const ResyncReason = z.enum([
  'no_resume', // 처음 붙는 클라이언트
  'epoch_mismatch', // 서버가 백업에서 복구됐다
  'cursor_ahead', // last_event_id가 서버 최대 번호보다 크다
  'too_old', // 보관 범위(30일) 밖
  'too_many', // 밀린 이벤트가 2,000건 초과
]);
export type ResyncReason = z.infer<typeof ResyncReason>;

export const ReadyFrame = z.object({
  t: z.literal('ready'),
  v: z.number().int(),
  epoch: Epoch,
  heartbeat_ms: z.number().int().positive(),
  resumed: z.boolean(),
  resync_reason: ResyncReason.nullable(),
});
export const PingFrame = z.object({ t: z.literal('ping') });

// ── 서버 → 클라이언트: 번호 있는 이벤트 (events 표, 재전송 대상) ──
// 모양: { id, t, ch, ts, d }. ch는 관련 채널(없으면 null).
const ev = <T extends string, D extends z.ZodType>(t: T, d: D) =>
  z.object({ id: EventId.refine((n) => n > 0), t: z.literal(t), ch: ChannelId.nullable(), ts: Timestamp, d });

// 채널 이벤트: 보내는 시점의 채널 구성원에게
export const MessageCreatedEvent = ev('message.created', z.object({ message: Message }));
export const MessageUpdatedEvent = ev('message.updated', z.object({ message: Message }));
export const MessageDeletedEvent = ev(
  'message.deleted',
  z.object({ id: MessageId, channel_id: ChannelId, seq: Seq.nullable(), author_id: UserId.nullable(), thread_root_id: MessageId.nullable() }),
);
const ReactionData = z.object({
  message_id: MessageId,
  channel_id: ChannelId,
  thread_root_id: MessageId.nullable(),
  user_id: UserId,
  emoji: Emoji,
});
export const ReactionAddedEvent = ev('reaction.added', ReactionData);
export const ReactionRemovedEvent = ev('reaction.removed', ReactionData);
const PinData = z.object({
  message_id: MessageId,
  channel_id: ChannelId,
  thread_root_id: MessageId.nullable(),
  /** 고정하거나 푼 사람 */
  user_id: UserId,
  pin_count: z.number().int().nonnegative(),
});
export const PinAddedEvent = ev('pin.added', PinData.extend({ pinned_at: Timestamp }));
/** 고정한 메시지를 지워도 온다(message.deleted보다 먼저) */
export const PinRemovedEvent = ev('pin.removed', PinData);
export const ChannelUpdatedEvent = ev('channel.updated', z.object({ channel: Channel }));
export const ChannelArchivedEvent = ev('channel.archived', z.object({ channel_id: ChannelId, archived_at: Timestamp }));
export const MemberJoinedEvent = ev('member.joined', z.object({ channel_id: ChannelId, user_id: UserId, member_count: z.number().int().nonnegative() }));
export const ThreadUpdatedEvent = ev(
  'thread.updated',
  z.object({
    root_id: MessageId,
    channel_id: ChannelId,
    reply_count: z.number().int().nonnegative(),
    last_reply_at: Timestamp.nullable(),
    last_reply_id: MessageId.nullable(),
  }),
);

// 사용자 이벤트: target_user_id 한 사람에게만
/** 나가거나 내보내진 본인에게. 앱은 그 채널을 목록에서 지운다. 그 뒤 채널 이벤트는 오지 않는다 */
export const MemberLeftEvent = ev('member.left', z.object({ channel_id: ChannelId, user_id: UserId, reason: z.enum(['left', 'kicked']) }));
/** 내 다른 기기에서 읽음 처리 */
export const ReadUpdatedEvent = ev(
  'read.updated',
  z.object({ channel_id: ChannelId, last_read_seq: Seq, unread_count: z.number().int().nonnegative(), mention_count: z.number().int().nonnegative() }),
);
/** 서버가 정한 알림(멘션, DM, 구독 스레드, all 수준 채널). 앱의 Rust가 토스트를 띄운다 */
export const NotificationEvent = ev('notification', z.object({ item: NotificationItem }));
/** 초대된 사람에게(새 비공개 채널·DM 포함) */
export const ChannelCreatedEvent = ev('channel.created', z.object({ channel: ChannelView }));
/** 참여 전 초대(서버 0.3.0). channel.me는 null, channel.invite가 있다. 알림·소리 없이 목록에만 흐리게 보인다 */
export const ChannelInvitedEvent = ev('channel.invited', z.object({ channel: ChannelView }));
/** 초대가 없어짐(서버 0.3.0): 내 다른 기기에서 거절했다. 참여하면 channel.created 대신 join 응답·member.joined로 안다 */
export const ChannelUninvitedEvent = ev('channel.uninvited', z.object({ channel_id: ChannelId }));
/** 내 채널 순서가 바뀜(서버 0.3.0): 내 다른 기기에서 옮겼다 */
export const ChannelOrderUpdatedEvent = ev('channel_order.updated', z.object({ channel_ids: z.array(ChannelId) }));
/** 내 저장함이 바뀜(본인에게만) */
export const SavedAddedEvent = ev('saved.added', z.object({ message_id: MessageId, saved_at: Timestamp }));
export const SavedRemovedEvent = ev('saved.removed', z.object({ message_id: MessageId }));

export const ServerEvent = z.discriminatedUnion('t', [
  MessageCreatedEvent,
  MessageUpdatedEvent,
  MessageDeletedEvent,
  ReactionAddedEvent,
  ReactionRemovedEvent,
  ChannelUpdatedEvent,
  ChannelArchivedEvent,
  MemberJoinedEvent,
  ThreadUpdatedEvent,
  MemberLeftEvent,
  ReadUpdatedEvent,
  NotificationEvent,
  ChannelCreatedEvent,
  ChannelInvitedEvent,
  ChannelUninvitedEvent,
  ChannelOrderUpdatedEvent,
  PinAddedEvent,
  PinRemovedEvent,
  SavedAddedEvent,
  SavedRemovedEvent,
]);
export type ServerEvent = z.infer<typeof ServerEvent>;
export type ServerEventType = ServerEvent['t'];
export const CHANNEL_EVENT_TYPES = [
  'message.created', 'message.updated', 'message.deleted', 'reaction.added', 'reaction.removed',
  'channel.updated', 'channel.archived', 'member.joined', 'thread.updated', 'pin.added', 'pin.removed',
] as const satisfies readonly ServerEventType[];
export const USER_EVENT_TYPES = ['member.left', 'read.updated', 'notification', 'channel.created', 'channel.invited', 'channel.uninvited', 'channel_order.updated', 'saved.added', 'saved.removed'] as const satisfies readonly ServerEventType[];

// ── 서버 → 클라이언트: 일시 (번호 없음. 놓치면 버린다) ──
export const TypingEvent = z.object({
  t: z.literal('typing'),
  ch: ChannelId,
  d: z.object({ user_id: UserId, thread_root_id: MessageId.nullable() }),
});
export const PresenceChangedEvent = z.object({
  t: z.literal('presence.changed'),
  d: z.object({ user_id: UserId, status: z.enum(['online', 'offline']) }),
});
/** 음성 채널 참여자 바뀜(0.7.0). 채널을 볼 수 있는 사람에게. 처음 값은 접속 직후와 sync의 voice_user_ids */
export const VoiceStateEvent = z.object({
  t: z.literal('voice.state'),
  ch: ChannelId,
  d: z.object({ channel_id: ChannelId, user_ids: z.array(UserId) }),
});
/**
 * DM 통화 상태(0.7.1). 그 DM 구성원에게. call이 null이면 끝났다(reason에 까닭).
 * 접속 직후 진행 중인 통화를 한 번씩 다시 보낸다. 옛 앱은 번호 없는 모르는 프레임을 버린다.
 */
export const CallStateEvent = z.object({
  t: z.literal('call.state'),
  ch: ChannelId,
  d: z.object({ channel_id: ChannelId, call: CallInfo.nullable(), reason: CallEndReason.nullable() }),
});
/**
 * 상태(자리 비움·방해 금지·한 줄 상태) 바뀜. 접속 직후에는 full: true로 전체를 보낸다(목록에 없으면 상태 없음).
 * 옛 앱은 번호 없는 모르는 프레임을 버린다.
 */
export const PresenceStatusEvent = z.object({
  t: z.literal('user.status'),
  d: z.object({ full: z.boolean(), statuses: z.array(PresenceStatus) }),
});
export const ServerNoticeEvent = z.object({
  t: z.literal('server.notice'),
  d: z.object({ level: z.enum(['info', 'warn']), code: z.string().nullable(), text: z.string() }),
});

export const ServerFrame = z.union([
  z.discriminatedUnion('t', [ReadyFrame, PingFrame, TypingEvent, PresenceChangedEvent, ServerNoticeEvent, VoiceStateEvent, CallStateEvent, PresenceStatusEvent]),
  ServerEvent,
]);
export type ServerFrame = z.infer<typeof ServerFrame>;

/** 번호 있는 이벤트인가(커서를 올릴 대상) */
export function isSequencedEvent(f: ServerFrame): f is ServerEvent {
  return typeof (f as { id?: unknown }).id === 'number';
}

export function helloFrame(token: string, client: HelloFrame['client'], resume?: { epoch: string; last_event_id: number } | null): HelloFrame {
  return { t: 'hello', v: PROTOCOL_VERSION, token, resume: resume ?? null, client };
}
