// FolioServer HTTP (docs/design/folio-server-design.md 4.1). 127.0.0.1에서만 듣고 Caddy 뒤에 있다.
// - OPTIONS(사전 요청)와 /healthz 말고는 apikey(헤더 또는 ?apikey=)가 공개 키와 같아야 한다.
// - /rest/v1/* 는 PostgREST로 그대로 흘려 보낸다(JWT 검사와 RLS는 PostgREST·DB가 한다).
// - /auth/v1/* 는 이 서버가 답한다(auth/routes.ts).
// - 다른 경로(storage, functions, realtime)는 다음 PR에서 붙인다. 지금은 404.
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

export type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;

export interface LogSink {
  info(msg: string, f?: Record<string, unknown>): void;
  warn(msg: string, f?: Record<string, unknown>): void;
  error(msg: string, f?: Record<string, unknown>): void;
}
export const nullLog: LogSink = { info() {}, warn() {}, error() {} };

export interface HttpOptions {
  host: string;
  port: number;
  anonKey: string;
  postgrestUrl: string;
  corsOrigins: string[];
  /** 접두어(/auth/v1 등) → 처리기. /rest/v1은 프록시가 맡는다 */
  routes: Record<string, Handler>;
  /** WebSocket 업그레이드 경로(정확히 같은 경로) → 처리기. apikey·Origin 검사 뒤에 부른다 */
  upgrades?: Record<string, (req: IncomingMessage, socket: Duplex, url: URL) => void>;
  log?: LogSink;
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

export function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const s = JSON.stringify(body);
  res.writeHead(status, { ...JSON_HEADERS, ...extra, 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

export class BodyTooLarge extends Error {}

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > limit) {
      req.resume();
      reject(new BodyTooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        req.removeAllListeners('data');
        req.resume();
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const b = await readBody(req, limit);
  if (!b.length) return {};
  const v = JSON.parse(b.toString('utf8')) as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new SyntaxError('object expected');
  return v as Record<string, unknown>;
}

/** Caddy가 X-Forwarded-For를 새로 쓴다(신뢰 프록시 없음). 그 첫 값, 없으면 소켓 주소 */
export function clientIp(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || '';
}

export function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  if (!h) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1]! : null;
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host']);

function corsHeaders(req: IncomingMessage, origins: string[]): Record<string, string> {
  const o = req.headers.origin;
  if (!o || !origins.includes(o)) return {};
  return {
    'access-control-allow-origin': o,
    vary: 'Origin',
    'access-control-expose-headers': 'content-range, content-location, content-profile, preference-applied, location, x-total-count',
  };
}

export function startHttp(o: HttpOptions): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const log = o.log ?? nullLog;
  const upstream = new URL(o.postgrestUrl);
  const prefixes = Object.keys(o.routes).sort((a, b) => b.length - a.length);

  const proxyRest = (req: IncomingMessage, res: ServerResponse, url: URL, cors: Record<string, string>) => {
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !HOP.has(k) && k !== 'apikey' && k !== 'origin') headers[k] = v;
    url.searchParams.delete('apikey');
    const path = url.pathname.slice('/rest/v1'.length) || '/';
    const up = httpRequest(
      { host: upstream.hostname, port: upstream.port || 80, method: req.method, path: path + (url.search ? url.search : ''), headers },
      (pr) => {
        const out: Record<string, string | string[]> = { ...cors };
        for (const [k, v] of Object.entries(pr.headers)) if (v !== undefined && !HOP.has(k)) out[k] = v;
        res.writeHead(pr.statusCode ?? 502, out);
        pr.pipe(res);
      },
    );
    up.on('error', (e) => {
      log.error('postgrest unreachable', { err: e.message });
      if (!res.headersSent) sendJson(res, 503, { message: 'Database API unavailable' }, cors);
      else res.destroy();
    });
    req.pipe(up);
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://folio.local');
    const cors = corsHeaders(req, o.corsOrigins);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        ...(cors['access-control-allow-origin']
          ? {
              'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS',
              'access-control-allow-headers': String(req.headers['access-control-request-headers'] ?? 'authorization, apikey, content-type, x-client-info'),
              'access-control-max-age': '600',
            }
          : {}),
      });
      res.end();
      return;
    }
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
    const key = (req.headers.apikey as string | undefined) ?? url.searchParams.get('apikey') ?? '';
    if (!sameText(key, o.anonKey)) return sendJson(res, 401, { message: 'Invalid API key', hint: 'Double check your apikey.' }, cors);

    if (url.pathname === '/rest/v1' || url.pathname.startsWith('/rest/v1/')) return proxyRest(req, res, url, cors);
    const p = prefixes.find((x) => url.pathname === x || url.pathname.startsWith(x + '/'));
    if (!p) return sendJson(res, 404, { message: 'Not found' }, cors);
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    o.routes[p]!(req, res, url).catch((e: unknown) => {
      log.error('handler failed', { path: p, err: e instanceof Error ? e.message : String(e) });
      if (!res.headersSent) sendJson(res, 500, { code: 500, error_code: 'unexpected_failure', msg: 'Unexpected failure' });
      else res.destroy();
    });
  });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    const deny = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    socket.on('error', () => socket.destroy());
    try {
      const url = new URL(req.url ?? '/', 'http://folio.local');
      const h = o.upgrades?.[url.pathname];
      if (!h || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return deny('404 Not Found');
      if (!sameText(url.searchParams.get('apikey') ?? (req.headers.apikey as string | undefined) ?? '', o.anonKey)) return deny('401 Unauthorized');
      // 브라우저(WebView)에서 온 연결은 허용 Origin만
      const origin = req.headers.origin;
      if (origin && !o.corsOrigins.includes(origin)) return deny('403 Forbidden');
      h(req, socket, url);
    } catch (e) {
      log.error('upgrade failed', { err: e instanceof Error ? e.message : String(e) });
      deny('500 Internal Server Error');
    }
  });
  server.on('clientError', (_e, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n');
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => {
      server.off('error', reject);
      resolve({
        server,
        port: (server.address() as AddressInfo).port,
        close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
      });
    });
  });
}
