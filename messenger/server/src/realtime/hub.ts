// WebSocket 허브 (설계 7.2~7.5, 7.8, 11.3)
//
// 연결 상태: pending(hello 대기) → syncing(ready resumed:false, 이벤트 없음) | replaying → live
//  - hello 검증 → replaying으로 등록(이때부터 생기는 실시간 이벤트는 대기열에만) → DB에서 id > last_event_id ~ hi 재전송
//    → 대기열에서 id > hi만 보냄 → live. 번호가 뒤집히거나 빠지지 않는다.
//  - resume이 없거나 다시 맞추기가 필요하면 ready{resumed:false}만 보내고 이벤트를 보내지 않는다.
//    클라이언트가 GET /v1/sync 뒤 (epoch, sync_event_id)로 같은 소켓에 hello를 다시 보낸다.
// 인증 전·후 연결 자리를 따로 센다: 인증 전 전체 30·IP당 5·3초, 인증 뒤 전체 200·사용자당 5(넘으면 가장 오래된 것을 닫는다).
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { ClientFrame, LIMITS, PROTOCOL_VERSION, WS_CLOSE, type CallEndReason, type CallInfo, type ResyncReason, type PresenceStatus } from '@folio/messenger-protocol';
import type { AppContext, EventSink } from '../context';
import { authenticate, epoch, reverifyDeadline } from '../auth/sessions';
import { ApiError } from '../util/errors';
import { canReceive, frameOf, type EventRow } from '../services/events';
import { voiceRooms } from '../services/voice';
import { isVoiceChatEvent, parseFeatures, seesVoiceChat } from '../services/voiceChat';
import { liveCalls } from '../services/calls';
import { expireStatuses, listStatuses, statusOf } from '../services/status';
import { acceptKey, WsConn } from './wsframe';

export const WS_LIMITS = {
  preAuthTotal: 30,
  preAuthPerIp: 5,
  authedTotal: 200,
  authedPerUser: 5,
  maxQueue: 1000,
  replayMax: 2000,
  retentionMs: 30 * 86400_000,
  presenceGraceMs: 30_000,
  /** PC 입력이 이만큼 없으면 자리 비움 */
  idleMs: 10 * 60_000,
};

type State = 'pending' | 'syncing' | 'replaying' | 'live' | 'closed';

interface Conn {
  ws: WsConn;
  ip: string;
  state: State;
  openedAt: number;
  userId: string | null;
  sessionId: string | null;
  kind: 'app' | 'cli' | 'mcp' | null;
  isAi: boolean;
  /** 앱이 hello로 알린 기능 */
  features: ReadonlySet<string>;
  pending: EventRow[];
  missedPongs: number;
  helloTimer: NodeJS.Timeout | null;
  /** 마지막 활동 신호. null이면 활동 신호를 보내지 않는 앱이다 */
  activeAt: number | null;
}

export class Hub implements EventSink {
  private ctx!: AppContext;
  private readonly conns = new Set<Conn>();
  private heartbeat: NodeJS.Timeout | null = null;
  private presenceTimers = new Map<string, NodeJS.Timeout>();
  private online = new Set<string>();
  private idle = new Set<string>();
  private shuttingDown = false;

  attach(ctx: AppContext): void {
    this.ctx = ctx;
    this.heartbeat = setInterval(() => this.tick(), LIMITS.heartbeatMs);
    this.heartbeat.unref();
  }

  stats(): { authed: number; unauthed: number } {
    let authed = 0;
    let unauthed = 0;
    for (const c of this.conns) {
      if (c.state === 'pending') unauthed++;
      else if (c.state !== 'closed') authed++;
    }
    return { authed, unauthed };
  }

  isOnline(userId: string): boolean {
    return this.online.has(userId);
  }
  onlineUserIds(): string[] {
    return [...this.online].sort();
  }

  /** HTTP 업그레이드. 경로·프록시 비밀·Origin 검사는 http 쪽에서 끝났다 */
  upgrade(req: IncomingMessage, socket: Duplex, ip: string): void {
    const key = req.headers['sec-websocket-key'];
    if (req.headers['sec-websocket-version'] !== '13' || typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
      socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n' +
        `sec-websocket-accept: ${acceptKey(key)}\r\n\r\n`,
    );
    const conn: Conn = {
      ws: null as unknown as WsConn,
      ip,
      state: 'pending',
      openedAt: this.ctx.clock.now(),
      userId: null,
      sessionId: null,
      kind: null,
      isAi: false,
      features: new Set(),
      pending: [],
      missedPongs: 0,
      helloTimer: null,
      activeAt: null,
    };
    conn.ws = new WsConn(socket, { onText: (t) => this.onText(conn, t), onClose: () => this.onClosed(conn) }, LIMITS.wsFrameBytesMax);
    // 인증 전 자리: 전체 30, IP당 5
    let total = 0;
    let perIp = 0;
    for (const c of this.conns) {
      if (c.state !== 'pending') continue;
      total++;
      if (c.ip === ip) perIp++;
    }
    if (this.shuttingDown) return conn.ws.close(WS_CLOSE.SERVER_RESTART, 'restarting');
    if (total >= WS_LIMITS.preAuthTotal || perIp >= WS_LIMITS.preAuthPerIp) return conn.ws.close(WS_CLOSE.TOO_MANY_CONNECTIONS, 'too many pending connections');
    this.conns.add(conn);
    conn.helloTimer = setTimeout(() => {
      if (conn.state === 'pending') conn.ws.close(WS_CLOSE.HELLO_TIMEOUT, 'hello timeout');
    }, LIMITS.wsHelloTimeoutMs);
    conn.helloTimer.unref();
  }

  private onClosed(conn: Conn): void {
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    const was = conn.state;
    conn.state = 'closed';
    this.conns.delete(conn);
    if (was !== 'pending' && conn.userId && conn.kind === 'app') this.presenceMaybeOffline(conn.userId);
  }

  private send(conn: Conn, frame: string): void {
    if (conn.state === 'closed' || !conn.ws.isOpen) return;
    if (conn.ws.queued > WS_LIMITS.maxQueue) {
      conn.ws.close(WS_CLOSE.SLOW_CONSUMER, 'slow consumer');
      return;
    }
    conn.ws.sendText(frame);
  }

  private onText(conn: Conn, text: string): void {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return conn.ws.close(WS_CLOSE.BAD_FRAME, 'bad json');
    }
    const f = ClientFrame.safeParse(json);
    if (!f.success) return conn.ws.close(WS_CLOSE.BAD_FRAME, 'bad frame');
    const frame = f.data;
    if (frame.t === 'hello') return this.hello(conn, frame);
    if (conn.state === 'pending') return conn.ws.close(WS_CLOSE.BAD_FRAME, 'hello first');
    if (frame.t === 'pong') {
      conn.missedPongs = 0;
      return;
    }
    if (frame.t === 'typing') return this.typing(conn, frame.channel_id, frame.thread_root_id ?? null);
    if (frame.t === 'activity') {
      if (conn.kind !== 'app' || !conn.userId) return;
      conn.activeAt = Math.max(conn.activeAt ?? 0, this.ctx.clock.now() - (frame.idle_ms ?? 0));
      this.checkIdle(conn.userId);
    }
    // focus는 받기만 한다
  }

  private hello(conn: Conn, h: Extract<ClientFrame, { t: 'hello' }>): void {
    if (h.v !== PROTOCOL_VERSION) return conn.ws.close(WS_CLOSE.PROTOCOL_TOO_OLD, 'protocol version');
    let actor;
    try {
      actor = authenticate(this.ctx, h.token);
    } catch (e) {
      const ip = conn.ip;
      if (e instanceof ApiError && e.authFailure) this.ctx.limiter.authFail.fail(ip);
      const reason = e instanceof ApiError ? e.reason : 'error';
      const code = e instanceof ApiError && e.reason === 'user_inactive' ? WS_CLOSE.FORBIDDEN : WS_CLOSE.SESSION_EXPIRED;
      return conn.ws.close(code, String(reason));
    }
    if (conn.sessionId && conn.sessionId !== actor.session.id) return conn.ws.close(WS_CLOSE.BAD_FRAME, 'session changed');
    const first = conn.state === 'pending';
    if (first) {
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      // 인증 뒤 자리: 전체 200, 사용자당 5(가장 오래된 것을 닫는다)
      const authed = [...this.conns].filter((c) => c.state !== 'pending' && c.state !== 'closed');
      if (authed.length >= WS_LIMITS.authedTotal) return conn.ws.close(WS_CLOSE.TOO_MANY_CONNECTIONS, 'server full');
      const mine = authed.filter((c) => c.userId === actor.id).sort((a, b) => a.openedAt - b.openedAt);
      while (mine.length >= WS_LIMITS.authedPerUser) mine.shift()!.ws.close(WS_CLOSE.TOO_MANY_CONNECTIONS, 'too many connections');
    }
    conn.userId = actor.id;
    conn.sessionId = actor.session.id;
    conn.kind = h.client.kind;
    conn.isAi = actor.isAi;
    conn.features = parseFeatures(h.client.features);
    const ep = epoch(this.ctx);
    const reason = this.resyncReason(h.resume ?? null, ep);
    const ready = (resumed: boolean, r: ResyncReason | null) =>
      JSON.stringify({ t: 'ready', v: PROTOCOL_VERSION, epoch: ep, heartbeat_ms: LIMITS.heartbeatMs, resumed, resync_reason: r });
    if (first && conn.kind === 'app') this.presenceOnline(actor.id);
    if (reason) {
      conn.state = 'syncing';
      conn.pending = [];
      this.send(conn, ready(false, reason));
      return;
    }
    conn.state = 'replaying';
    conn.pending = [];
    this.send(conn, ready(true, null));
    const from = h.resume!.last_event_id;
    const hi = this.maxEventId();
    const cache = new Map<number, Set<string>>();
    const rows = this.ctx.db.all<EventRow>('select * from events where id > ? and id <= ? order by id', from, hi);
    for (const e of rows) if (this.receives(conn, e, cache)) this.send(conn, frameOf(e));
    for (const e of conn.pending) if (e.id > hi && this.receives(conn, e)) this.send(conn, frameOf(e));
    conn.pending = [];
    if (conn.state === 'replaying') conn.state = 'live';
    this.sendPresenceSnapshot(conn);
    this.send(conn, JSON.stringify({ t: 'user.status', d: { full: true, statuses: listStatuses(this.ctx) } }));
    this.sendVoiceSnapshot(conn);
    this.sendCallSnapshot(conn);
  }

  /** 권한(canReceive)과, 옛 앱에 보내지 않을 음성 채널 글인지를 함께 본다 */
  private receives(c: Conn, e: EventRow, cache?: Map<number, Set<string>>): boolean {
    if (!c.userId || !canReceive(this.ctx, e, c.userId, cache)) return false;
    return seesVoiceChat(c) || !isVoiceChatEvent(this.ctx.db, e);
  }

  private maxEventId(): number {
    return this.ctx.db.get<{ m: number | null }>('select max(id) as m from events')!.m ?? 0;
  }

  private resyncReason(resume: { epoch: string; last_event_id: number } | null, ep: string): ResyncReason | null {
    if (!resume) return 'no_resume';
    if (resume.epoch !== ep) return 'epoch_mismatch';
    const max = this.maxEventId();
    if (resume.last_event_id > max) return 'cursor_ahead';
    if (resume.last_event_id < max) {
      const oldest = this.ctx.db.get<{ id: number; created_at: number }>('select id, created_at from events where id > ? order by id limit 1', resume.last_event_id);
      // 번호는 빈틈없이 늘어난다(AUTOINCREMENT, 롤백 포함). 빈 구간이 있으면 보관 범위 밖으로 지워진 것이다
      if (oldest && oldest.id > resume.last_event_id + 1) return 'too_old';
      if (oldest && this.ctx.clock.now() - oldest.created_at > WS_LIMITS.retentionMs) return 'too_old';
      if (max - resume.last_event_id > WS_LIMITS.replayMax) return 'too_many';
    }
    return null;
  }

  /** 커밋된 이벤트를 받을 연결에 보낸다(재전송 중이면 대기열에) */
  publish(ids: number[]): void {
    if (this.conns.size === 0 || ids.length === 0) return;
    const rows = this.ctx.db.all<EventRow>(`select * from events where id in (${ids.map(() => '?').join(',')}) order by id`, ...ids);
    const cache = new Map<number, Set<string>>();
    for (const e of rows) {
      const frame = frameOf(e);
      for (const c of this.conns) {
        if (!c.userId || (c.state !== 'live' && c.state !== 'replaying')) continue;
        if (!this.receives(c, e, cache)) continue;
        if (c.state === 'replaying') c.pending.push(e);
        else this.send(c, frame);
      }
    }
  }

  closeSessions(sessionIds: string[], code: number, reason: string): void {
    const set = new Set(sessionIds);
    for (const c of this.conns) if (c.sessionId && set.has(c.sessionId)) c.ws.close(code, reason);
  }

  private typing(conn: Conn, channelId: number, rootId: number | null): void {
    if (!conn.userId || conn.state !== 'live') return;
    if (this.ctx.limiter.typing.hit(`${conn.userId}:${channelId}`) !== null) return;
    const members = new Set(this.ctx.db.all<{ user_id: string }>('select user_id from channel_members where channel_id = ?', channelId).map((r) => r.user_id));
    if (!members.has(conn.userId)) return;
    const frame = JSON.stringify({ t: 'typing', ch: channelId, d: { user_id: conn.userId, thread_root_id: rootId } });
    for (const c of this.conns) if (c !== conn && c.state === 'live' && c.userId && c.userId !== conn.userId && members.has(c.userId)) this.send(c, frame);
  }

  // ── 접속 상태 (설계 7.8): 앱 연결만 온라인. 끊긴 뒤 30초는 온라인으로 둔다 ──

  private presenceOnline(userId: string): void {
    const t = this.presenceTimers.get(userId);
    if (t) {
      clearTimeout(t);
      this.presenceTimers.delete(userId);
    }
    if (this.online.has(userId)) return;
    this.online.add(userId);
    this.broadcastPresence(userId, 'online');
  }

  private presenceMaybeOffline(userId: string): void {
    const still = [...this.conns].some((c) => c.userId === userId && c.kind === 'app' && c.state !== 'pending' && c.state !== 'closed');
    if (still || this.presenceTimers.has(userId)) return;
    const t = setTimeout(() => {
      this.presenceTimers.delete(userId);
      const again = [...this.conns].some((c) => c.userId === userId && c.kind === 'app' && c.state !== 'pending' && c.state !== 'closed');
      if (again || !this.online.has(userId)) return;
      this.online.delete(userId);
      this.broadcastPresence(userId, 'offline');
      if (this.idle.delete(userId)) this.userStatus([statusOf(this.ctx, userId)]);
    }, WS_LIMITS.presenceGraceMs);
    t.unref();
    this.presenceTimers.set(userId, t);
  }

  private broadcastPresence(userId: string, status: 'online' | 'offline'): void {
    const frame = JSON.stringify({ t: 'presence.changed', d: { user_id: userId, status } });
    for (const c of this.conns) if (c.state === 'live') this.send(c, frame);
  }

  // ── 자동 자리 비움: 앱 연결이 모두 10분 넘게 조용하면 idle. 옛 앱(활동 신호 없음)이 하나라도 붙어 있으면 활동 중으로 본다 ──

  idleUserIds(): string[] {
    return [...this.idle];
  }

  private checkIdle(userId: string): void {
    const mine = [...this.conns].filter((c) => c.userId === userId && c.kind === 'app' && c.state !== 'pending' && c.state !== 'closed');
    if (!mine.length) return; // 끊김 유예 중에는 그대로 둔다
    const now = this.ctx.clock.now();
    const idle = mine.every((c) => c.activeAt !== null && now - c.activeAt >= WS_LIMITS.idleMs);
    if (idle === this.idle.has(userId)) return;
    if (idle) this.idle.add(userId);
    else this.idle.delete(userId);
    this.userStatus([statusOf(this.ctx, userId)]);
  }

  userStatus(statuses: PresenceStatus[]): void {
    if (!statuses.length) return;
    const frame = JSON.stringify({ t: 'user.status', d: { full: false, statuses } });
    for (const c of this.conns) if (c.state === 'live') this.send(c, frame);
  }

  // ── 음성 참여자 (selfhost-voice-design 4.4): 채널을 볼 수 있는 사람(공개 채널은 모두, 그 밖에는 구성원)에게 ──

  private voiceAudience(channelId: number): ((userId: string) => boolean) | null {
    const c = this.ctx.db.get<{ kind: string }>('select kind from channels where id = ?', channelId);
    if (!c) return null;
    if (c.kind === 'public') return () => true;
    const members = new Set(this.ctx.db.all<{ user_id: string }>('select user_id from channel_members where channel_id = ?', channelId).map((r) => r.user_id));
    return (u) => members.has(u);
  }

  voiceState(channelId: number, userIds: string[]): void {
    const can = this.voiceAudience(channelId);
    if (!can) return;
    const frame = JSON.stringify({ t: 'voice.state', ch: channelId, d: { channel_id: channelId, user_ids: userIds } });
    for (const c of this.conns) if (c.state === 'live' && c.userId && can(c.userId)) this.send(c, frame);
  }

  private sendVoiceSnapshot(conn: Conn): void {
    if (!conn.userId) return;
    for (const [ch, users] of voiceRooms(this.ctx.db)) {
      const can = this.voiceAudience(ch);
      if (can?.(conn.userId)) this.send(conn, JSON.stringify({ t: 'voice.state', ch, d: { channel_id: ch, user_ids: users } }));
    }
  }

  // ── DM 통화 (0.7.1): 그 DM 구성원에게. 앱 연결만(CLI·MCP는 통화하지 않는다) ──

  private members(channelId: number): Set<string> {
    return new Set(this.ctx.db.all<{ user_id: string }>('select user_id from channel_members where channel_id = ?', channelId).map((r) => r.user_id));
  }

  callState(channelId: number, call: CallInfo | null, reason: CallEndReason | null): void {
    const members = this.members(channelId);
    const frame = JSON.stringify({ t: 'call.state', ch: channelId, d: { channel_id: channelId, call, reason } });
    for (const c of this.conns) if (c.state === 'live' && c.kind === 'app' && c.userId && members.has(c.userId)) this.send(c, frame);
  }

  private sendCallSnapshot(conn: Conn): void {
    if (!conn.userId || conn.kind !== 'app') return;
    for (const call of liveCalls(this.ctx.db)) {
      if (!this.members(call.channel_id).has(conn.userId)) continue;
      this.send(conn, JSON.stringify({ t: 'call.state', ch: call.channel_id, d: { channel_id: call.channel_id, call, reason: null } }));
    }
  }

  private sendPresenceSnapshot(conn: Conn): void {
    for (const u of this.online) this.send(conn, JSON.stringify({ t: 'presence.changed', d: { user_id: u, status: 'online' } }));
  }

  /** 25초마다 ping. 두 번 연속 pong이 없으면 닫는다. 재확인 기한이 지난 세션은 4001 */
  private tick(): void {
    const now = this.ctx.clock.now();
    this.userStatus(expireStatuses(this.ctx));
    for (const u of this.online) this.checkIdle(u);
    for (const c of this.conns) {
      if (c.state === 'pending' || c.state === 'closed') continue;
      if (c.missedPongs >= 2) {
        c.ws.close(1001, 'no pong');
        continue;
      }
      c.missedPongs++;
      this.send(c, '{"t":"ping"}');
      if (c.sessionId) {
        const s = this.ctx.db.get<{ reverified_at: number; revoked_at: number | null }>('select reverified_at, revoked_at from sessions where id = ?', c.sessionId);
        if (!s || s.revoked_at != null || now > reverifyDeadline(this.ctx, s, c.isAi)) c.ws.close(WS_CLOSE.SESSION_EXPIRED, 'reverify required');
      }
    }
  }

  /** 시험용: 지금 ping을 돈다 */
  tickNow(): void {
    this.tick();
  }

  notice(level: 'info' | 'warn', code: string | null, text: string): void {
    const frame = JSON.stringify({ t: 'server.notice', d: { level, code, text } });
    for (const c of this.conns) if (c.state === 'live') this.send(c, frame);
  }

  /** 종료: 연결에 재시작 알림(1012) */
  shutdown(): void {
    this.shuttingDown = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const t of this.presenceTimers.values()) clearTimeout(t);
    for (const c of [...this.conns]) c.ws.close(WS_CLOSE.SERVER_RESTART, 'server restart');
  }
}
