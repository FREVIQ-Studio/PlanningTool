// HTTP 서버 (설계 4.5, 7.1, 7.2, 7.6, 11.1, 11.3). 127.0.0.1에서만 듣고 Caddy 뒤에 있다.
//  - 프록시 비밀 헤더가 맞는 요청만 받는다. 맞을 때만 X-Real-IP를 믿는다. X-Forwarded-For는 읽지 않는다.
//  - Origin 헤더가 있는 요청은 거부한다(브라우저 요청 차단). CORS 헤더를 내지 않는다. 쿠키를 쓰지 않는다.
//  - 인증 전 경로(/healthz, /v1/meta, /v1/auth/ticket, WebSocket 첫 프레임)는 본문 16KB, IP별 분당 300건(차단 없음).
//  - 인증 실패(서명 오류, 없는 토큰, 없는 경로)만 IP 차단: 10분 20건 → 15분.
import { createReadStream, existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import {
  ClientInfo, FileUploadHeaders, HEADERS, RequestId, ROUTES, WS_PATH, type RouteDef, type RouteName,
} from '@folio/messenger-protocol';
import { computeInputHash, fileIdFromRequestId } from '@folio/messenger-protocol/node';
import type { Actor, AppContext } from '../context';
import { authorize, authorizeRoute, fileFor } from '../authz';
import { authenticate, login, reverify, revokeSession } from '../auth/sessions';
import { auditBlocked, diskFree, preflight, receive, storagePath } from '../services/files';
import { fileView, type FileRow } from '../services/views';
import { ApiError, E } from '../util/errors';
import { compareVersion, safeEqual } from '../util/misc';
import { HANDLERS, assertPolicies, type Call, type WriteHandler } from './routes';
import type { Hub } from '../realtime/hub';
import { handleVoiceWebhook, VOICE_WEBHOOK_PATH } from '../services/voice';
import { parseFeatures } from '../services/voiceChat';

interface Compiled {
  name: RouteName;
  route: RouteDef;
  re: RegExp;
  keys: string[];
}

function compile(): Compiled[] {
  return (Object.entries(ROUTES) as [RouteName, RouteDef][]).map(([name, route]) => {
    const keys: string[] = [];
    const re = new RegExp(
      '^' + route.path.replace(/[.*+?^${}()|[\]\\]/g, (c) => (c === '{' || c === '}' ? c : '\\' + c)).replace(/\{(\w+)\}/g, (_, k: string) => {
        keys.push(k);
        return '([^/]+)';
      }) + '$',
    );
    return { name, route, re, keys };
  });
}

function zodIssues(e: z.ZodError, prefix: string) {
  return e.issues.map((i) => ({ path: [prefix, ...i.path.map(String)].filter(Boolean).join('.'), message: i.message }));
}

function parse<T>(schema: z.ZodType<T>, v: unknown, prefix: string): T {
  const r = schema.safeParse(v);
  if (!r.success) throw E.validation(zodIssues(r.error, prefix));
  return r.data;
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] ?? 0);
    if (len > limit) {
      req.resume();
      return reject(E.invalid('body_too_large', '요청 본문이 너무 큽니다.'));
    }
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        req.pause();
        reject(E.invalid('body_too_large', '요청 본문이 너무 큽니다.'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  if (!h) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1]! : null;
}

export interface HttpServer {
  server: Server;
  listen(): Promise<{ port: number }>;
  close(): Promise<void>;
}

export function createHttpServer(ctx: AppContext, hub: Hub): HttpServer {
  assertPolicies();
  const compiled = compile();

  /** 프록시 비밀·Origin·IP. 실패하면 ApiError */
  function gate(req: IncomingMessage): string {
    const secret = ctx.config.proxySecret;
    if (secret !== null) {
      const got = req.headers[HEADERS.proxySecret];
      if (typeof got !== 'string' || !safeEqual(got, secret)) throw E.forbidden('proxy_secret', '허용되지 않은 접속입니다.');
    }
    if (req.headers.origin !== undefined) throw E.forbidden('origin_forbidden', '브라우저에서 온 요청은 받지 않습니다.');
    const real = req.headers[HEADERS.realIp];
    const ip = secret !== null && typeof real === 'string' && real.length <= 64 ? real : (req.socket.remoteAddress ?? 'unknown');
    const until = ctx.limiter.authFail.blockedUntil(ip);
    if (until !== null) throw new ApiError('PT403', 'ip_blocked', '인증 실패가 많아 잠시 막혔습니다.', { retry_at: new Date(until).toISOString() });
    return ip;
  }

  function writeGuards(actor: Actor): void {
    const s = actor.session;
    const min = s.kind === 'app' ? ctx.config.min_client_version.app : ctx.config.min_client_version.pt;
    if (s.client_version && compareVersion(s.client_version, min) < 0) {
      throw E.forbidden('read_only_client', '클라이언트 버전이 낮아 읽기만 할 수 있습니다. 업데이트하세요.', { min_version: min });
    }
    if (diskFree(ctx) < ctx.config.limits.disk_min_free_write_bytes) throw E.storage('disk_low', '서버 디스크 공간이 부족해 쓸 수 없습니다.');
  }

  function idemHeaders(req: IncomingMessage): { requestId: string; inputHash: string } {
    const requestId = req.headers[HEADERS.requestId];
    const inputHash = req.headers[HEADERS.inputHash];
    const issues: { path: string; message: string }[] = [];
    if (typeof requestId !== 'string' || !RequestId.safeParse(requestId).success) issues.push({ path: HEADERS.requestId, message: 'UUID가 필요합니다.' });
    if (typeof inputHash !== 'string' || !/^[0-9a-f]{64}$/.test(inputHash)) issues.push({ path: HEADERS.inputHash, message: 'sha256 hex가 필요합니다.' });
    if (issues.length) throw E.validation(issues);
    return { requestId: (requestId as string).toLowerCase(), inputHash: inputHash as string };
  }

  /** 멱등 쓰기 (설계 7.6): receipts에 (user, request_id)를 넣고 같은 트랜잭션에서 처리한다 */
  function runWrite(name: RouteName, route: RouteDef, h: WriteHandler, call: Call, hash: string): Record<string, unknown> {
    const { db } = ctx;
    return db.tx(() => {
      const r = db.get<{ op: string; input_hash: string; state: string; result_id: string | null }>(
        'select op, input_hash, state, result_id from receipts where user_id = ? and request_id = ?', call.actor.id, call.requestId!);
      if (r) {
        if (r.op !== route.op || r.input_hash !== hash) throw E.conflict('request_id_reused', '요청 ID가 다른 요청에 쓰였습니다.');
        if (r.state !== 'done') throw E.conflict('in_progress', '같은 요청을 아직 처리하고 있습니다. 잠시 뒤 다시 시도하세요.');
        return { ...h.replay(call, r.result_id ?? ''), duplicate: true };
      }
      db.run('insert into receipts (user_id, request_id, op, input_hash, state, created_at) values (?, ?, ?, ?, ?, ?)',
        call.actor.id, call.requestId!, route.op, hash, 'in_progress', ctx.clock.now());
      const out = h.write(call);
      db.run("update receipts set state = 'done', result_kind = ?, result_id = ? where user_id = ? and request_id = ?", name, out.ref, call.actor.id, call.requestId!);
      return { ...out.result, duplicate: false };
    });
  }

  async function upload(req: IncomingMessage, res: ServerResponse, actor: Actor, route: RouteDef): Promise<void> {
    writeGuards(actor);
    const { requestId, inputHash } = idemHeaders(req);
    let name: string;
    try {
      name = decodeURIComponent(String(req.headers[HEADERS.fileName] ?? ''));
    } catch {
      throw E.validation([{ path: HEADERS.fileName, message: 'URI 인코딩이 올바르지 않습니다.' }]);
    }
    const rawHeaders = {
      name,
      content_type: String(req.headers['content-type'] ?? ''),
      size: Number(req.headers['content-length'] ?? NaN),
      sha256: String(req.headers[HEADERS.fileSha256] ?? '').toLowerCase(),
    };
    if (Number.isFinite(rawHeaders.size) && rawHeaders.size > 25 * 1024 * 1024) {
      req.resume();
      throw E.invalid('file_too_large', '파일은 25MB까지입니다.');
    }
    const h = parse(FileUploadHeaders, rawHeaders, 'headers');
    const hash = computeInputHash(route.op, { params: {}, query: {}, body: h });
    if (hash !== inputHash) throw E.validation([{ path: HEADERS.inputHash, message: '입력 해시가 맞지 않습니다.' }]);
    const fileId = fileIdFromRequestId(requestId);
    const { db } = ctx;
    // 같은 요청 ID: 완료면 그 파일, 진행 중이면 409, 다르면 409
    const prior = db.get<{ op: string; input_hash: string; state: string }>('select op, input_hash, state from receipts where user_id = ? and request_id = ?', actor.id, requestId);
    if (prior) {
      req.resume();
      if (prior.op !== route.op || prior.input_hash !== hash) throw E.conflict('request_id_reused', '요청 ID가 다른 요청에 쓰였습니다.');
      if (prior.state !== 'done') throw E.conflict('in_progress', '같은 업로드를 아직 처리하고 있습니다.');
      const f = db.get<FileRow>('select * from files where id = ?', fileId);
      if (!f || f.status !== 'ready' || f.sha256 !== h.sha256) throw E.conflict('request_id_reused', '앞선 업로드와 내용이 다릅니다.');
      return sendJson(res, 200, { file: fileView(f), duplicate: true });
    }
    const checked = (() => {
      try {
        return preflight(ctx, actor, h, (level) => authorize(actor, 'file.upload_over_caution', { usageLevel: level }));
      } catch (e) {
        if (e instanceof ApiError && e.reason === 'file_type_blocked') db.tx(() => auditBlocked(ctx, actor, 'extension', null));
        throw e;
      }
    })();
    const inflight = ctx.limiter.uploadsInFlight.get(actor.id) ?? 0;
    if (inflight >= 2) throw E.rate(ctx.clock.now() + 5000, 'upload_concurrency', '동시 업로드는 2개까지입니다.');
    db.tx(() => db.run('insert into receipts (user_id, request_id, op, input_hash, state, created_at) values (?, ?, ?, ?, ?, ?)',
      actor.id, requestId, route.op, hash, 'in_progress', ctx.clock.now()));
    ctx.limiter.uploadsInFlight.set(actor.id, inflight + 1);
    try {
      const got = await receive(ctx, req, h, checked.ext);
      const file = db.tx(() => {
        db.run(
          `insert into files (id, uploaded_by, name, content_type, size, sha256, width, height, status, created_at)
           values (?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
          fileId, actor.id, checked.name, got.content_type, got.size, got.sha256, got.width, got.height, ctx.clock.now(),
        );
        db.run("update receipts set state = 'done', result_kind = 'fileUpload', result_id = ? where user_id = ? and request_id = ?", fileId, actor.id, requestId);
        return db.get<FileRow>('select * from files where id = ?', fileId)!;
      });
      sendJson(res, 200, { file: fileView(file), duplicate: false });
    } catch (e) {
      db.tx(() => {
        db.run('delete from receipts where user_id = ? and request_id = ?', actor.id, requestId);
        if (e instanceof ApiError && (e.reason === 'file_type_blocked' || e.reason === 'file_type_mismatch')) auditBlocked(ctx, actor, e.reason, null);
      });
      throw e;
    } finally {
      const n = (ctx.limiter.uploadsInFlight.get(actor.id) ?? 1) - 1;
      if (n <= 0) ctx.limiter.uploadsInFlight.delete(actor.id);
      else ctx.limiter.uploadsInFlight.set(actor.id, n);
    }
  }

  function download(res: ServerResponse, actor: Actor, fileId: string): void {
    const f = fileFor(ctx.db, actor, fileId.toLowerCase());
    const p = storagePath(ctx.config.paths.files, f.sha256);
    if (f.status !== 'ready' || !existsSync(p)) {
      // 뒤늦은 탐지: 저장소에서 사라졌으면 차단으로 바꾼다(설계 11.4, R18)
      if (f.status === 'ready') {
        ctx.db.tx(() => {
          ctx.db.run("update files set status = 'blocked' where sha256 = ?", f.sha256);
          ctx.db.run('insert into audit_log (actor, action, target, reason, route, created_at) values (null, ?, ?, ?, ?, ?)',
            'file.blocked_late', f.sha256, 'missing_on_disk', 'files.get', ctx.clock.now());
        });
      }
      throw new ApiError('PT404', 'not_found', '차단되었거나 없는 파일입니다.', { blocked: true });
    }
    const encoded = encodeURIComponent(f.name).replace(/['()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    res.writeHead(200, {
      'content-type': f.content_type,
      'content-length': f.size,
      'content-disposition': `attachment; filename="file"; filename*=UTF-8''${encoded}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, max-age=31536000, immutable',
    });
    createReadStream(p).pipe(res);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<{ status: number; code?: string; user?: string; op?: string }> {
    let ip = 'unknown';
    let actor: Actor | null = null;
    let op: string | undefined;
    try {
      // LiveKit 웹훅: 같은 PC의 LiveKit이 Caddy를 거치지 않고 보낸다. 프록시 비밀 대신 LiveKit 서명(본문 해시 포함)으로 확인한다
      if (req.url === VOICE_WEBHOOK_PATH && req.method === 'POST' && ctx.config.voice) {
        const raw = await readBody(req, 64 * 1024);
        const ok = handleVoiceWebhook(ctx, typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined, raw);
        sendJson(res, ok ? 200 : 401, ok ? { ok: true } : { code: 'PT401', message: '서명이 맞지 않습니다.', details: { reason: 'session_missing' } });
        return { status: ok ? 200 : 401, op: 'voice.webhook' };
      }
      ip = gate(req);
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = (req.method ?? 'GET').toUpperCase();
      let match: { c: Compiled; m: RegExpExecArray } | null = null;
      for (const c of compiled) {
        if (c.route.method !== method) continue;
        const m = c.re.exec(url.pathname);
        if (m) {
          match = { c, m };
          break;
        }
      }
      if (!match) {
        req.resume();
        throw new ApiError('PT404', 'not_found', '없는 경로입니다.', {}, true);
      }
      const { c, m } = match;
      const route = c.route;
      op = route.op;
      const handler = HANDLERS[c.name];
      const rawParams: Record<string, string> = {};
      try {
        c.keys.forEach((k, i) => (rawParams[k] = decodeURIComponent(m[i + 1]!)));
      } catch {
        throw E.validation([{ path: 'params', message: '경로 인자를 읽을 수 없습니다.' }]);
      }

      if (route.auth === 'none') {
        const retry = ctx.limiter.preAuth.hit(ip);
        if (retry !== null) {
          req.resume();
          throw E.rate(retry);
        }
      }

      // 인증 경로(세션 없이 / 기한 밖에서도)
      if (c.name === 'authTicket') {
        const raw = await readBody(req, ctx.config.limits.unauth_body_bytes);
        const body = parse(ROUTES.authTicket.body as z.ZodType<{ ticket: unknown; directory: unknown; client: z.infer<typeof ClientInfo> }>, jsonOf(raw), 'body');
        const out = login(ctx, body);
        actor = null;
        sendJson(res, 200, out);
        return { status: 200, user: out.user.id, op };
      }
      if (route.auth === 'none') {
        req.resume();
        sendJson(res, 200, (handler as { run(c: Call): unknown }).run({ ctx, actor: null as unknown as Actor, params: {}, query: {}, body: {}, requestId: null }));
        return { status: 200, op };
      }

      const allowPast = c.name === 'authReverify' || c.name === 'authLogout';
      actor = authenticate(ctx, bearer(req), { allowPastDeadline: allowPast });
      actor.clientFeatures = parseFeatures(req.headers[HEADERS.clientFeatures]);
      authorizeRoute(actor, route);

      if (c.name === 'authReverify') {
        const raw = await readBody(req, ctx.config.limits.authed_json_body_bytes);
        const body = parse(ROUTES.authReverify.body as z.ZodType<{ ticket: unknown; directory: unknown }>, jsonOf(raw), 'body');
        sendJson(res, 200, reverify(ctx, actor, body));
        return { status: 200, user: actor.id, op };
      }
      if (c.name === 'authLogout') {
        req.resume();
        ctx.db.tx(() => revokeSession(ctx, actor!.session.id, 'logout'));
        sendJson(res, 200, { ok: true });
        return { status: 200, user: actor.id, op };
      }
      if (c.name === 'fileUpload') {
        await upload(req, res, actor, route);
        return { status: 200, user: actor.id, op };
      }
      const params = parse(route.params as z.ZodType<Record<string, unknown>>, rawParams, 'params');
      if (c.name === 'fileGet') {
        req.resume();
        download(res, actor, String(params.file_id));
        return { status: 200, user: actor.id, op };
      }
      const rawQuery = Object.fromEntries(url.searchParams.entries());
      const query = parse(route.query as z.ZodType<Record<string, unknown>>, rawQuery, 'query');
      let rawBody: unknown;
      if (route.write || method !== 'GET') {
        const buf = await readBody(req, ctx.config.limits.authed_json_body_bytes);
        rawBody = buf.length ? jsonOf(buf) : undefined;
      } else {
        req.resume();
      }
      const body = parse(route.body as z.ZodType<Record<string, unknown>>, rawBody ?? {}, 'body');
      const call: Call = { ctx, actor, params, query, body, requestId: null };
      if (handler.kind === 'write') {
        writeGuards(actor);
        const { requestId, inputHash } = idemHeaders(req);
        const hash = computeInputHash(route.op, { params, query: Object.keys(rawQuery).length ? rawQuery : {}, body: rawBody });
        if (hash !== inputHash) throw E.validation([{ path: HEADERS.inputHash, message: '입력 해시가 맞지 않습니다.' }]);
        call.requestId = requestId;
        sendJson(res, 200, runWrite(c.name, route, handler, call, hash));
        return { status: 200, user: actor.id, op };
      }
      if (handler.kind !== 'read') throw E.internal();
      sendJson(res, 200, handler.run(call));
      return { status: 200, user: actor.id, op };
    } catch (e) {
      let err: ApiError;
      if (e instanceof ApiError) err = e;
      else {
        ctx.log.error('request.exception', { op, err: e instanceof Error ? `${e.name}: ${e.message}` : 'unknown' });
        err = E.internal();
      }
      if (err.authFailure) ctx.limiter.authFail.fail(ip);
      if (err.status >= 500) ctx.errors.push(ctx.clock.now());
      if (!res.headersSent) sendJson(res, err.status, err.body());
      else res.destroy();
      if (!req.complete) req.resume();
      return { status: err.status, code: String(err.reason), user: actor?.id, op };
    }
  }

  function jsonOf(buf: Buffer): unknown {
    try {
      return JSON.parse(buf.toString('utf8'));
    } catch {
      throw E.validation([{ path: 'body', message: 'JSON이 아닙니다.' }]);
    }
  }

  const server = createServer({ requestTimeout: 120_000, headersTimeout: 15_000, keepAliveTimeout: 65_000 }, (req, res) => {
    const t0 = performance.now();
    const rid = typeof req.headers[HEADERS.requestId] === 'string' ? String(req.headers[HEADERS.requestId]).slice(0, 64) : undefined;
    handle(req, res).then((r) => {
      // 경로 이름(op)만 남긴다. 주소의 질의 문자열(검색어 등)은 남기지 않는다
      ctx.log.info('http', { op: r.op ?? 'unknown', method: req.method, status: r.status, ms: Math.round(performance.now() - t0), user: r.user, rid, code: r.code });
    });
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    let ip = 'unknown';
    try {
      ip = gate(req);
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== WS_PATH || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
        throw new ApiError('PT404', 'not_found', '없는 경로입니다.', {}, true);
      }
      const retry = ctx.limiter.preAuth.hit(ip);
      if (retry !== null) throw E.rate(retry);
      hub.upgrade(req, socket, ip);
    } catch (e) {
      const err = e instanceof ApiError ? e : E.internal();
      if (err.authFailure) ctx.limiter.authFail.fail(ip);
      const body = JSON.stringify(err.body());
      socket.end(`HTTP/1.1 ${err.status} Error\r\ncontent-type: application/json; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
    }
  });
  server.on('clientError', (_e, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n');
  });

  return {
    server,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(ctx.config.listen.port, ctx.config.listen.host, () => {
          const a = server.address();
          resolve({ port: typeof a === 'object' && a ? a.port : ctx.config.listen.port });
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
