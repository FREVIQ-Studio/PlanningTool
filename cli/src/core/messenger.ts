// 메신저 서버 클라이언트 (docs/design/messenger-design.md 4.3, 4.6, 5.3, 5.4, 7.1, 7.6, 10)
//
// - 주소와 믿을 인증서는 Supabase app_meta.messenger_endpoint에서 읽고 프로필에 기억한다. 빌드에 넣지 않는다.
// - TLS: pinned면 등록된 루트(최대 2개)만 믿는다. 표준 검증(체인, 유효 기간, IP·이름 일치)은 그대로 한다.
// - 로그인: Supabase 세션으로 Edge Function messenger-ticket에서 티켓·명부를 받아 /v1/auth/ticket에 낸다.
//   세션(fm_sess_…)은 키링 planningtool-cli의 messenger/<user-id>에 둔다. 20분이 지나면 명령 전에 reverify한다.
// - 쓰기: x-pt-request-id(명령의 요청 ID 순번)와 x-pt-input-hash. 같은 요청이면 서버가 200과 duplicate: true를 준다.
// 경로·형식은 공유 계약 messenger/protocol(ROUTES)을 그대로 쓴다.
import { createReadStream, createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  PinListResponse, PinResponse, SavedListResponse, SavedResponse,
  AdminStatsResponse, AuthReverifyResponse, AuthTicketResponse, buildPath, ChannelInviteResponse, ChannelListResponse,
  ChannelMembersResponse, ChannelResponse, ErrorBody, FileMetaResponse, FileResponse, HEADERS, InboxResponse, MarkReadResponse,
  MessageDeleteResponse, MessageGetResponse, MessageListResponse, MessageResponse, MessengerEndpoint, MetaResponse, ReactionResponse, RefMessagesResponse,
  RepliesResponse, ROUTES, SearchResponse, StatusListResponse, StatusSetResponse, TicketFunctionResponse, ThreadSubscriptionResponse, UnreadResponse, UserListResponse, computeInputHash,
  type RouteName, type User,
} from '../../../messenger/protocol/src/node';
import type { Ctx } from './context';
import { DryRunStop, summarizeArgs } from './context';
import { configDir, dataDir, getProfile, loadConfig, saveConfig } from './config';
import { CLI_VERSION } from './envelope';
import { PtError, fromServer } from './errors';
import { openVault, tokenStore } from './keyring';
import { audit } from './local';
import { withFileLock } from './lock';
import { egress } from './usage';

export type Endpoint = z.infer<typeof MessengerEndpoint>;
type Route = (typeof ROUTES)[RouteName];

// 경로별 응답 형(타입용). ROUTES의 P()가 response를 RouteDef로 넓혀 RouteResponse<K>가 unknown이 되므로 여기서 다시 잇는다.
// 실행 때 검사는 ROUTES[name].response(같은 스키마 객체)로 한다.
const RESP = {
  pinList: PinListResponse, pinAdd: PinResponse, pinRemove: PinResponse, savedList: SavedListResponse, savedAdd: SavedResponse, savedRemove: SavedResponse,
  userList: UserListResponse, channelList: ChannelListResponse, channelGet: ChannelResponse, channelJoin: ChannelResponse,
  channelCreate: ChannelResponse, channelUpdate: ChannelResponse, channelArchive: ChannelResponse, dmOpen: ChannelResponse,
  channelLeave: z.object({ channel_id: z.number(), duplicate: z.boolean() }), channelMembers: ChannelMembersResponse,
  channelInvite: ChannelInviteResponse, messageList: MessageListResponse, messageSend: MessageResponse, messageEdit: MessageResponse,
  messageGet: MessageGetResponse, messageDelete: MessageDeleteResponse, replies: RepliesResponse, reactionAdd: ReactionResponse,
  reactionRemove: ReactionResponse, unread: UnreadResponse, inbox: InboxResponse, search: SearchResponse, refMessages: RefMessagesResponse, markRead: MarkReadResponse,
  threadSubscribe: ThreadSubscriptionResponse, threadUnsubscribe: ThreadSubscriptionResponse,
  fileMeta: FileMetaResponse, adminStats: AdminStatsResponse,
  statusList: StatusListResponse, statusSet: StatusSetResponse,
} satisfies Partial<Record<RouteName, z.ZodType>>;
type Typed = keyof typeof RESP;
type Resp<K extends Typed> = z.output<(typeof RESP)[K]>;

const REVERIFY_EVERY_MS = 20 * 60_000;          // 설계 5.4: 20분마다 재확인
const ENDPOINT_RECHECK_MS = 5 * 60_000;         // app_meta 다시 읽기(연결 실패 직후에는 바로)
const JSON_MAX_BYTES = 32 * 1024 * 1024;
const lockPath = () => join(configDir(), 'cli-messenger.lock');

// ── 연결 정보 ─────────────────────────────────────
interface CachedEndpoint { endpoint: Endpoint; checked_at: number; feature: boolean | null }

function cached(profile: string): CachedEndpoint | null {
  const m = (getProfile(profile) as { messenger?: CachedEndpoint } | undefined)?.messenger;
  const ok = m && MessengerEndpoint.safeParse(m.endpoint).success;
  return ok ? m : null;
}

function remember(profile: string, v: CachedEndpoint | null) {
  const c = loadConfig();
  const p = c.profiles[profile] as (typeof c.profiles)[string] & { messenger?: CachedEndpoint };
  if (!p) return;
  if (v) p.messenger = v; else delete p.messenger;
  saveConfig(c);
}

export function notRegistered(): PtError {
  return new PtError('UNSUPPORTED', '메신저 서버 주소가 등록되지 않았습니다. 관리자가 서버 PC의 endpoint.json을 등록해야 합니다(pt admin messenger set --file endpoint.json).', {
    reason: 'messenger_not_registered',
    next: [{ command: 'admin.messenger.show', args: {}, cli: 'pt admin messenger show' }],
  });
}

/** app_meta에서 읽은 등록 값(없으면 null). 열이 없는 구버전 서버는 UNSUPPORTED */
export async function readRegisteredEndpoint(ctx: Ctx): Promise<{ endpoint: Endpoint | null; feature: boolean | null; raw: unknown }> {
  let row: { messenger_endpoint?: unknown; features?: Record<string, unknown> } | undefined;
  try {
    row = (await ctx.api.select<{ messenger_endpoint?: unknown; features?: Record<string, unknown> }>('app_meta', { select: 'messenger_endpoint,features' }))[0];
  } catch (e) {
    if (e instanceof PtError && (e.server_code === '42703' || e.server_code === 'PGRST204' || /messenger_endpoint/.test(e.message))) {
      throw new PtError('UNSUPPORTED', 'Folio 서버에 메신저 설정이 없습니다. 서버 업데이트가 필요합니다.', { reason: 'messenger_unsupported' });
    }
    throw e;
  }
  const raw = row?.messenger_endpoint ?? null;
  const feature = typeof row?.features?.messenger === 'boolean' ? row.features.messenger : null;
  if (raw === null) return { endpoint: null, feature, raw };
  const parsed = MessengerEndpoint.safeParse(raw);
  if (!parsed.success) {
    throw new PtError('UNSUPPORTED', '등록된 메신저 서버 정보의 형식을 이 pt가 모릅니다. pt를 업데이트하세요.', { reason: 'endpoint_invalid' });
  }
  return { endpoint: parsed.data, feature, raw };
}

async function resolveEndpoint(ctx: Ctx, force = false): Promise<Endpoint> {
  const profile = ctx.g.profile;
  const c = cached(profile);
  if (c && !force && Date.now() - c.checked_at < ENDPOINT_RECHECK_MS) return c.endpoint;
  let fresh: { endpoint: Endpoint | null; feature: boolean | null };
  try {
    fresh = await readRegisteredEndpoint(ctx);
  } catch (e) {
    // Supabase에 닿지 않으면 마지막으로 읽은 값으로 붙는다(설계 4.3)
    if (c && e instanceof PtError && e.code === 'NETWORK') {
      ctx.warn('Folio 서버에 닿지 않아 마지막으로 확인한 메신저 서버 주소를 씁니다.');
      return c.endpoint;
    }
    throw e;
  }
  if (!fresh.endpoint) {
    if (c) remember(profile, null);
    throw notRegistered();
  }
  if (c && JSON.stringify(c.endpoint.urls) !== JSON.stringify(fresh.endpoint.urls)) ctx.warn('메신저 서버 주소가 바뀌었습니다.');
  if (fresh.feature === false) ctx.warn('메신저 기능(app_meta.features.messenger)이 아직 꺼져 있습니다. 팀원 앱에는 탭이 보이지 않습니다.');
  remember(profile, { endpoint: fresh.endpoint, checked_at: Date.now(), feature: fresh.feature });
  return fresh.endpoint;
}

export function rememberEndpoint(profile: string, endpoint: Endpoint | null, feature: boolean | null = null) {
  remember(profile, endpoint ? { endpoint, checked_at: Date.now(), feature } : null);
}

// ── 전송 (node:https, 등록된 루트만) ───────────────────
export interface RawResponse { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
export interface SendOpts {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  /** 업로드: 디스크에서 바로 읽어 보낸다 */
  bodyFile?: string;
  /** 내려받기: 2xx 응답 본문을 이 경로에 바로 쓴다 */
  saveTo?: string;
  saveMaxBytes?: number;
  timeoutMs?: number;
  write?: boolean;
}

const CONNECT_ERRORS = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET']);
const TLS_ERROR = /CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|HOSTNAME|IP: .* is not in the cert/i;

class ConnectError extends Error {
  constructor(readonly code: string, readonly tls: boolean, readonly responded: boolean) { super(code); }
}

function sendOnce(base: string, tls: Endpoint['tls'], o: SendOpts): Promise<RawResponse> {
  const url = new URL(o.path, base);
  if (url.origin !== new URL(base).origin) throw new PtError('USAGE', '허용되지 않은 주소입니다.');
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (e: Error) => { if (!settled) { settled = true; reject(e); } };
    // DELETE 등은 Node가 chunked를 쓰지 않으므로 본문 길이를 늘 밝힌다
    const headers = { ...o.headers };
    if (o.body !== undefined && !o.bodyFile) headers['content-length'] = String(Buffer.byteLength(o.body));
    const req = httpsRequest(url, {
      method: o.method,
      headers,
      // 사설 CA 고정: 이 루트만 믿는다(Windows 신뢰 저장소를 쓰지 않는다). 검증 자체는 Node 표준.
      ...(tls.mode === 'pinned' ? { ca: tls.ca_pem } : {}),
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      agent: false,
      timeout: o.timeoutMs ?? 30_000,
    }, (res) => {
      const status = res.statusCode ?? 0;
      const save = o.saveTo && status >= 200 && status < 300;
      const max = save ? (o.saveMaxBytes ?? Number.MAX_SAFE_INTEGER) : JSON_MAX_BYTES;
      let size = 0;
      const chunks: Buffer[] = [];
      const tmp = save ? `${o.saveTo}.${process.pid}.part` : null;
      const out = tmp ? (mkdirSync(dirname(tmp), { recursive: true }), createWriteStream(tmp, { flags: 'wx' })) : null;
      res.on('data', (d: Buffer) => {
        size += d.length;
        if (size > max) { res.destroy(new Error('응답이 너무 큽니다.')); return; }
        if (out) out.write(d); else chunks.push(d);
      });
      res.on('error', (e) => { out?.destroy(); if (tmp) rmSync(tmp, { force: true }); fail(new ConnectError((e as NodeJS.ErrnoException).code ?? e.message, false, true)); });
      res.on('end', () => {
        egress.add(size + 300);
        const done = () => { if (!settled) { settled = true; resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }); } };
        if (!out) return done();
        out.end(() => {
          try { renameSync(tmp!, o.saveTo!); } catch (e) { rmSync(tmp!, { force: true }); return fail(e as Error); }
          done();
        });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (e: NodeJS.ErrnoException) => {
      const code = e.code ?? e.message;
      fail(new ConnectError(code, TLS_ERROR.test(code) || TLS_ERROR.test(e.message), false));
    });
    if (o.bodyFile) {
      const s = createReadStream(o.bodyFile);
      s.on('error', (e) => req.destroy(e));
      s.pipe(req);
    } else req.end(o.body);
  });
}

/** 등록된 주소를 차례로 시도한다(둘째는 같은 망용 내부 주소, 설계 4.5). TLS 검증 실패는 다른 주소로 넘기지 않는다 */
export async function send(ep: Endpoint, o: SendOpts): Promise<RawResponse> {
  let last: ConnectError | null = null;
  for (const base of ep.urls) {
    try {
      return await sendOnce(base, ep.tls, o);
    } catch (e) {
      if (!(e instanceof ConnectError)) throw e;
      last = e;
      if (e.tls) {
        throw new PtError('NETWORK', `메신저 서버 인증서를 믿을 수 없습니다(${e.code}). 등록된 연결 정보(루트 인증서·주소)가 서버와 맞는지 관리자에게 확인하세요.`, {
          reason: 'tls', outcome: 'not_applied',
        });
      }
      if (e.responded || !CONNECT_ERRORS.has(e.code)) break;
    }
  }
  const timeout = last?.code === 'ETIMEDOUT';
  throw new PtError('NETWORK', timeout ? '메신저 서버 응답이 시간 안에 오지 않았습니다.' : '메신저 서버에 연결할 수 없습니다. 서버 PC가 켜져 있는지, 네트워크를 확인하세요.', {
    reason: last?.code, outcome: o.write ? 'unknown' : 'not_applied',
  });
}

function parseBody(r: RawResponse): unknown {
  const t = r.body.toString('utf8');
  if (!t) return null;
  try { return JSON.parse(t); } catch { return t; }
}

/** 메신저 오류 본문 { code, message, details: { reason, … } } → PtError (details는 객체, 설계 7.1) */
export function messengerError(r: RawResponse, write = false): PtError {
  const body = parseBody(r);
  const parsed = ErrorBody.safeParse(body);
  const b = parsed.success ? parsed.data : { message: typeof body === 'string' ? body.slice(0, 200) : undefined };
  const err = fromServer(b as never, r.status);
  if (err.server_code === 'PT429' && typeof err.details?.retry_at === 'string') err.message = `${err.message} (${err.details.retry_at} 뒤 다시)`;
  if (write && r.status >= 500) err.outcome = 'unknown';
  return err;
}

// ── 세션 ───────────────────────────────────────
export interface ChatSession {
  v: 1;
  token: string;
  session_id: string;
  user: User;
  epoch: string;
  reverified_at: number;
  reverify_by: string;
  expires_at: string;
  admin_until: string | null;
}

const vaultNs = (userId: string) => `messenger/${userId}`;

function sessionStore(supabaseUrl: string, userId: string) {
  return tokenStore(openVault(supabaseUrl), vaultNs(userId));
}

function readSession(supabaseUrl: string, userId: string): ChatSession | null {
  const raw = sessionStore(supabaseUrl, userId).read();
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as ChatSession;
    return s?.v === 1 && typeof s.token === 'string' && s.user?.id === userId ? s : null;
  } catch { return null; }
}

function clientKind(ctx: Ctx): 'cli' | 'mcp' { return ctx.g.via === 'mcp' ? 'mcp' : 'cli'; }

function clientHeaders(ctx: Ctx): Record<string, string> {
  const agent = ctx.g.agent ? `; agent=${ctx.g.agent.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)}` : '';
  return { 'user-agent': `planningtool-cli/${CLI_VERSION}; via=${clientKind(ctx)}${agent}`, accept: 'application/json' };
}

async function issueTicket(ctx: Ctx) {
  let r: unknown;
  try {
    r = await ctx.api.edge('messenger-ticket', {});
  } catch (e) {
    if (e instanceof PtError && e.status === 404) {
      throw new PtError('UNSUPPORTED', 'Folio 서버에 메신저 티켓 기능(messenger-ticket)이 없습니다. 서버 업데이트가 필요합니다.', { reason: 'ticket_function_missing' });
    }
    throw e;
  }
  const t = TicketFunctionResponse.safeParse(r);
  if (!t.success) throw new PtError('INTERNAL', '메신저 티켓 응답 형식이 올바르지 않습니다.');
  return t.data;
}

export class MessengerClient {
  private session: ChatSession | null = null;
  constructor(private readonly ctx: Ctx, private ep: Endpoint) {}

  get endpoint(): Endpoint { return this.ep; }
  get me(): User { return this.session!.user; }
  get isAi(): boolean { return !!this.session?.user.is_ai; }
  get current(): ChatSession | null { return this.session; }

  private get supa() { return this.ctx.profile; }

  private remember(s: ChatSession) {
    this.session = s;
    if (!this.ctx.secrets.includes(s.token)) this.ctx.secrets.push(s.token);
  }

  /** 세션을 준비한다: 없으면 티켓으로 로그인, 20분이 지났으면 reverify */
  async ensure(opts: { forceReverify?: boolean } = {}): Promise<ChatSession> {
    await this.ctx.api.o.token();            // Supabase 로그인 확인(사용자 ID 확정)
    const userId = this.ctx.userId ?? this.supa.user_id!;
    const fresh = (s: ChatSession | null) => s && !opts.forceReverify && Date.now() - s.reverified_at < REVERIFY_EVERY_MS;
    let s = readSession(this.supa.url, userId);
    if (s && fresh(s)) { this.remember(s); return s; }
    s = await withFileLock(lockPath(), async () => {
      const cur = readSession(this.supa.url, userId);
      if (cur && fresh(cur) && (!s || cur.token !== s.token || cur.reverified_at !== s.reverified_at)) return cur;
      if (cur) {
        try { return await this.reverify(cur); } catch (e) {
          if (!(e instanceof PtError && e.code === 'AUTH')) throw e;   // 세션이 끝났으면 새로 로그인
        }
      }
      return this.login(userId);
    });
    this.remember(s);
    return s;
  }

  private async login(userId: string): Promise<ChatSession> {
    const t = await issueTicket(this.ctx);
    const body = { ticket: t.ticket, directory: t.directory, client: { kind: clientKind(this.ctx), version: CLI_VERSION, agent: this.ctx.g.agent ?? null } };
    const r = await send(this.ep, { method: 'POST', path: ROUTES.authTicket.path, headers: { ...clientHeaders(this.ctx), 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status !== 200) throw messengerError(r);
    const a = AuthTicketResponse.safeParse(parseBody(r));
    if (!a.success) throw new PtError('INTERNAL', '메신저 로그인 응답 형식이 올바르지 않습니다.');
    if (a.data.user.id !== userId) throw new PtError('AUTH', '메신저 서버가 다른 사용자로 로그인했습니다.');
    const s: ChatSession = {
      v: 1, token: a.data.session_token, session_id: a.data.session_id, user: a.data.user, epoch: a.data.epoch,
      reverified_at: Date.now(), reverify_by: a.data.reverify_by, expires_at: a.data.expires_at, admin_until: a.data.admin_until,
    };
    sessionStore(this.supa.url, userId).write(JSON.stringify(s));
    return s;
  }

  private async reverify(cur: ChatSession): Promise<ChatSession> {
    const t = await issueTicket(this.ctx);
    const r = await send(this.ep, {
      method: 'POST', path: ROUTES.authReverify.path,
      headers: { ...clientHeaders(this.ctx), authorization: `Bearer ${cur.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: t.ticket, directory: t.directory }),
    });
    if (r.status !== 200) throw messengerError(r);
    const a = AuthReverifyResponse.safeParse(parseBody(r));
    if (!a.success) throw new PtError('INTERNAL', '메신저 재확인 응답 형식이 올바르지 않습니다.');
    const s: ChatSession = { ...cur, user: a.data.user, reverified_at: Date.now(), reverify_by: a.data.reverify_by, admin_until: a.data.admin_until };
    sessionStore(this.supa.url, cur.user.id).write(JSON.stringify(s));
    return s;
  }

  /** 세션이 서버에서 끝났을 때(401) 한 번 다시 로그인하고 같은 요청(같은 요청 ID)을 다시 보낸다 */
  private async authed(o: SendOpts): Promise<RawResponse> {
    await this.ensure();
    for (let attempt = 0; ; attempt++) {
      const headers = { ...clientHeaders(this.ctx), ...o.headers, authorization: `Bearer ${this.session!.token}` };
      let r: RawResponse;
      try {
        r = await send(this.ep, { ...o, headers });
      } catch (e) {
        // 연결 실패 직후에는 app_meta를 다시 읽는다(주소가 바뀌었을 수 있다, 설계 4.3)
        if (attempt === 0 && await this.refreshEndpoint(e)) continue;
        throw e;
      }
      if (r.status === 401 && attempt === 0) {
        const reason = (parseBody(r) as { details?: { reason?: string } } | null)?.details?.reason;
        if (reason === 'reverify_required') await this.ensure({ forceReverify: true });
        else {
          sessionStore(this.supa.url, this.session!.user.id).clear();
          await this.ensure();
        }
        continue;
      }
      return r;
    }
  }

  /** 연결·TLS 실패 직후 app_meta를 다시 읽어 등록이 바뀌었으면 바꿔 끼운다(설계 4.3). 바뀌었으면 true */
  async refreshEndpoint(e: unknown): Promise<boolean> {
    if (!(e instanceof PtError && e.code === 'NETWORK')) return false;
    const before = JSON.stringify(this.ep);
    const next = await resolveEndpoint(this.ctx, true).catch(() => null);
    if (!next || JSON.stringify(next) === before) return false;
    this.ep = next;
    return true;
  }

  async meta(): Promise<z.infer<typeof MetaResponse>> {
    const r = await send(this.ep, { method: 'GET', path: ROUTES.meta.path, headers: clientHeaders(this.ctx) });
    if (r.status !== 200) throw messengerError(r);
    return parseResponse(ROUTES.meta, parseBody(r)) as z.infer<typeof MetaResponse>;
  }

  /** 서버가 이 기능을 알리지 않으면(옛 서버) 부르기 전에 멈춘다 */
  async requireFeature(feature: string, label: string): Promise<void> {
    if (!(await this.meta()).features.includes(feature)) {
      throw new PtError('UNSUPPORTED', `메신저 서버가 ${label}을 지원하지 않습니다. 서버 업데이트가 필요합니다.`, { reason: 'server_outdated' });
    }
  }

  /** 조회 경로 */
  async get<K extends Typed>(name: K, input: { params?: Record<string, string | number>; query?: Record<string, unknown> } = {}): Promise<Resp<K>> {
    const route = ROUTES[name] as Route;
    if (route.write) throw new PtError('INTERNAL', `${route.op}은 쓰기 경로입니다.`);
    const r = await this.authed({ method: route.method, path: withQuery(buildPath(route.path, input.params), input.query) });
    if (r.status !== 200) throw messengerError(r);
    return parseResponse(route, parseBody(r)) as never;
  }

  /** 쓰기 경로: 읽기 전용·dry-run·속도 제한·요청 ID·입력 해시·감사 (Ctx.write와 같은 규칙) */
  async write<K extends Typed>(name: K, input: { params?: Record<string, string | number>; body?: unknown; summary?: string; target?: unknown } = {}): Promise<Resp<K>> {
    const route = ROUTES[name] as Route;
    const params = input.params ?? {};
    const body = input.body ?? {};
    const { requestId, hash } = this.beginWrite(route, { params, body }, input.summary);
    await this.confirmIfNeeded(route, input.summary);
    await this.ctx.limiter.take();
    const r = await this.sendWrite(route, requestId, input.target, {
      method: route.method, path: buildPath(route.path, params),
      headers: { [HEADERS.requestId]: requestId, [HEADERS.inputHash]: hash, 'content-type': 'application/json' },
      body: JSON.stringify(body), write: true,
    });
    return parseResponse(route, parseBody(r)) as never;
  }

  /** 파일 올리기: POST /v1/files, 본문은 파일 바이트(설계 6.5, 7.6) */
  async upload(file: string, meta: { name: string; content_type: string; size: number; sha256: string }) {
    const route = ROUTES.fileUpload;
    const { requestId, hash } = this.beginWrite(route, { body: meta }, `파일 올리기: ${meta.name} (${meta.size}바이트)`);
    await this.ctx.limiter.take();
    const r = await this.sendWrite(route, requestId, meta.name, {
      method: route.method, path: route.path, bodyFile: file, timeoutMs: 300_000, write: true,
      headers: {
        [HEADERS.requestId]: requestId, [HEADERS.inputHash]: hash,
        [HEADERS.fileName]: encodeURIComponent(meta.name), [HEADERS.fileSha256]: meta.sha256,
        'content-type': meta.content_type, 'content-length': String(meta.size),
      },
    });
    return { ...(parseResponse(route, parseBody(r)) as z.infer<typeof FileResponse>), request_id: requestId };
  }

  /** 파일 내려받기: 디스크에 바로 쓴다 */
  async download(fileId: string, to: string, maxBytes: number): Promise<number> {
    const r = await this.authed({ method: 'GET', path: buildPath(ROUTES.fileGet.path, { file_id: fileId }), saveTo: to, saveMaxBytes: maxBytes, timeoutMs: 300_000 });
    if (r.status !== 200) throw messengerError(r);
    return statSync(to).size;
  }

  async logout(): Promise<void> {
    const s = this.session;
    if (!s) return;
    try {
      await send(this.ep, { method: 'POST', path: ROUTES.authLogout.path, headers: { ...clientHeaders(this.ctx), authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: '{}', timeoutMs: 10_000 });
    } finally {
      sessionStore(this.supa.url, s.user.id).clear();
      this.session = null;
    }
  }

  private beginWrite(route: Route, input: { params?: unknown; body?: unknown }, summary?: string) {
    if (this.ctx.readOnly) throw new PtError('FORBIDDEN', '읽기 전용 모드입니다(--read-only, PT_READONLY, 프로필 read_only).', { reason: 'read_only' });
    const requestId = this.ctx.ids.next();
    const hash = computeInputHash(route.op, { params: input.params ?? {}, query: {}, body: input.body ?? {} });
    if (this.ctx.g.dryRun) {
      this.ctx.plan.push({ messenger: route.op, method: route.method, path: buildPath(route.path, (input.params ?? {}) as Record<string, string>), body: summarizeArgs(input.body), request_id: requestId, ...(summary ? { summary } : {}) });
      throw new DryRunStop(this.ctx.plan);
    }
    return { requestId, hash };
  }

  private async confirmIfNeeded(route: Route, summary?: string) {
    if (this.ctx.cmd.risk === 'D' || this.ctx.cmd.risk === 'A') await this.ctx.confirm(summary ?? `${this.ctx.cmd.name}: ${route.op}`);
  }

  private async sendWrite(route: Route, requestId: string, target: unknown, o: SendOpts): Promise<RawResponse> {
    this.ctx.lastRequestId = requestId;
    const entry = { profile: this.ctx.g.profile, command: this.ctx.cmd.name, rpc: `messenger:${route.op}`, target, request_id: requestId };
    let r: RawResponse;
    try {
      r = await this.authed(o);
    } catch (e) {
      audit({ ...entry, result: e instanceof PtError ? e.code : 'error' });
      throw e;
    }
    if (r.status !== 200) {
      const err = messengerError(r, true);
      audit({ ...entry, result: err.code });
      throw err;
    }
    const dup = (parseBody(r) as { duplicate?: boolean } | null)?.duplicate === true;
    audit({ ...entry, result: dup ? 'duplicate' : 'ok' });
    if (dup) this.ctx.warn('같은 요청 ID로 이미 처리된 작업입니다. 서버는 다시 실행하지 않았습니다.');
    return r;
  }
}

function withQuery(path: string, query?: Record<string, unknown>): string {
  if (!query) return path;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    qs.append(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

function parseResponse(route: Route, body: unknown): unknown {
  if (route.response === 'binary') return body;
  const r = route.response.safeParse(body);
  if (!r.success) {
    throw new PtError('INTERNAL', `메신저 서버 응답이 프로토콜과 다릅니다(${route.op}).`, {
      details: { issues: r.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })) },
    });
  }
  return r.data;
}

/** 메신저 클라이언트(연결 정보 확인 + 세션 준비) */
export async function messenger(ctx: Ctx): Promise<MessengerClient> {
  const ep = await resolveEndpoint(ctx);
  const c = new MessengerClient(ctx, ep);
  try {
    await c.ensure();
  } catch (e) {
    if (!(await c.refreshEndpoint(e))) throw e;
    await c.ensure();
  }
  return c;
}

/** 기억한 연결 정보로만 만든다(Supabase에 묻지 않음). 로그아웃용 */
export function cachedClient(ctx: Ctx): MessengerClient | null {
  const c = cached(ctx.g.profile);
  return c ? new MessengerClient(ctx, c.endpoint) : null;
}

/** 로그아웃: 서버 세션 끝내기(실패해도) + 키링 정리 */
export async function messengerLogout(ctx: Ctx, userId: string): Promise<boolean> {
  const p = ctx.profile;
  const s = readSession(p.url, userId);
  if (!s) return false;
  const c = cached(ctx.g.profile);
  if (c) {
    try {
      await send(c.endpoint, { method: 'POST', path: ROUTES.authLogout.path, headers: { ...clientHeaders(ctx), authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: '{}', timeoutMs: 10_000 });
    } catch { /* 서버에 닿지 않아도 로컬은 지운다(설계 5.5) */ }
  }
  sessionStore(p.url, userId).clear();
  return true;
}

/**
 * 관리 동작 뒤 명부 밀어 넣기(설계 5.4): 새 티켓·명부로 reverify. 실패해도 관리 동작은 성공으로 두고 경고만 남긴다.
 * 메신저 주소가 등록되지 않았으면 조용히 건너뛴다.
 */
export async function pushDirectory(ctx: Ctx): Promise<void> {
  try {
    const ep = await resolveEndpoint(ctx);
    await new MessengerClient(ctx, ep).ensure({ forceReverify: true });
  } catch (e) {
    if (e instanceof PtError && e.reason === 'messenger_not_registered') return;
    if (e instanceof PtError && e.reason === 'messenger_unsupported') return;
    ctx.warn(`메신저 서버에 구성원 명부를 바로 반영하지 못했습니다(${e instanceof Error ? e.message : String(e)}). 다른 팀원의 재확인이나 재확인 기한(사람 2시간·AI 30분)에 반영됩니다.`);
  }
}

// ── AI 안전장치(로컬, 설계 10.4). 판정은 서버가 하고 이것은 먼저 멈추는 장치다 ──
export const AI_SEND_LIMITS = { perHour: 60, perDay: 300 } as const;

function sendLog(userId: string) { return join(dataDir(), 'messenger', `ai-sends-${userId}.json`); }

function readSends(userId: string): number[] {
  try {
    const v = JSON.parse(readFileSync(sendLog(userId), 'utf8')) as unknown;
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
  } catch { return []; }
}

export function aiSendCheck(userId: string, now = Date.now()): void {
  const sends = readSends(userId).filter((t) => now - t < 86_400_000);
  const hour = sends.filter((t) => now - t < 3_600_000);
  const over = hour.length >= AI_SEND_LIMITS.perHour ? { list: hour, span: 3_600_000, what: `시간당 ${AI_SEND_LIMITS.perHour}건` }
    : sends.length >= AI_SEND_LIMITS.perDay ? { list: sends, span: 86_400_000, what: `하루 ${AI_SEND_LIMITS.perDay}건` } : null;
  if (over) {
    const retry = new Date(Math.min(...over.list) + over.span).toISOString();
    throw new PtError('LIMIT', `AI 계정의 메시지 한도(${over.what})에 닿았습니다. ${retry} 뒤에 다시 보내세요.`, { reason: 'rate', details: { retry_at: retry } });
  }
}

export function aiSendRecord(userId: string, now = Date.now()): void {
  try {
    const p = sendLog(userId);
    mkdirSync(dirname(p), { recursive: true });
    const sends = [...readSends(userId).filter((t) => now - t < 86_400_000), now];
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(sends));
    renameSync(tmp, p);
  } catch { /* 집계 실패는 명령을 막지 않는다 */ }
}

