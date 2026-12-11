// /realtime/v1 (설계 4.5): realtime-js(Phoenix)가 쓰는 만큼만.
// - 앱은 `postgres_changes` INSERT public.change_log 하나만 구독하고 내용은 읽지 않는다. 그래서 행 내용을 비워 보낸다.
// - DB `LISTEN folio_change`(change_log 문장마다 한 번) → 구독 중인 채널에 신호를 보낸다(짧게 모아서).
// - 직렬화: vsn 2.0.0(JSON 배열 [join_ref, ref, topic, event, payload])과 1.0.0(객체) 둘 다.
// - 토큰: phx_join과 access_token 이벤트의 사용자 토큰을 세션까지 확인한다. 만료되면 phx_error를 보내 클라이언트가 다시 붙게 한다.
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import pg from 'pg';
import { acceptKey, WsConn } from '../../../server/src/realtime/wsframe';
import { AuthError, type AuthService } from '../auth/service';
import { clientIp, type LogSink } from '../http/server';

export const RT_LIMITS = {
  maxConnections: 500,
  /** 한 주소(Caddy가 쓴 X-Forwarded-For)에서 동시에. 공개 키만으로 연결을 채워 팀을 막지 못하게 한다 */
  maxPerIp: 50,
  /** 이 안에 로그인한 채널에 들어오지 않으면 닫는다 */
  joinDeadlineMs: 30_000,
  maxChannelsPerConn: 10,
  maxMessageBytes: 64 * 1024,
  /** 클라이언트 heartbeat는 25초마다. 이만큼 아무것도 안 오면 닫는다 */
  idleMs: 75_000,
  /** 신호 모으기 */
  coalesceMs: 50,
  /** 토큰 만료 확인 주기 */
  tokenCheckMs: 15_000,
};

type Vsn = '1.0.0' | '2.0.0';

interface Msg {
  join_ref: string | null;
  ref: string | null;
  topic: string;
  event: string;
  payload: Record<string, unknown>;
}

interface Channel {
  topic: string;
  joinRef: string | null;
  bindingId: number;
  exp: number;
  /** 마지막으로 받은 토큰: 점검마다 세션이 살아 있는지 다시 본다(로그아웃·차단·비밀번호 변경) */
  token: string;
  checking?: boolean;
}

interface Conn {
  ws: WsConn;
  vsn: Vsn;
  channels: Map<string, Channel>;
  lastSeen: number;
  ip: string;
  opened: number;
  /** 한 번이라도 토큰으로 채널에 들어왔는가 */
  joined: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const emptyish = (v: unknown) => v === undefined || v === null || v === '';

export class RealtimeHub {
  private readonly conns = new Set<Conn>();
  private listener: pg.Client | null = null;
  private pending: ReturnType<typeof setTimeout> | null = null;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private nextBinding = 1;
  private stopped = false;
  private backoff = 500;

  constructor(private readonly dbUrl: string, private readonly auth: AuthService, private readonly log: LogSink) {}

  async start(): Promise<void> {
    await this.listen();
    this.timers.push(setInterval(() => this.sweep(), RT_LIMITS.tokenCheckMs));
    for (const t of this.timers) t.unref();
  }

  private async listen(): Promise<void> {
    const c = new pg.Client({ connectionString: this.dbUrl, application_name: 'folio-server-realtime' });
    c.on('notification', (n) => { if (n.channel === 'folio_change') this.signal(); });
    c.on('error', (e) => {
      this.log.warn('realtime.listen_error', { err: e.message });
      this.relisten(c);
    });
    c.on('end', () => this.relisten(c));
    await c.connect();
    await c.query('listen folio_change');
    this.listener = c;
    this.backoff = 500;
  }

  private relisten(c: pg.Client): void {
    if (this.stopped || this.listener !== c) return;
    this.listener = null;
    c.end().catch(() => {});
    this.scheduleListen();
  }

  private scheduleListen(): void {
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30_000);
    setTimeout(() => {
      if (this.stopped) return;
      this.listen().then(
        () => this.signal(), // 끊긴 사이 놓친 변경을 따라잡게 한 번 알린다
        (e: unknown) => {
          this.log.warn('realtime.listen_retry', { err: e instanceof Error ? e.message : String(e) });
          this.scheduleListen();
        },
      );
    }, wait).unref();
  }

  /** change_log 신호를 짧게 모아 한 번 보낸다 */
  signal(): void {
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = null;
      const commit = new Date().toISOString();
      for (const conn of this.conns) {
        for (const ch of conn.channels.values()) {
          this.send(conn, {
            join_ref: ch.joinRef, ref: null, topic: ch.topic, event: 'postgres_changes',
            payload: {
              ids: [ch.bindingId],
              data: { type: 'INSERT', schema: 'public', table: 'change_log', commit_timestamp: commit, record: {}, columns: [], errors: null },
            },
          });
        }
      }
    }, RT_LIMITS.coalesceMs);
  }

  get connectionCount(): number {
    return this.conns.size;
  }

  upgrade(req: IncomingMessage, socket: Duplex, url: URL): void {
    const key = req.headers['sec-websocket-key'];
    if (req.headers['sec-websocket-version'] !== '13' || typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
      socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    const ip = clientIp(req);
    let fromIp = 0;
    for (const c of this.conns) if (c.ip === ip) fromIp++;
    if (this.stopped || this.conns.size >= RT_LIMITS.maxConnections || fromIp >= RT_LIMITS.maxPerIp) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    const vsn: Vsn = url.searchParams.get('vsn') === '1.0.0' ? '1.0.0' : '2.0.0';
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${acceptKey(key)}\r\n\r\n`);
    const conn: Conn = { ws: null as unknown as WsConn, vsn, channels: new Map(), lastSeen: Date.now(), ip, opened: Date.now(), joined: false };
    conn.ws = new WsConn(socket, {
      onText: (t) => {
        conn.lastSeen = Date.now();
        this.onText(conn, t).catch((e: unknown) => {
          this.log.error('realtime.message_failed', { err: e instanceof Error ? e.message : String(e) });
        });
      },
      onClose: () => { this.conns.delete(conn); },
    }, RT_LIMITS.maxMessageBytes);
    this.conns.add(conn);
  }

  private decode(conn: Conn, text: string): Msg | null {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      return null;
    }
    if (conn.vsn === '2.0.0') {
      if (!Array.isArray(v) || v.length !== 5) return null;
      const [join_ref, ref, topic, event, payload] = v as unknown[];
      if (typeof topic !== 'string' || typeof event !== 'string') return null;
      return { join_ref: typeof join_ref === 'string' ? join_ref : null, ref: typeof ref === 'string' ? ref : null, topic, event, payload: isObj(payload) ? payload : {} };
    }
    if (!isObj(v) || typeof v.topic !== 'string' || typeof v.event !== 'string') return null;
    return { join_ref: typeof v.join_ref === 'string' ? v.join_ref : null, ref: typeof v.ref === 'string' ? v.ref : null, topic: v.topic, event: v.event, payload: isObj(v.payload) ? v.payload : {} };
  }

  private send(conn: Conn, m: Msg): void {
    if (!conn.ws.isOpen) return;
    // 느린 수신자: 보내기 대기열이 쌓이면 끊는다(다시 붙으면 따라잡는다)
    if (conn.ws.queued > 256) {
      conn.ws.close(1013, 'slow consumer');
      return;
    }
    conn.ws.sendText(conn.vsn === '2.0.0' ? JSON.stringify([m.join_ref, m.ref, m.topic, m.event, m.payload]) : JSON.stringify(m));
  }

  private reply(conn: Conn, m: Msg, status: 'ok' | 'error', response: Record<string, unknown>): void {
    this.send(conn, { join_ref: m.join_ref, ref: m.ref, topic: m.topic, event: 'phx_reply', payload: { status, response } });
  }

  /** 토큰을 세션까지 확인한다. 만료 시각(초)을 돌려준다 */
  private async checkToken(token: unknown): Promise<number | null> {
    if (typeof token !== 'string' || !token) return null;
    try {
      const { claims } = await this.auth.requireSession(token);
      return claims.exp;
    } catch (e) {
      if (e instanceof AuthError) return null;
      throw e;
    }
  }

  private async onText(conn: Conn, text: string): Promise<void> {
    const m = this.decode(conn, text);
    if (!m) {
      conn.ws.close(1003, 'bad message');
      return;
    }
    if (m.topic === 'phoenix') {
      if (m.event === 'heartbeat') this.reply(conn, m, 'ok', {});
      return;
    }
    switch (m.event) {
      case 'phx_join':
        return this.join(conn, m);
      case 'phx_leave': {
        conn.channels.delete(m.topic);
        this.reply(conn, m, 'ok', {});
        this.send(conn, { join_ref: m.join_ref, ref: m.join_ref, topic: m.topic, event: 'phx_close', payload: {} });
        return;
      }
      case 'access_token': {
        const ch = conn.channels.get(m.topic);
        if (!ch) return;
        const exp = await this.checkToken(m.payload.access_token);
        if (exp === null) return this.drop(conn, ch, 'Invalid token');
        ch.exp = exp;
        ch.token = String(m.payload.access_token);
        return;
      }
      default:
        // broadcast·presence 등은 받지 않는다
        if (m.ref) this.reply(conn, m, 'error', { reason: 'unsupported event' });
    }
  }

  private async join(conn: Conn, m: Msg): Promise<void> {
    if (!m.topic.startsWith('realtime:') || m.topic.length > 200) return this.reply(conn, m, 'error', { reason: 'Invalid topic' });
    const config = isObj(m.payload.config) ? m.payload.config : {};
    const pcs = Array.isArray(config.postgres_changes) ? config.postgres_changes : [];
    const only = pcs.length === 1 && isObj(pcs[0]) ? pcs[0] : null;
    if (
      !only || only.event !== 'INSERT' || only.schema !== 'public' || only.table !== 'change_log' || !emptyish(only.filter)
      || config.private === true
    ) {
      return this.reply(conn, m, 'error', { reason: 'Only INSERT public.change_log is supported' });
    }
    const exp = await this.checkToken(m.payload.access_token);
    if (exp === null) return this.reply(conn, m, 'error', { reason: 'Unauthorized' });
    if (!conn.channels.has(m.topic) && conn.channels.size >= RT_LIMITS.maxChannelsPerConn) {
      return this.reply(conn, m, 'error', { reason: 'Too many channels' });
    }
    const ch: Channel = { topic: m.topic, joinRef: m.join_ref, bindingId: this.nextBinding++, exp, token: String(m.payload.access_token) };
    conn.channels.set(m.topic, ch);
    conn.joined = true;
    // 클라이언트는 받은 바인딩을 자기 것과 그대로 비교한다(filter가 없으면 없게, ''이면 ''로)
    const echo: Record<string, unknown> = { id: ch.bindingId, event: 'INSERT', schema: 'public', table: 'change_log' };
    if ('filter' in only) echo.filter = only.filter;
    this.reply(conn, m, 'ok', { postgres_changes: [echo] });
  }

  /** 채널 오류: 클라이언트(Phoenix)가 다시 join한다 */
  private drop(conn: Conn, ch: Channel, reason: string): void {
    conn.channels.delete(ch.topic);
    this.send(conn, { join_ref: ch.joinRef, ref: ch.joinRef, topic: ch.topic, event: 'phx_error', payload: { reason } });
  }

  private sweep(): void {
    const now = Date.now();
    for (const conn of this.conns) {
      if (now - conn.lastSeen > RT_LIMITS.idleMs) {
        conn.ws.close(1000, 'idle');
        continue;
      }
      if (!conn.joined && now - conn.opened > RT_LIMITS.joinDeadlineMs) {
        conn.ws.close(1008, 'join timeout');
        continue;
      }
      for (const ch of [...conn.channels.values()]) {
        if (ch.exp * 1000 <= now) {
          this.drop(conn, ch, 'Token has expired');
          continue;
        }
        if (ch.checking) continue;
        ch.checking = true;
        this.checkToken(ch.token)
          .then((exp) => { if (exp === null && conn.channels.get(ch.topic) === ch) this.drop(conn, ch, 'Session ended'); })
          .catch((e: unknown) => this.log.warn('realtime.session_check_failed', { err: e instanceof Error ? e.message : String(e) }))
          .finally(() => { ch.checking = false; });
      }
    }
  }

  /** 모든 연결을 끊는다(재시작 안내). 클라이언트는 다시 붙는다 */
  disconnectAll(code = 1012, reason = 'service restart'): void {
    for (const conn of this.conns) conn.ws.close(code, reason);
    this.conns.clear();
  }

  async close(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    if (this.pending) clearTimeout(this.pending);
    for (const conn of this.conns) conn.ws.close(1001, 'server shutting down');
    this.conns.clear();
    const l = this.listener;
    this.listener = null;
    await l?.end().catch(() => {});
  }
}
