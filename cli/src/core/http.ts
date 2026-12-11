// 공용 HTTP: 원본 고정, 리디렉션 거부, 시간 제한, 전송량 집계
// 서버 PC의 Folio 서버(docs/design/folio-server-design.md 4.7)는 사설 CA를 쓴다. 그런 프로필은 연결 정보
// (endpoint.json: 주소 1~2개, 루트 인증서)를 등록하고, 여기서 node:https로 그 루트만 믿고 보낸다.
// 둘째 주소(같은 망 주소)로 붙을 때도 인증서 이름과 Host는 첫 주소 것으로 둔다(앱 Rust 중계와 같은 규칙).
import { request as httpsRequest } from 'node:https';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { PtError } from './errors';
import { egress } from './usage';

export interface HttpResult { status: number; text: string; headers: Headers }
export interface BytesResult { status: number; body: Uint8Array; headers: Headers }
type Init = RequestInit & { timeoutMs?: number; write?: boolean };

/** 서버 연결 정보(공개 값). messenger/protocol의 MessengerEndpoint와 같은 모양 */
export interface ServerEndpoint {
  urls: string[];
  tls: { mode: 'pinned'; ca_pem: string[] } | { mode: 'public' };
}

const endpoints = new Map<string, ServerEndpoint>();

/** 이 원본으로 가는 요청은 등록한 연결 정보(고정 CA·같은 망 주소)로 보낸다 */
export function registerEndpoint(origin: string, ep: ServerEndpoint): void {
  endpoints.set(new URL(origin).origin, ep);
}

export function endpointFor(origin: string): ServerEndpoint | undefined {
  return endpoints.get(origin);
}

function target(origin: string, path: string): URL {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new PtError('USAGE', '허용되지 않은 주소입니다.');
  return url;
}

function networkError(e: unknown, write?: boolean): PtError {
  if (e instanceof PtError) return e;
  const timeout = (e as Error)?.name === 'TimeoutError' || (e as NodeJS.ErrnoException)?.code === 'ETIMEDOUT';
  return new PtError('NETWORK', timeout ? '서버 응답이 시간 안에 오지 않았습니다.' : '서버에 연결할 수 없습니다. 네트워크를 확인하세요.', {
    outcome: write ? 'unknown' : 'not_applied',
  });
}

async function viaFetch(url: URL, init: Init): Promise<BytesResult> {
  const signal = AbortSignal.timeout(init.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal });
  } catch (e) {
    throw networkError(e, init.write);
  }
  const body = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, body, headers: res.headers };
}

const CONNECT_ERRORS = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN']);
const TLS_ERROR = /CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|HOSTNAME|IP: .* is not in the cert/i;
class SendError extends Error {
  constructor(readonly code: string, readonly tls: boolean, readonly responded: boolean) { super(code); }
}

function bodyBytes(body: RequestInit['body']): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new PtError('INTERNAL', '지원하지 않는 요청 본문입니다.');
}

function headerList(h: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(h ?? {}).forEach((v, k) => { out[k] = v; });
  return out;
}

/** 한 주소로 한 번(base: 붙을 주소, primary: 인증서 이름·Host) */
function sendOnce(base: URL, primary: URL, url: URL, ep: ServerEndpoint, init: Init, body: Buffer | undefined): Promise<BytesResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (e: Error) => { if (!settled) { settled = true; reject(e); } };
    const headers = headerList(init.headers);
    headers.host = primary.host;
    if (body) headers['content-length'] = String(body.length);
    const req = httpsRequest({
      protocol: 'https:',
      hostname: base.hostname.replace(/^\[|\]$/g, ''),
      port: base.port || 443,
      path: `${url.pathname}${url.search}`,
      method: init.method ?? 'GET',
      headers,
      ...(ep.tls.mode === 'pinned' ? { ca: ep.tls.ca_pem } : {}),
      // 같은 망 주소로 붙어도 인증서는 첫 주소 이름으로 검사한다
      checkServerIdentity: (_host: string, cert: PeerCertificate) => checkServerIdentity(primary.hostname.replace(/^\[|\]$/g, ''), cert),
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      agent: false,
      timeout: init.timeoutMs ?? 30_000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('error', (e: NodeJS.ErrnoException) => fail(new SendError(e.code ?? e.message, false, true)));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) v.forEach((x) => h.append(k, x)); else if (v !== undefined) h.set(k, v);
        }
        resolve({ status: res.statusCode ?? 0, body: new Uint8Array(Buffer.concat(chunks)), headers: h });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (e: NodeJS.ErrnoException) => {
      const code = e.code ?? e.message;
      fail(new SendError(code, TLS_ERROR.test(code) || TLS_ERROR.test(e.message), false));
    });
    req.end(body);
  });
}

/** 등록된 주소를 차례로 시도한다. 연결 전 실패만 다음 주소로 넘기고, 인증서 검증 실패는 넘기지 않는다 */
async function viaEndpoint(url: URL, ep: ServerEndpoint, init: Init): Promise<BytesResult> {
  const body = bodyBytes(init.body);
  const primary = new URL(ep.urls[0]);
  let last: SendError | null = null;
  for (const u of ep.urls) {
    try {
      return await sendOnce(new URL(u), primary, url, ep, init, body);
    } catch (e) {
      if (!(e instanceof SendError)) throw e;
      last = e;
      if (e.tls) {
        throw new PtError('NETWORK', `서버 인증서를 믿을 수 없습니다(${e.code}). 연결 정보(endpoint.json)의 루트 인증서·주소가 서버와 맞는지 관리자에게 확인하세요.`, {
          reason: 'tls', outcome: 'not_applied',
        });
      }
      if (e.responded || !CONNECT_ERRORS.has(e.code)) break;
    }
  }
  const timeout = last?.code === 'ETIMEDOUT';
  throw new PtError('NETWORK', timeout ? '서버 응답이 시간 안에 오지 않았습니다.' : '서버에 연결할 수 없습니다. 서버 PC가 켜져 있는지, 네트워크를 확인하세요.', {
    reason: last?.code, outcome: init.write ? 'unknown' : 'not_applied',
  });
}

/** 응답 본문을 바이트로(첨부 내려받기) */
export async function httpBytes(origin: string, path: string, init: Init = {}): Promise<BytesResult> {
  const url = target(origin, path);
  const ep = endpoints.get(origin);
  const r = ep ? await viaEndpoint(url, ep, init) : await viaFetch(url, init);
  egress.add(r.body.length + 300);
  return r;
}

export async function http(origin: string, path: string, init: Init = {}): Promise<HttpResult> {
  const r = await httpBytes(origin, path, init);
  return { status: r.status, text: Buffer.from(r.body).toString('utf8'), headers: r.headers };
}

export function parseJson(text: string): unknown {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}
