// 시험 도구: 임시 데이터 폴더에 실제 서버를 띄우고, 실제 HTTP·WebSocket으로 붙는다.
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import {
  HEADERS, ROUTES, SIGN_CONTEXT, buildPath, signInput, type DirectoryMember, type RouteName, type SignedBlob,
} from '@folio/messenger-protocol';
import { computeInputHash } from '@folio/messenger-protocol/node';
import { resolveConfig } from '../src/config';
import { startApp, type App } from '../src/app';
import { nullLogger } from '../src/util/logger';
import { FrameParser, OP, encodeFrame, closePayload } from '../src/realtime/wsframe';

export const AUD = 'folio-messenger:test';
export const PROXY_SECRET = 'test-proxy-secret-0123456789abcdef';

export const U = {
  admin: 'a0000000-0000-4000-8000-000000000001',
  editor: 'e0000000-0000-4000-8000-000000000002',
  viewer: 'b0000000-0000-4000-8000-000000000003',
  ai: 'c0000000-0000-4000-8000-000000000004',
  disabled: 'd0000000-0000-4000-8000-000000000005',
  editor2: 'e0000000-0000-4000-8000-000000000006',
} as const;

export function member(id: string, over: Partial<DirectoryMember> = {}): DirectoryMember {
  return {
    id, display_name: `user-${id.slice(0, 4)}`, role: 'editor', status: 'active', job: null, is_ai: false, temp_password: false,
    delegate_id: null, effective_role: null, chat_caps: [], ...over,
  };
}

export function defaultMembers(): DirectoryMember[] {
  return [
    member(U.admin, { display_name: '관리자', role: 'admin' }),
    member(U.editor, { display_name: '김기획', role: 'editor' }),
    member(U.viewer, { display_name: '이열람', role: 'viewer' }),
    member(U.ai, { display_name: '도우미', role: 'ai_drafter', is_ai: true, delegate_id: U.editor, effective_role: 'editor', chat_caps: ['chat.write'] }),
    member(U.disabled, { display_name: '퇴사자', role: 'editor', status: 'disabled' }),
    member(U.editor2, { display_name: '박개발', role: 'editor' }),
  ];
}

export class Signer {
  readonly priv: KeyObject;
  readonly pubRaw: string;
  constructor(readonly kid = 'k1') {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    this.priv = privateKey;
    this.pubRaw = (publicKey.export({ format: 'jwk' }) as { x: string }).x; // base64url raw 32바이트
  }
  blob(context: string, claims: unknown, kid = this.kid): SignedBlob {
    const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const sig = sign(null, Buffer.from(signInput(context, kid, payload), 'utf8'), this.priv).toString('base64url');
    return { kid, payload, sig };
  }
}

export interface Clock {
  now(): number;
  advance(ms: number): void;
}

export function fakeClock(start = Date.now()): Clock {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

export interface Res<T = Record<string, any>> {
  status: number;
  body: T;
  headers: Record<string, string | string[] | undefined>;
  raw: Buffer;
}

export class TestServer {
  app!: App;
  dir!: string;
  signer = new Signer();
  clock = fakeClock();
  members: DirectoryMember[] = defaultMembers();
  private dirSeq = 0;

  static async start(opts: { members?: DirectoryMember[]; config?: Record<string, unknown>; dir?: string } = {}): Promise<TestServer> {
    const s = new TestServer();
    if (opts.members) s.members = opts.members;
    await s.boot(opts.dir, opts.config);
    return s;
  }

  async boot(dir?: string, extra: Record<string, unknown> = {}): Promise<void> {
    this.dir = dir ?? mkdtempSync(join(tmpdir(), 'fm-test-'));
    writeFileSync(join(this.dir, 'proxy-secret'), PROXY_SECRET);
    const cfg = resolveConfig(
      {
        listen: { host: '127.0.0.1', port: 0 },
        data_dir: join(this.dir, 'data'),
        aud: AUD,
        ticket_public_keys: [{ kid: this.signer.kid, key: this.signer.pubRaw }],
        proxy_secret_file: join(this.dir, 'proxy-secret'),
        hourly_snapshot: false,
        log_console: false,
        limits: { disk_min_free_upload_bytes: 0, disk_min_free_write_bytes: 0 },
        ...extra,
      },
      this.dir,
    );
    this.app = await startApp(cfg, { clock: this.clock, logger: nullLogger, jobs: false, instanceLock: false });
  }

  async restart(): Promise<void> {
    await this.app.stop();
    await this.boot(this.dir);
  }

  async stop(remove = true): Promise<void> {
    await this.app.stop();
    if (remove) rmSync(this.dir, { recursive: true, force: true });
  }

  get port(): number {
    return this.app.port;
  }
  get ctx() {
    return this.app.ctx;
  }

  ticket(sub: string, over: Record<string, unknown> = {}): SignedBlob {
    const iat = Math.floor(this.clock.now() / 1000);
    return this.signer.blob(SIGN_CONTEXT.ticket, { sub, aud: AUD, iat, exp: iat + 60, jti: randomUUID(), ...over });
  }

  directory(members = this.members, issuedAt?: number): SignedBlob {
    this.dirSeq++;
    return this.signer.blob(SIGN_CONTEXT.directory, { aud: AUD, dir_issued_at: issuedAt ?? this.clock.now() + this.dirSeq, members });
  }

  async raw(method: string, path: string, opts: { headers?: Record<string, string>; body?: Buffer | string; secret?: string | null } = {}): Promise<Res> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.secret !== null) headers[HEADERS.proxySecret] = opts.secret ?? PROXY_SECRET;
    if (!(HEADERS.realIp in headers)) headers[HEADERS.realIp] = '203.0.113.10';
    const body = typeof opts.body === 'string' ? Buffer.from(opts.body) : opts.body;
    if (body) headers['content-length'] = String(body.length);
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: this.port, method, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let parsed: any = null;
          try {
            parsed = JSON.parse(raw.toString('utf8'));
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed, headers: res.headers, raw });
        });
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }

  /** 경로 표로 부른다. 쓰기면 요청 ID와 입력 해시를 붙인다 */
  async call(name: RouteName, opts: { token?: string; params?: Record<string, string | number>; query?: Record<string, string>; body?: unknown; requestId?: string; hashBody?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
    const route = ROUTES[name];
    const qs = opts.query ? '?' + new URLSearchParams(opts.query).toString() : '';
    const path = buildPath(route.path, opts.params ?? {}) + qs;
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['content-type'] = 'application/json';
    }
    if (route.write) {
      headers[HEADERS.requestId] = opts.requestId ?? randomUUID();
      headers[HEADERS.inputHash] = computeInputHash(route.op, { params: opts.params ?? {}, query: opts.query ?? {}, body: opts.hashBody ?? opts.body });
    }
    return this.raw(route.method, path, { headers, body });
  }

  async login(userId: string, client: { kind: 'app' | 'cli' | 'mcp'; version: string; agent?: string | null } = { kind: 'app', version: '0.6.0' }, members?: DirectoryMember[]): Promise<{ token: string; res: Res }> {
    const res = await this.call('authTicket', { body: { ticket: this.ticket(userId), directory: this.directory(members), client } });
    if (res.status !== 200) throw new Error(`login ${userId} → ${res.status} ${JSON.stringify(res.body)}`);
    return { token: res.body.session_token as string, res };
  }

  async upload(token: string, data: Buffer, name: string, contentType: string, opts: { requestId?: string; sha?: string; size?: number } = {}): Promise<Res> {
    const { createHash } = await import('node:crypto');
    const sha = opts.sha ?? createHash('sha256').update(data).digest('hex');
    const h = { name, content_type: contentType, size: opts.size ?? data.length, sha256: sha };
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      'content-type': contentType,
      [HEADERS.fileName]: encodeURIComponent(name),
      [HEADERS.fileSha256]: sha,
      [HEADERS.requestId]: opts.requestId ?? randomUUID(),
      [HEADERS.inputHash]: computeInputHash('files.upload', { params: {}, query: {}, body: h }),
    };
    return this.raw('POST', '/v1/files', { headers, body: data });
  }
}

/** 시험용 WebSocket 클라이언트(마스크한 프레임, 사용자 헤더) */
export class WsClient {
  frames: any[] = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: (() => void)[] = [];
  private socket!: Socket;

  static connect(port: number, opts: { headers?: Record<string, string>; secret?: string | null; ip?: string } = {}): Promise<WsClient> {
    const c = new WsClient();
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from(randomUUID().slice(0, 16)).toString('base64'),
        [HEADERS.realIp]: opts.ip ?? '203.0.113.20',
        ...(opts.headers ?? {}),
      };
      if (opts.secret !== null) headers[HEADERS.proxySecret] = opts.secret ?? PROXY_SECRET;
      const req = httpRequest({ host: '127.0.0.1', port, path: '/v1/ws', headers });
      req.on('upgrade', (_res, socket: Socket, head: Buffer) => {
        c.socket = socket;
        const parser = new FrameParser(
          {
            onText: (t) => {
              c.frames.push(JSON.parse(t));
              c.wake();
            },
            onClose: (code, reason) => {
              c.closed = { code, reason };
              c.wake();
              socket.end();
            },
            onError: (code, reason) => {
              c.closed = { code, reason };
              c.wake();
            },
          },
          10 * 1024 * 1024,
          false,
        );
        if (head.length) parser.push(head);
        socket.on('data', (d: Buffer) => parser.push(d));
        socket.on('close', () => {
          if (!c.closed) c.closed = { code: 1006, reason: 'closed' };
          c.wake();
        });
        resolve(c);
      });
      req.on('response', (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (d: Buffer) => chunks.push(d));
        res.on('end', () => reject(Object.assign(new Error(`upgrade refused ${res.statusCode}`), { status: res.statusCode, body: Buffer.concat(chunks).toString() })));
      });
      req.on('error', reject);
      req.end();
    });
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f());
  }

  send(obj: unknown): void {
    this.socket.write(encodeFrame(OP.TEXT, Buffer.from(JSON.stringify(obj)), true));
  }
  sendRaw(op: number, payload: Buffer): void {
    this.socket.write(encodeFrame(op, payload, true));
  }

  hello(token: string, resume: { epoch: string; last_event_id: number } | null = null, kind: 'app' | 'cli' | 'mcp' = 'app'): void {
    this.send({ t: 'hello', v: 1, token, resume, client: { kind, version: '0.6.0' } });
  }

  async waitFor<T = any>(pred: (f: any) => boolean, timeoutMs = 3000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const f = this.frames.find(pred);
      if (f) return f;
      if (this.closed) throw new Error(`closed ${this.closed.code} ${this.closed.reason} before frame`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timeout; frames: ${JSON.stringify(this.frames.map((x) => x.t))}`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  async waitClose(timeoutMs = 4000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('no close');
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
    return this.closed;
  }

  events(): any[] {
    return this.frames.filter((f) => typeof f.id === 'number');
  }

  /** 잠깐 기다려 더 온 프레임이 없는지 볼 때 */
  async settle(ms = 150): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
  }

  close(): void {
    if (!this.closed) {
      try {
        this.socket.write(encodeFrame(OP.CLOSE, closePayload(1000, 'bye'), true));
      } catch {
        /* 이미 닫힘 */
      }
    }
    this.socket?.destroy();
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
