// 메신저 연결·세션·동작 (설계 5.3~5.5, 7.5~7.7, 8.1).
// React 밖에 두어 시험할 수 있게 한다. 화면은 ChatProvider로 하나를 만들어 쓴다.
import type { ChannelMode, ChannelView, Message, NotificationItem, ServerEvent } from './protocol';
import {
  applyEphemeral, applyEvent, applyMessage, applyPage, applyReplies, applySync, ChatStore, setPin, setRead, setSaved,
  type Ephemeral, type Pending, type SyncData,
} from './store';
import { chat as defaultTransport, errorReason, errorText, isChatError, newRequestId, onFrame, onStatus, type ConnStatus, type Frame } from './transport';

export type Transport = typeof defaultTransport;
/** Edge Function messenger-ticket 응답(TicketFunctionResponse) */
export interface TicketPair { ticket: unknown; directory: unknown }

export interface ControllerDeps {
  userId: string;
  transport?: Transport;
  /** Supabase 세션으로 티켓·명부를 받는다(설계 5.3) */
  getTicket: () => Promise<TicketPair>;
  listen?: { frame: typeof onFrame; status: typeof onStatus };
  /** 사용자에게 보일 한 줄 알림 */
  notify?: (text: string, tone?: 'info' | 'err') => void;
}

export const REVERIFY_MS = 20 * 60 * 1000;
const SESSION_GONE = new Set(['session_missing', 'session_expired', 'session_revoked']);

export class ChatController {
  readonly store = new ChatStore();
  private t: Transport;
  private unlisten: (() => void)[] = [];
  private reverifyTimer: ReturnType<typeof setInterval> | null = null;
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private openChannel: number | null = null;
  private openThread: number | null = null;
  private authing: Promise<boolean> | null = null;
  /** 연결이 끊긴 동안 쓴 메시지는 붙으면 순서대로 다시 보낸다 */
  private retryQueue: string[] = [];
  /** 4001 복구 실패를 한 번만 알린다(Rust가 60초마다 auth_required를 다시 보낸다) */
  private authFailNoted = false;
  private orderUnsupportedNoted = false;

  constructor(private deps: ControllerDeps) {
    this.t = deps.transport ?? defaultTransport;
  }

  // ── 시작·끝 ───────────────────────────────────────
  async start(): Promise<void> {
    const l = this.deps.listen ?? { frame: onFrame, status: onStatus };
    // 프레임을 먼저 듣고 연결한다(동기화 프레임을 놓치지 않게)
    this.unlisten.push(await l.frame((f) => this.onFrame(f)));
    this.unlisten.push(await l.status((s) => this.onStatus(s)));
    if (this.stopped) return this.dispose();
    const s = await this.t.session(this.deps.userId);
    if (!s.endpoint) {
      this.store.update((d) => ({ ...d, status: { state: 'stopped', detail: '메신저 서버 주소가 등록되지 않았습니다.' } }));
      return;
    }
    if (!s.has_session) await this.login();
    else await this.reverify().catch(() => {}); // 기한이 지났으면 4001로 다시 온다
    await this.t.connect();
    // 새로 로그인했으면(세션이 끝나 있었으면) 새 토큰으로 연결을 다시 연다
    this.reverifyTimer = setInterval(() => {
      void this.reverify().then((relogged) => (relogged && !this.stopped ? this.t.connect() : undefined)).catch(() => {});
    }, REVERIFY_MS);
  }

  dispose(): void {
    this.stopped = true;
    for (const u of this.unlisten.splice(0)) u();
    if (this.reverifyTimer) clearInterval(this.reverifyTimer);
    if (this.staleTimer) clearTimeout(this.staleTimer);
    this.reverifyTimer = null;
    void this.t.disconnect().catch(() => {});
  }

  /** 로그아웃·권한 회수: 서버에 알리고 연결·토큰·화면 상태를 지운다(설계 5.5) */
  async signOut(): Promise<void> {
    this.dispose();
    await this.t.logout().catch(() => {});
    this.store.reset();
  }

  private async login(): Promise<void> {
    const { ticket, directory } = await this.deps.getTicket();
    await this.t.login(this.deps.userId, ticket, directory);
  }

  /** 20분마다·4001 뒤: 새 티켓으로 재확인(세션 토큰과 연결은 그대로). 세션이 끝났으면 새로 로그인.
   *  새로 로그인했으면 true(토큰이 바뀌어 연결을 새로 열어야 한다) */
  async reverify(): Promise<boolean> {
    if (this.authing) return this.authing;
    this.authing = (async () => {
      const { ticket, directory } = await this.deps.getTicket();
      try {
        await this.t.request('authReverify', { body: { ticket: ticket as never, directory: directory as never } });
        return false;
      } catch (e) {
        if (isChatError(e) && (e.kind === 'auth' || (e.status === 401 && SESSION_GONE.has(errorReason(e) ?? '')))) {
          const fresh = await this.deps.getTicket();
          await this.t.login(this.deps.userId, fresh.ticket, fresh.directory);
          return true;
        }
        throw e;
      }
    })().finally(() => { this.authing = null; });
    return this.authing;
  }

  // ── 받기 ────────────────────────────────────────
  onFrame(f: Frame): void {
    if (f.kind === 'sync') {
      this.store.update((d) => applySync(d, f.data as SyncData));
      // 열린 채널·스레드만 다시 읽는다(설계 7.5-3)
      if (this.openChannel !== null) void this.loadLatest(this.openChannel).catch(() => {});
      if (this.openThread !== null) void this.loadReplies(this.openThread).catch(() => {});
    } else if (f.kind === 'event') {
      this.store.update((d) => applyEvent(d, f.data as ServerEvent));
      if (this.store.get().staleUnread.length) this.scheduleUnread();
    } else {
      this.store.update((d) => applyEphemeral(d, f.data as Ephemeral));
    }
  }

  onStatus(s: ConnStatus): void {
    this.store.update((d) => ({ ...d, status: s }));
    if (s.state === 'live') { this.flushRetries(); this.authFailNoted = false; void this.loadFeatures(); }
    // 4001(재확인 기한 지남): 재확인되면 같은 연결 흐름을 깨워 커서부터 이어 받는다(놓친 알림도 온다).
    // 새로 로그인했으면 토큰이 바뀌었으니 새로 연결한다. 실패하면 Rust가 60초 뒤 다시 알려 다시 시도한다(0.6.3)
    if (s.state === 'auth_required' && !this.stopped && !this.authing) {
      void this.reverify()
        .then((relogged) => (this.stopped ? undefined : relogged ? this.t.connect() : this.t.poke()))
        .catch((e) => {
          if (this.authFailNoted) return;
          this.authFailNoted = true;
          this.deps.notify?.(`메신저 재로그인 실패(잠시 뒤 다시 시도합니다): ${errorText(e)}`, 'err');
        });
    }
  }

  /** 붙을 때마다 묻는다: 앱이 켜진 채로 서버가 업데이트되면 새 기능이 바로 보인다 */
  private async loadFeatures(retry = true): Promise<void> {
    try {
      const features = (await this.t.request('meta')).features ?? [];
      this.store.update((d) => (d.features?.join() === features.join() ? d : { ...d, features }));
    } catch {
      if (retry) setTimeout(() => { if (!this.stopped) void this.loadFeatures(false); }, 5_000);
    }
  }

  private scheduleUnread(): void {
    if (this.staleTimer) return;
    this.staleTimer = setTimeout(() => {
      this.staleTimer = null;
      const ids = this.store.get().staleUnread;
      if (!ids.length) return;
      void this.t.request('unread', { query: { channel_ids: ids.join(',') } as never }).then((r) => {
        this.store.update((d) => r.channels.reduce((acc, c) => setRead(acc, c.channel_id, c.last_read_seq, c.unread_count, c.mention_count), d));
      }).catch(() => {});
    }, 500);
  }

  // ── 보는 곳 ─────────────────────────────────────
  setOpen(channelId: number | null, threadRootId: number | null): void {
    this.openChannel = channelId;
    this.openThread = threadRootId;
    void this.t.focus(channelId).catch(() => {});
  }

  // ── 읽기 ────────────────────────────────────────
  async loadLatest(channelId: number): Promise<void> {
    const r = await this.t.request('messageList', { params: { channel_id: channelId }, query: { limit: 50 } });
    this.store.update((d) => applyPage(d, channelId, r, 'latest'));
  }
  async loadBefore(channelId: number): Promise<void> {
    const first = this.store.get().messages[channelId]?.items[0]?.seq;
    if (!first) return this.loadLatest(channelId);
    const r = await this.t.request('messageList', { params: { channel_id: channelId }, query: { before_seq: first, limit: 50 } });
    this.store.update((d) => applyPage(d, channelId, r, 'before'));
  }
  async loadAfter(channelId: number): Promise<void> {
    const items = this.store.get().messages[channelId]?.items ?? [];
    const last = items[items.length - 1]?.seq;
    if (!last) return this.loadLatest(channelId);
    const r = await this.t.request('messageList', { params: { channel_id: channelId }, query: { after_seq: last, limit: 50 } });
    this.store.update((d) => applyPage(d, channelId, r, 'after'));
  }
  async loadAround(channelId: number, seq: number): Promise<void> {
    const r = await this.t.request('messageList', { params: { channel_id: channelId }, query: { around_seq: seq, limit: 50 } });
    this.store.update((d) => applyPage(d, channelId, r, 'around'));
  }
  /** 메시지 하나. 볼 수 없으면(들어가지 않은 채널, 없는 메시지) 서버가 404로 거절한다 */
  async getMessage(messageId: number): Promise<Message> {
    return (await this.t.request('messageGet', { params: { message_id: messageId } })).message;
  }
  /** ?m=<메시지>로 이동: 최상위면 그 자리를, 답글이면 뿌리 자리와 스레드를 연다 */
  async locate(messageId: number): Promise<Message> {
    const message = await this.getMessage(messageId);
    // 답글은 채널 목록에 없다: 뿌리 자리를 읽는다(읽지 않으면 채널이 "불러오는 중"에 머문다)
    const top = message.seq === null && message.thread_root_id ? await this.getMessage(message.thread_root_id) : message;
    if (top.seq !== null) await this.loadAround(top.channel_id, top.seq);
    return message;
  }
  async loadReplies(rootId: number, more = false): Promise<void> {
    const t = this.store.get().threads[rootId];
    const after = more ? t?.replies[t.replies.length - 1]?.id : undefined;
    const r = await this.t.request('replies', { params: { message_id: rootId }, query: { after_id: after, limit: 100 } });
    this.store.update((d) => applyReplies(d, rootId, r, more));
  }

  // ── 쓰기 ────────────────────────────────────────
  /** 보내기: "보내는 중"으로 먼저 보이고 응답·이벤트의 client_msg_id로 맞춘다. 실패하면 같은 요청 ID로 다시 보낸다.
   *  돌려주는 요청 ID로 결과를 본다(pendingOf: 보냈으면 없음, 못 보냈으면 failed) */
  async send(channelId: number, body: string, threadRootId: number | null = null, files: Pending['files'] = [], title: string | null = null): Promise<string> {
    const p: Pending = { requestId: newRequestId(), channelId, threadRootId, body, files, title, createdAt: new Date().toISOString(), state: 'sending' };
    this.store.update((d) => ({ ...d, pending: [...d.pending, p] }));
    await this.deliver(p.requestId);
    return p.requestId;
  }

  pendingOf(requestId: string): Pending | undefined {
    return this.store.get().pending.find((p) => p.requestId === requestId);
  }

  async retry(requestId: string): Promise<void> {
    this.store.update((d) => ({ ...d, pending: d.pending.map((p) => (p.requestId === requestId ? { ...p, state: 'sending', error: undefined } : p)) }));
    await this.deliver(requestId);
  }

  discard(requestId: string): void {
    this.store.update((d) => ({ ...d, pending: d.pending.filter((p) => p.requestId !== requestId) }));
  }

  private async deliver(requestId: string): Promise<void> {
    const p = this.store.get().pending.find((x) => x.requestId === requestId);
    if (!p) return;
    try {
      const r = await this.t.request('messageSend', {
        params: { channel_id: p.channelId },
        body: { body: p.body, thread_root_id: p.threadRootId, file_ids: p.files.map((f) => f.id), ...(p.title ? { title: p.title } : {}) },
        requestId: p.requestId,
      });
      this.store.update((d) => applyMessage({ ...d, pending: d.pending.filter((x) => x.requestId !== requestId) }, r.message));
    } catch (e) {
      const offline = isChatError(e) && ['network', 'timeout'].includes(e.kind);
      if (offline && !this.retryQueue.includes(requestId)) this.retryQueue.push(requestId);
      this.store.update((d) => ({
        ...d,
        pending: d.pending.map((x) => (x.requestId === requestId ? { ...x, state: 'failed', error: offline ? '연결되면 다시 보냅니다.' : errorText(e) } : x)),
      }));
    }
  }

  private flushRetries(): void {
    const queue = this.retryQueue.splice(0);
    void (async () => {
      for (const id of queue) await this.retry(id);
    })();
  }

  async edit(messageId: number, body: string, title?: string): Promise<void> {
    const r = await this.t.request('messageEdit', { params: { message_id: messageId }, body: title === undefined ? { body } : { body, title } });
    this.store.update((d) => applyMessage(d, r.message));
  }

  async remove(m: Message): Promise<void> {
    const r = await this.t.request('messageDelete', { params: { message_id: m.id } });
    this.store.update((d) => applyEvent(d, { id: 1, t: 'message.deleted', ch: r.channel_id, ts: r.deleted_at,
      d: { id: r.id, channel_id: r.channel_id, seq: r.seq, author_id: m.user_id, thread_root_id: r.thread_root_id } }));
  }

  async react(m: Message, emoji: string): Promise<void> {
    const me = this.store.get().me?.id;
    if (!me) return;
    const has = m.reactions.some((r) => r.emoji === emoji && r.user_ids.includes(me));
    // 먼저 보이고(연산 자체가 멱등), 실패하면 되돌린다
    const ev = (add: boolean) => ({ id: 1, t: add ? 'reaction.added' : 'reaction.removed', ch: m.channel_id, ts: new Date().toISOString(),
      d: { message_id: m.id, channel_id: m.channel_id, thread_root_id: m.thread_root_id, user_id: me, emoji } }) as ServerEvent;
    this.store.update((d) => applyEvent(d, ev(!has)));
    try {
      if (has) await this.t.request('reactionRemove', { params: { message_id: m.id, emoji } });
      else await this.t.request('reactionAdd', { params: { message_id: m.id }, body: { emoji } });
    } catch (e) {
      this.store.update((d) => applyEvent(d, ev(has)));
      throw e;
    }
  }

  // ── 고정·저장함 (설계 6.7) ───────────────────────────
  pins(channelId: number) {
    return this.t.request('pinList', { params: { channel_id: channelId } });
  }
  async setPinned(m: Message, on: boolean): Promise<void> {
    const r = await this.t.request(on ? 'pinAdd' : 'pinRemove', { params: { message_id: m.id } });
    this.store.update((d) => setPin(d, r.channel_id, r.message_id, r.pinned_at, r.pin_count));
  }
  saved(cursor?: string) {
    return this.t.request('savedList', { query: { cursor, limit: 30 } as never });
  }
  async setSaved(messageId: number, on: boolean): Promise<void> {
    const r = await this.t.request(on ? 'savedAdd' : 'savedRemove', { params: { message_id: messageId } });
    this.store.update((d) => setSaved(d, messageId, r.saved));
  }

  /** 읽음(설계 6.3): 올리기만 한다. 응답의 수로 덮어쓴다 */
  async markRead(channelId: number, uptoSeq?: number): Promise<void> {
    const c = this.store.get().channels[channelId];
    if (!c?.me) return;
    const target = uptoSeq ?? c.last_seq;
    if (target <= c.me.last_read_seq && c.me.unread_count === 0) return;
    const r = await this.t.request('markRead', { params: { channel_id: channelId }, body: { upto_seq: target } });
    this.store.update((d) => setRead(d, r.channel_id, r.last_read_seq, r.unread_count, r.mention_count));
  }

  async markThreadRead(rootId: number, lastReplyId: number): Promise<void> {
    await this.t.request('threadRead', { params: { message_id: rootId }, body: { last_read_reply_id: lastReplyId } });
  }

  // ── 채널 ────────────────────────────────────────
  private putChannel(c: ChannelView): void {
    this.store.update((d) => ({ ...d, channels: { ...d.channels, [c.id]: c } }));
  }
  async join(channelId: number): Promise<ChannelView> {
    const r = await this.t.request('channelJoin', { params: { channel_id: channelId } });
    this.putChannel(r.channel);
    return r.channel;
  }
  /** 초대 거절: 목록에서 뺀다(공개 채널은 '채널 찾아보기'에서 나중에 참여할 수 있다) */
  async decline(channelId: number): Promise<void> {
    await this.t.request('channelDecline', { params: { channel_id: channelId } });
    this.store.update((d) => applyEvent(d, { id: 1, t: 'channel.uninvited', ch: channelId, ts: new Date().toISOString(), d: { channel_id: channelId } }));
  }
  /** 내 채널 순서 저장. 먼저 보이고 서버에 둔다. 서버가 아직 모르면(옛 서버) 이 PC에서만 바뀐 채로 둔다 */
  async setOrder(ids: number[]): Promise<void> {
    const prev = this.store.get().channelOrder;
    this.store.update((d) => ({ ...d, channelOrder: ids }));
    try {
      const r = await this.t.request('channelOrder', { body: { channel_ids: ids } });
      this.store.update((d) => ({ ...d, channelOrder: r.channel_ids }));
    } catch (e) {
      if (isChatError(e) && e.status === 404) {
        if (!this.orderUnsupportedNoted) {
          this.orderUnsupportedNoted = true;
          this.deps.notify?.('메신저 서버가 아직 순서 저장을 지원하지 않아 이 PC에서만 바뀝니다(서버 업데이트 필요).');
        }
        return;
      }
      this.store.update((d) => ({ ...d, channelOrder: prev }));
      throw e;
    }
  }
  async leave(channelId: number): Promise<void> {
    await this.t.request('channelLeave', { params: { channel_id: channelId } });
    const me = this.store.get().me?.id ?? '';
    this.store.update((d) => applyEvent(d, { id: 1, t: 'member.left', ch: channelId, ts: new Date().toISOString(), d: { channel_id: channelId, user_id: me, reason: 'left' } }));
  }
  /** invite: 공개 채널의 초대 대상. all(기본): 팀원 모두, selected: inviteIds만. 비공개는 memberIds를 바로 넣는다 */
  async create(kind: 'public' | 'private', name: string, topic: string, memberIds: string[], mode: ChannelMode = 'chat',
    invite: 'all' | 'selected' = 'all', inviteIds: string[] = []): Promise<ChannelView> {
    const body = kind === 'public' && invite === 'selected'
      ? { kind, name, topic, member_ids: memberIds, mode, invite, invite_ids: inviteIds }
      : { kind, name, topic, member_ids: memberIds, mode };
    const r = await this.t.request('channelCreate', { body });
    this.putChannel(r.channel);
    return r.channel;
  }
  async openDm(userIds: string[]): Promise<ChannelView> {
    const r = await this.t.request('dmOpen', { body: { user_ids: userIds } });
    this.putChannel(r.channel);
    return r.channel;
  }
  async invite(channelId: number, userIds: string[]): Promise<void> {
    await this.t.request('channelInvite', { params: { channel_id: channelId }, body: { user_ids: userIds } });
  }
  async setChannelPrefs(channelId: number, prefs: { muted?: boolean; starred?: boolean; notify_level?: 'all' | 'mentions' | 'none' }): Promise<void> {
    const r = await this.t.request('channelMyPrefs', { params: { channel_id: channelId }, body: prefs });
    this.store.update((d) => {
      const c = d.channels[channelId];
      return c ? { ...d, channels: { ...d.channels, [channelId]: { ...c, me: r.me } } } : d;
    });
  }
  async updateChannel(channelId: number, patch: { name?: string; topic?: string }): Promise<ChannelView> {
    const r = await this.t.request('channelUpdate', { params: { channel_id: channelId }, body: patch });
    this.putChannel(r.channel);
    return r.channel;
  }
  async archive(channelId: number): Promise<ChannelView> {
    const r = await this.t.request('channelArchive', { params: { channel_id: channelId } });
    this.putChannel(r.channel);
    return r.channel;
  }
  browse() {
    return this.t.request('channelList', { query: { scope: 'all', include_dm: 'false', include_archived: 'false' } as never });
  }

  // ── 그 밖 ───────────────────────────────────────
  /** includeDm: 전체 검색에 DM도 넣는다. DM 하나를 범위로 고를 때도 true여야 나온다 */
  search(q: string, channelId?: number, cursor?: string, includeDm = false) {
    return this.t.request('search', { query: { q, channel_id: channelId, include_dm: includeDm, cursor, limit: 30 } as never });
  }
  /** 나를 부른 메시지(멘션·구독 스레드, includeDm이면 DM도). AI가 부른 것도 넣는다 */
  inbox(cursor?: string, includeDm = false) {
    return this.t.request('inbox', { query: { cursor, limit: 50, include_dm: includeDm, include_ai: true } as never });
  }
  threads(cursor?: string) {
    return this.t.request('threadList', { query: { cursor, limit: 30 } as never });
  }
  /** 스레드 답글 알림 받기·끄기(답글을 쓰지 않아도). 서버가 정한 값을 돌려준다 */
  async setThreadNotify(rootId: number, on: boolean): Promise<boolean> {
    return (await this.t.request(on ? 'threadSubscribe' : 'threadUnsubscribe', { params: { message_id: rootId } })).subscribed;
  }
  typing(channelId: number, threadRootId: number | null): void {
    void this.t.typing(channelId, threadRootId).catch(() => {});
  }
  async updatePrefs(p: Partial<{ enabled: boolean; dm: boolean; mention: boolean; thread_reply: boolean }>): Promise<void> {
    const r = await this.t.request('prefsUpdate', { body: p });
    this.store.update((d) => ({ ...d, prefs: r.prefs }));
  }
  poke(): void {
    void this.t.poke().catch(() => {});
  }
}

/** 알림 목록 한 줄의 이동 경로(토스트와 같은 모양) */
export function itemPath(i: NotificationItem): string {
  return i.thread_root_id ? `/chat/c/${i.channel_id}?m=${i.message_id}&t=${i.thread_root_id}` : `/chat/c/${i.channel_id}?m=${i.message_id}`;
}
