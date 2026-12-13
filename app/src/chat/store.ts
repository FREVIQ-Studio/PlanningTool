// 메신저 화면 상태와 그 바꾸기 (설계 6.3, 7.3~7.5).
// - 서버가 센 안 읽은 수가 기준이다. 새 메시지 이벤트에만 스스로 더하고, 동기화·읽음 응답·read.updated로 덮어쓴다.
// - 최상위 메시지는 seq 순서, 답글은 id 순서. 시계로 정렬하지 않는다.
// - 이벤트 적용은 순수 함수다(applySync, applyEvent, applyEphemeral). 커서·중복 번호는 Rust가 거른다.
import type { ChannelView, FileMeta, Message, NotificationItem, NotificationPrefs, ServerEvent, User } from './protocol';
import type { ConnStatus } from './transport';
import type { PresenceStatus } from './protocol';
import { mergeStatuses, type Statuses } from './presence';

export interface MsgList {
  /** 최상위 메시지, seq 오름차순 */
  items: Message[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}
export interface ThreadState { root: Message | null; replies: Message[]; hasMore: boolean }
/** 보내는 중·실패한 메시지(보낼 편지함). 응답이나 이벤트의 client_msg_id로 지운다 */
export interface Pending {
  requestId: string;
  channelId: number;
  threadRootId: number | null;
  body: string;
  files: FileMeta[];
  /** 포스트형 채널의 새 글 제목 */
  title?: string | null;
  createdAt: string;
  state: 'sending' | 'failed';
  error?: string;
}
export interface ChatData {
  status: ConnStatus;
  /** 한 번이라도 동기화를 받았는가 */
  synced: boolean;
  epoch: string | null;
  me: User | null;
  users: Record<string, User>;
  channels: Record<number, ChannelView>;
  messages: Record<number, MsgList>;
  threads: Record<number, ThreadState>;
  pending: Pending[];
  online: Record<string, true>;
  /** 자리 비움·방해 금지·한 줄 상태(있는 사람만). 없으면 이 기능을 모르는 서버다 */
  statuses?: Statuses;
  /** 채널 → 사용자 → 표시를 끝낼 시각(ms) */
  typing: Record<number, Record<string, number>>;
  prefs: NotificationPrefs | null;
  inbox: NotificationItem[];
  notices: { level: 'info' | 'warn'; text: string }[];
  /** 안 읽은 범위의 메시지가 삭제·수정돼 서버에 수를 다시 물을 채널 */
  staleUnread: number[];
  /** 내가 정한 채널·DM 목록 순서(0.7.1, 서버에 사용자마다 둔다). 없는 채널은 기본 순서로 뒤에 */
  channelOrder: number[];
  /** 서버가 /v1/meta로 알린 기능(SERVER_FEATURES). 옛 서버면 비어 있고, 아직 묻지 않았으면 null */
  features: string[] | null;
  /** 내 저장함에 든 메시지 */
  savedIds: Record<number, true>;
  /** 채널 → 고정 목록이 바뀔 때마다 달라지는 수. 열린 목록이 다시 읽는다 */
  pinRev: Record<number, number>;
}

export const emptyData = (): ChatData => ({
  status: { state: 'idle' }, synced: false, epoch: null, me: null, users: {}, channels: {}, messages: {}, threads: {},
  pending: [], online: {}, typing: {}, prefs: null, inbox: [], notices: [], staleUnread: [], channelOrder: [], features: null, savedIds: {}, pinRev: {},
});

export interface SyncData {
  epoch: string;
  sync_event_id: number;
  me: User;
  users: User[];
  channels: ChannelView[];
  prefs: NotificationPrefs;
  online_user_ids?: string[];
  /** 참여 전 초대(서버 0.3.0부터) */
  invites?: ChannelView[];
  /** 내 채널 순서(서버 0.3.0부터) */
  channel_order?: number[];
  /** 내 저장함('saved' 기능이 있는 서버) */
  saved_message_ids?: number[];
  user_statuses?: PresenceStatus[];
}

/** 서버가 이 기능을 지원하는가. 모르면(옛 서버·아직 묻지 않음) 화면에서 숨긴다 */
export const hasFeature = (d: ChatData, name: string): boolean => !!d.features?.includes(name);

/** 참여 전 초대된 채널인가(목록에 흐리게, 알림·안 읽은 수 없음) */
export const isInvited = (c: ChannelView): boolean => !c.me && !!c.invite;

/** 내 순서대로 정렬한다. 순서에 없는 것은 그 뒤에 fallback 순서로 */
export function orderChannels(list: ChannelView[], order: number[], fallback: (a: ChannelView, b: ChannelView) => number): ChannelView[] {
  const at = new Map(order.map((id, i) => [id, i]));
  return list.slice().sort((a, b) => {
    const x = at.get(a.id);
    const y = at.get(b.id);
    if (x !== undefined && y !== undefined) return x - y;
    if (x !== undefined) return -1;
    if (y !== undefined) return 1;
    return fallback(a, b);
  });
}

/** 한 묶음(shown: 지금 보이는 순서) 안에서 id를 to 자리로 옮긴 새 전체 순서.
 *  다른 묶음의 순서는 그대로 두고, 이 묶음의 ID들이 차지하던 자리에 새 순서를 채운다 */
export function moveInOrder(order: number[], shown: number[], id: number, to: number): number[] {
  const from = shown.indexOf(id);
  if (from < 0) return order;
  const next = shown.slice();
  next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
  if (next.every((x, i) => x === shown[i])) return order;
  const inGroup = new Set(shown);
  const rest = order.filter((x) => !inGroup.has(x));
  return [...next, ...rest];
}

const TYPING_MS = 6000;
const INBOX_MAX = 100;

// ── 목록 도우미 ──────────────────────────────────────
const bySeq = (a: Message, b: Message) => (a.seq ?? 0) - (b.seq ?? 0) || a.id - b.id;
const byId = (a: Message, b: Message) => a.id - b.id;

/** 같은 id는 새것으로 바꾸고 정렬한다 */
export function mergeMessages(list: Message[], add: Message[], order: 'seq' | 'id' = 'seq'): Message[] {
  const map = new Map(list.map((m) => [m.id, m]));
  for (const m of add) map.set(m.id, m);
  return [...map.values()].sort(order === 'seq' ? bySeq : byId);
}

function patchMessage(d: ChatData, id: number, channelId: number | null, fn: (m: Message) => Message): ChatData {
  let changed = false;
  const messages = { ...d.messages };
  for (const [ch, l] of Object.entries(d.messages)) {
    if (channelId !== null && Number(ch) !== channelId) continue;
    const i = l.items.findIndex((m) => m.id === id);
    if (i >= 0) {
      const items = l.items.slice();
      items[i] = fn(items[i]);
      messages[Number(ch)] = { ...l, items };
      changed = true;
    }
  }
  const threads = { ...d.threads };
  for (const [root, t] of Object.entries(d.threads)) {
    let next = t;
    if (t.root?.id === id) next = { ...next, root: fn(t.root) };
    const i = t.replies.findIndex((m) => m.id === id);
    if (i >= 0) {
      const replies = t.replies.slice();
      replies[i] = fn(replies[i]);
      next = { ...next, replies };
    }
    if (next !== t) {
      threads[Number(root)] = next;
      changed = true;
    }
  }
  return changed ? { ...d, messages, threads } : d;
}

/** 고정 상태를 바꾸고, 열린 고정 목록이 다시 읽게 한다 */
export function setPin(d: ChatData, channelId: number, messageId: number, pinnedAt: string | null, count: number): ChatData {
  const next = patchChannel(patchMessage(d, messageId, channelId, (m) => ({ ...m, pinned_at: pinnedAt })), channelId, (c) => ({ ...c, pin_count: count }));
  return bumpPins(next, channelId);
}
const bumpPins = (d: ChatData, channelId: number): ChatData => ({ ...d, pinRev: { ...d.pinRev, [channelId]: (d.pinRev[channelId] ?? 0) + 1 } });

export function setSaved(d: ChatData, messageId: number, on: boolean): ChatData {
  if (!!d.savedIds[messageId] === on) return d;
  const savedIds = { ...d.savedIds };
  if (on) savedIds[messageId] = true; else delete savedIds[messageId];
  return { ...d, savedIds };
}

function patchChannel(d: ChatData, id: number, fn: (c: ChannelView) => ChannelView): ChatData {
  const c = d.channels[id];
  return c ? { ...d, channels: { ...d.channels, [id]: fn(c) } } : d;
}

/** 나를 가리키는 메시지인가(안 읽은 멘션 수에 더할지). DM은 모두 멘션으로 센다 */
export function mentionsMe(m: Message, myId: string, kind: ChannelView['kind']): boolean {
  if (kind === 'dm' || kind === 'group_dm') return true;
  return m.mentions.some((x) => (x.kind === 'user' && x.target === myId) || x.kind === 'channel' || x.kind === 'here');
}

// ── 동기화 (설계 7.5) ─────────────────────────────────
/** 로컬 상태를 동기화 응답으로 바꾼다. 메시지 목록은 비우고 열 때 다시 읽는다(열린 채널은 화면이 다시 읽는다) */
export function applySync(d: ChatData, s: SyncData): ChatData {
  const users: Record<string, User> = {};
  for (const u of s.users) users[u.id] = u;
  users[s.me.id] = s.me;
  const channels: Record<number, ChannelView> = {};
  for (const c of s.channels) if (c.me) channels[c.id] = c;
  for (const c of s.invites ?? []) if (!c.me && c.invite && !channels[c.id]) channels[c.id] = c;
  const online: Record<string, true> = {};
  for (const id of s.online_user_ids ?? []) online[id] = true;
  return {
    ...d,
    synced: true,
    epoch: s.epoch,
    me: s.me,
    users,
    channels,
    messages: {},
    threads: {},
    prefs: s.prefs,
    online: s.online_user_ids ? online : d.online,
    statuses: s.user_statuses && mergeStatuses(undefined, { full: true, statuses: s.user_statuses }),
    staleUnread: [],
    channelOrder: s.channel_order ?? d.channelOrder,
    savedIds: Object.fromEntries((s.saved_message_ids ?? []).map((id) => [id, true as const])),
    pinRev: Object.fromEntries(Object.keys(channels).map((id) => [id, (d.pinRev[Number(id)] ?? 0) + 1])),
  };
}

// ── 번호 있는 이벤트 (설계 7.3) ───────────────────────────
export function applyEvent(d: ChatData, ev: ServerEvent): ChatData {
  const myId = d.me?.id ?? '';
  switch (ev.t) {
    case 'message.created': {
      const m = ev.d.message;
      let next = { ...d, pending: d.pending.filter((p) => p.requestId !== m.client_msg_id) };
      if (m.thread_root_id === null) {
        const list = next.messages[m.channel_id];
        // 끝까지 읽은 목록에만 붙인다(중간을 보고 있으면 아래로 내려갈 때 읽는다)
        if (list && !list.hasMoreAfter) next.messages = { ...next.messages, [m.channel_id]: { ...list, items: mergeMessages(list.items, [m]) } };
        next = patchChannel(next, m.channel_id, (c) => {
          const last_seq = Math.max(c.last_seq, m.seq ?? 0);
          if (!c.me || m.user_id === myId || (m.seq ?? 0) <= c.me.last_read_seq) return { ...c, last_seq };
          const mention = mentionsMe(m, myId, c.kind) ? 1 : 0;
          return { ...c, last_seq, me: { ...c.me, unread_count: c.me.unread_count + 1, mention_count: c.me.mention_count + mention } };
        });
      } else {
        const t = next.threads[m.thread_root_id];
        if (t && !t.hasMore) next.threads = { ...next.threads, [m.thread_root_id]: { ...t, replies: mergeMessages(t.replies, [m], 'id') } };
      }
      return next;
    }
    case 'message.updated': {
      const m = ev.d.message;
      const next = patchMessage(m.pinned_at ? bumpPins(d, m.channel_id) : d, m.id, m.channel_id, () => m);
      return touchesUnread(next, m.channel_id, m.seq, m.user_id);
    }
    case 'message.deleted': {
      const x = ev.d;
      const next = patchMessage(setSaved(d, x.id, false), x.id, x.channel_id, (m) => ({ ...m, body: '', deleted_at: ev.ts, files: [], reactions: [], mentions: [], pinned_at: null }));
      return touchesUnread(next, x.channel_id, x.seq, x.author_id);
    }
    case 'reaction.added':
    case 'reaction.removed': {
      const x = ev.d;
      const add = ev.t === 'reaction.added';
      return patchMessage(d, x.message_id, x.channel_id, (m) => ({ ...m, reactions: toggleReaction(m.reactions, x.emoji, x.user_id, add) }));
    }
    case 'pin.added':
      return setPin(d, ev.d.channel_id, ev.d.message_id, ev.d.pinned_at, ev.d.pin_count);
    case 'pin.removed':
      return setPin(d, ev.d.channel_id, ev.d.message_id, null, ev.d.pin_count);
    case 'saved.added':
      return setSaved(d, ev.d.message_id, true);
    case 'saved.removed':
      return setSaved(d, ev.d.message_id, false);
    case 'channel.updated':
      return patchChannel(d, ev.d.channel.id, (c) => ({ ...c, ...ev.d.channel, me: c.me }));
    case 'channel.archived':
      return patchChannel(d, ev.d.channel_id, (c) => ({ ...c, archived_at: ev.d.archived_at }));
    case 'member.joined':
      return patchChannel(d, ev.d.channel_id, (c) => ({ ...c, member_count: ev.d.member_count }));
    case 'thread.updated': {
      const x = ev.d;
      return patchMessage(d, x.root_id, x.channel_id, (m) => ({ ...m, reply_count: x.reply_count, last_reply_at: x.last_reply_at }));
    }
    case 'member.left': {
      if (ev.d.user_id !== myId) return patchChannel(d, ev.d.channel_id, (c) => ({ ...c, member_count: Math.max(0, c.member_count - 1) }));
      const channels = { ...d.channels };
      delete channels[ev.d.channel_id];
      const messages = { ...d.messages };
      delete messages[ev.d.channel_id];
      const threads = Object.fromEntries(Object.entries(d.threads).filter(([, t]) => t.root?.channel_id !== ev.d.channel_id));
      return { ...d, channels, messages, threads, pending: d.pending.filter((p) => p.channelId !== ev.d.channel_id) };
    }
    case 'read.updated':
      return setRead(d, ev.d.channel_id, ev.d.last_read_seq, ev.d.unread_count, ev.d.mention_count);
    case 'notification':
      return { ...d, inbox: [ev.d.item, ...d.inbox.filter((i) => i.message_id !== ev.d.item.message_id)].slice(0, INBOX_MAX) };
    case 'channel.created':
      return { ...d, channels: { ...d.channels, [ev.d.channel.id]: ev.d.channel } };
    case 'channel.invited': {
      // 이미 들어간 채널이면 그대로 둔다(늦게 온 초대)
      if (d.channels[ev.d.channel.id]?.me || ev.d.channel.me || !ev.d.channel.invite) return d;
      return { ...d, channels: { ...d.channels, [ev.d.channel.id]: ev.d.channel } };
    }
    case 'channel.uninvited': {
      const c = d.channels[ev.d.channel_id];
      if (!c || c.me) return d;
      const channels = { ...d.channels };
      delete channels[ev.d.channel_id];
      return { ...d, channels };
    }
    case 'channel_order.updated':
      return { ...d, channelOrder: ev.d.channel_ids };
    default:
      return d;
  }
}

/** 안 읽은 범위의 다른 사람 메시지가 바뀌면 서버에 수를 다시 묻도록 표시한다(설계 6.3) */
function touchesUnread(d: ChatData, channelId: number, seq: number | null, author: string | null): ChatData {
  const c = d.channels[channelId];
  if (!c?.me || seq === null || seq <= c.me.last_read_seq || author === d.me?.id || d.staleUnread.includes(channelId)) return d;
  return { ...d, staleUnread: [...d.staleUnread, channelId] };
}

export function toggleReaction(list: Message['reactions'], emoji: string, userId: string, add: boolean): Message['reactions'] {
  const i = list.findIndex((r) => r.emoji === emoji);
  if (add) {
    if (i < 0) return [...list, { emoji, count: 1, user_ids: [userId] }];
    if (list[i].user_ids.includes(userId)) return list;
    const r = list[i];
    return list.map((x, n) => (n === i ? { ...r, count: r.count + 1, user_ids: [...r.user_ids, userId] } : x));
  }
  if (i < 0 || !list[i].user_ids.includes(userId)) return list;
  const r = list[i];
  if (r.count <= 1) return list.filter((_, n) => n !== i);
  return list.map((x, n) => (n === i ? { ...r, count: r.count - 1, user_ids: r.user_ids.filter((u) => u !== userId) } : x));
}

/** 읽음은 올라가기만 한다. 수는 서버 값으로 덮어쓴다 */
export function setRead(d: ChatData, channelId: number, lastReadSeq: number, unread: number, mention: number): ChatData {
  return {
    ...patchChannel(d, channelId, (c) => (c.me ? {
      ...c, me: { ...c.me, last_read_seq: Math.max(c.me.last_read_seq, lastReadSeq), unread_count: unread, mention_count: mention },
    } : c)),
    staleUnread: d.staleUnread.filter((x) => x !== channelId),
  };
}

// ── 일시 이벤트 ──────────────────────────────────────
export type Ephemeral =
  | { t: 'typing'; ch: number; d: { user_id: string; thread_root_id: number | null } }
  | { t: 'presence.changed'; d: { user_id: string; status: 'online' | 'offline' } }
  | { t: 'user.status'; d: { full: boolean; statuses: PresenceStatus[] } }
  | { t: 'server.notice'; d: { level: 'info' | 'warn'; code: string | null; text: string } }
  | { t: 'voice.state'; ch: number; d: { channel_id: number; user_ids: string[] } };

export function applyEphemeral(d: ChatData, e: Ephemeral, now = Date.now()): ChatData {
  switch (e.t) {
    case 'typing': {
      if (e.d.user_id === d.me?.id) return d;
      const cur = { ...(d.typing[e.ch] ?? {}) };
      cur[e.d.user_id] = now + TYPING_MS;
      return { ...d, typing: { ...d.typing, [e.ch]: cur } };
    }
    case 'presence.changed': {
      const online = { ...d.online };
      if (e.d.status === 'online') online[e.d.user_id] = true; else delete online[e.d.user_id];
      return { ...d, online };
    }
    case 'user.status':
      return { ...d, statuses: mergeStatuses(d.statuses, e.d) };
    case 'server.notice':
      return { ...d, notices: [...d.notices, { level: e.d.level, text: e.d.text }].slice(-5) };
    case 'voice.state':
      return patchChannel(d, e.d.channel_id, (c) => ({ ...c, voice_user_ids: e.d.user_ids }));
    default:
      return d;
  }
}

export function typingUsers(d: ChatData, channelId: number, now = Date.now()): string[] {
  return Object.entries(d.typing[channelId] ?? {}).filter(([, until]) => until > now).map(([u]) => u);
}

// ── 페이지 ─────────────────────────────────────────
export function applyPage(d: ChatData, channelId: number, page: { messages: Message[]; has_more_before: boolean; has_more_after: boolean }, mode: 'latest' | 'before' | 'after' | 'around'): ChatData {
  const cur = d.messages[channelId];
  let list: MsgList;
  if (!cur || mode === 'latest' || mode === 'around') {
    list = { items: mergeMessages([], page.messages), hasMoreBefore: page.has_more_before, hasMoreAfter: page.has_more_after };
  } else if (mode === 'before') {
    list = { ...cur, items: mergeMessages(cur.items, page.messages), hasMoreBefore: page.has_more_before };
  } else {
    list = { ...cur, items: mergeMessages(cur.items, page.messages), hasMoreAfter: page.has_more_after };
  }
  return { ...d, messages: { ...d.messages, [channelId]: list } };
}

export function applyReplies(d: ChatData, rootId: number, page: { root: Message; replies: Message[]; has_more: boolean }, append: boolean): ChatData {
  const cur = d.threads[rootId];
  const replies = append && cur ? mergeMessages(cur.replies, page.replies, 'id') : mergeMessages([], page.replies, 'id');
  return { ...patchMessage(d, page.root.id, page.root.channel_id, () => page.root), threads: { ...d.threads, [rootId]: { root: page.root, replies, hasMore: page.has_more } } };
}

/** 쓰기 응답(보내기·수정)을 바로 반영한다. 같은 내용의 이벤트가 뒤에 와도 결과가 같다 */
export function applyMessage(d: ChatData, m: Message): ChatData {
  const ev = { id: 1, t: 'message.created', ch: m.channel_id, ts: m.created_at, d: { message: m } } as ServerEvent;
  const exists = Object.values(d.messages).some((l) => l.items.some((x) => x.id === m.id))
    || Object.values(d.threads).some((t) => t.replies.some((x) => x.id === m.id));
  if (exists) return patchMessage({ ...d, pending: d.pending.filter((p) => p.requestId !== m.client_msg_id) }, m.id, m.channel_id, () => m);
  const next = applyEvent(d, ev);
  // 내 메시지라 안 읽은 수는 그대로다
  return next;
}

// ── 합계 ─────────────────────────────────────────
/** 탭·작업 표시줄 배지: 음소거하지 않은 채널의 멘션 수(DM은 모든 안 읽은 메시지) */
export function badgeCount(d: ChatData): number {
  let n = 0;
  for (const c of Object.values(d.channels)) {
    if (!c.me || c.me.muted || c.archived_at) continue;
    n += c.kind === 'dm' || c.kind === 'group_dm' ? c.me.unread_count : c.me.mention_count;
  }
  return n;
}

/** 시작 때 한 건으로 알릴 요약(설계 8.2). 안 읽은 것이 없으면 null.
 *  메시지 수는 꺼 두지 않은 채널의 안 읽은 수, 멘션은 채널 멘션 + DM 안 읽은 수 */
export function startupSummary(d: ChatData): string | null {
  let unread = 0;
  let mention = 0;
  for (const c of Object.values(d.channels)) {
    if (!c.me || c.me.muted || c.archived_at) continue;
    const dm = c.kind === 'dm' || c.kind === 'group_dm';
    if (!dm && c.me.notify_level === 'none') continue;
    unread += c.me.unread_count;
    mention += dm ? c.me.unread_count : c.me.mention_count;
  }
  if (!unread) return null;
  return mention ? `읽지 않은 메시지 ${unread}건(멘션·DM ${mention}건)` : `읽지 않은 메시지 ${unread}건`;
}

export function channelTitle(c: ChannelView, users: Record<string, User>, myId: string | undefined): string {
  if (c.kind === 'dm' || c.kind === 'group_dm') {
    const others = c.dm_user_ids.filter((u) => u !== myId);
    const names = (others.length ? others : c.dm_user_ids).map((u) => users[u]?.display_name ?? '알 수 없는 사용자');
    return names.join(', ');
  }
  return c.name ?? '채널';
}

// ── 가게 ─────────────────────────────────────────
export class ChatStore {
  private data: ChatData = emptyData();
  private subs = new Set<() => void>();
  get = (): ChatData => this.data;
  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => { this.subs.delete(fn); };
  };
  update(fn: (d: ChatData) => ChatData): void {
    const next = fn(this.data);
    if (next === this.data) return;
    this.data = next;
    for (const s of this.subs) s();
  }
  reset(): void {
    this.update(() => emptyData());
  }
}
