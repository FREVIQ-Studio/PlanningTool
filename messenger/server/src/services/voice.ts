// 음성 채널 (selfhost-voice-design 4장).
// - 미디어는 서버 PC의 LiveKit(SFU)이 맡는다. 메신저는 권한을 확인해 입장 토큰을 주고, 참여자 목록을 채널 구성원에게 알린다.
// - 토큰·웹훅 서명은 LiveKit 형식(HS256 JWT)이다. API 비밀은 설정 파일이 가리키는 파일에만 있다.
// - 참여자 상태는 메모리에만 둔다. LiveKit 웹훅으로 바로 고치고, 30초마다 LiveKit에 물어 맞춘다(웹훅을 놓쳐도, 메신저가 다시 떠도 맞는다).
// - 맞출 때 권한이 없어진 사람(채널에서 빠짐, 비활성)은 내보낸다.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Actor, AppContext } from '../context';
import type { Db } from '../db/db';
import { channelFor } from '../authz';
import { ApiError, E } from '../util/errors';

export const VOICE_ROOM_PREFIX = 'ch-';
export const roomOf = (channelId: number) => `${VOICE_ROOM_PREFIX}${channelId}`;
export function channelOfRoom(room: unknown): number | null {
  if (typeof room !== 'string') return null;
  const m = /^ch-(\d{1,15})$/.exec(room);
  return m ? Number(m[1]) : null;
}

// ── JWT (HS256) ────────────────────────────────────
const b64u = (s: string | Buffer) => Buffer.from(s).toString('base64url');

export function signJwt(claims: Record<string, unknown>, secret: string): string {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify(claims));
  const s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

/** 서명·기간을 확인하고 내용을 돌려준다. 틀리면 null. 시계 차이 60초를 봐준다 */
export function verifyJwt(token: string, secret: string, nowS: number): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 8192) return null;
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as { alg?: unknown };
    if (header.alg !== 'HS256') return null;
    const want = createHmac('sha256', secret).update(`${h}.${p}`).digest();
    const got = Buffer.from(s, 'base64url');
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof claims.exp === 'number' && claims.exp + 60 < nowS) return null;
    if (typeof claims.nbf === 'number' && claims.nbf - 60 > nowS) return null;
    return claims;
  } catch {
    return null;
  }
}

// ── 참여자 상태 ────────────────────────────────────
const rooms = new WeakMap<Db, Map<number, string[]>>();

function roomsOf(db: Db): Map<number, string[]> {
  let m = rooms.get(db);
  if (!m) rooms.set(db, (m = new Map()));
  return m;
}

/** 음성 채널에 지금 있는 사람(정렬) */
export function voiceUserIds(db: Db, channelId: number): string[] {
  return rooms.get(db)?.get(channelId) ?? [];
}

/** 지금 사람이 있는 음성 채널 전부(접속 직후 처음 값을 보낼 때) */
export function voiceRooms(db: Db): [number, string[]][] {
  return [...(rooms.get(db)?.entries() ?? [])];
}

function setRoom(ctx: AppContext, channelId: number, userIds: Iterable<string>): void {
  const next = [...new Set(userIds)].sort();
  const m = roomsOf(ctx.db);
  const prev = m.get(channelId) ?? [];
  if (prev.length === next.length && prev.every((u, i) => u === next[i])) return;
  if (next.length) m.set(channelId, next);
  else m.delete(channelId);
  ctx.sink.voiceState?.(channelId, next);
  for (const w of roomWatchers) w(ctx, channelId, prev, next);
}

// ── DM 통화(0.7.1, services/calls.ts)가 붙는 자리 ──────────
type RoomWatcher = (ctx: AppContext, channelId: number, prev: string[], next: string[]) => void;
const roomWatchers: RoomWatcher[] = [];
/** 방 참여자가 바뀔 때 부른다(DM 통화가 끝났는지 본다) */
export function watchVoiceRooms(fn: RoomWatcher): void {
  roomWatchers.push(fn);
}
let dmCallOpen: (ctx: AppContext, channelId: number) => boolean = () => false;
/** DM·그룹 DM의 음성 입장은 진행 중인 통화가 있을 때만(calls.ts가 정한다) */
export function setDmCallCheck(fn: (ctx: AppContext, channelId: number) => boolean): void {
  dmCallOpen = fn;
}
const isDm = (kind: string) => kind === 'dm' || kind === 'group_dm';

// ── 입장 토큰 ──────────────────────────────────────
export interface VoiceJoin {
  token: string;
  room: string;
  expires_at: string;
}

function voiceConfig(ctx: AppContext) {
  const v = ctx.config.voice;
  const secret = ctx.config.voiceSecret;
  if (!v || !secret) throw new ApiError('PT503', 'voice_unavailable', '이 서버에는 음성 기능이 켜져 있지 않습니다.');
  return { ...v, secret };
}

/** 채널이 음성 채널이고 이 사람이 들어갈 수 있는가. 아니면 오류 */
function checkAccess(ctx: AppContext, actor: Actor, channelId: number) {
  if (actor.isAi) throw E.forbidden('forbidden', 'AI 계정은 음성 채널에 들어갈 수 없습니다.');
  const a = channelFor(ctx.db, actor, channelId);
  if (isDm(a.channel.kind)) {
    if (!a.member) throw E.forbidden('not_member', '채널에 먼저 참여하세요.');
    if (!dmCallOpen(ctx, channelId)) throw E.invalid('no_call', '진행 중인 통화가 없습니다.');
  } else if (a.channel.mode !== 'voice') throw E.invalid('not_voice_channel', '음성 채널이 아닙니다.');
  if (a.channel.archived_at != null) throw E.invalid('channel_archived', '보관된 채널입니다.');
  if (!a.member) throw E.forbidden('not_member', '채널에 먼저 참여하세요.');
  return a;
}

export function joinVoice(ctx: AppContext, actor: Actor, channelId: number): VoiceJoin {
  const v = voiceConfig(ctx);
  checkAccess(ctx, actor, channelId);
  const now = Math.floor(ctx.clock.now() / 1000);
  const exp = now + v.token_ttl_s;
  const room = roomOf(channelId);
  // 마이크와 화면 공유(영상·방송 소리) 발행, 구독. 데이터 채널·카메라는 주지 않는다(4.3).
  // 자기 참여자 속성 수정은 헤드셋 끔(deaf=1)을 같은 방 사람에게 알리는 데 쓴다. 누구인지(identity)는 바꿀 수 없고, 앱은 LiveKit의 이름·메타데이터를 쓰지 않는다
  // 화면 공유는 0.2.0 다음 판에서 더했다. 옛 앱은 마이크만 쓰므로 그대로 동작하고, 새 앱은 이 목록을 보고 화면 공유 단추를 켠다
  const token = signJwt({
    iss: v.api_key,
    sub: actor.id,
    jti: actor.id,
    name: actor.displayName,
    nbf: now - 10,
    exp,
    video: {
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
      canPublishSources: ['microphone', 'screen_share', 'screen_share_audio'],
      canUpdateOwnMetadata: true,
    },
  }, v.secret);
  return { token, room, expires_at: new Date(exp * 1000).toISOString() };
}

// ── LiveKit 서버 API (Twirp) ───────────────────────
type Fetch = typeof fetch;
let fetchImpl: Fetch = (...a) => fetch(...a);
/** 시험에서 LiveKit 대신 쓴다 */
export function setVoiceFetch(f: Fetch | null): void {
  fetchImpl = f ?? ((...a) => fetch(...a));
}

async function roomService<T>(ctx: AppContext, method: string, body: Record<string, unknown>, grant: Record<string, unknown>): Promise<T> {
  const v = voiceConfig(ctx);
  const now = Math.floor(ctx.clock.now() / 1000);
  const token = signJwt({ iss: v.api_key, sub: 'folio-messenger', nbf: now - 10, exp: now + 60, video: grant }, v.secret);
  const r = await fetchImpl(`${v.livekit_url.replace(/\/$/, '')}/twirp/livekit.RoomService/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`livekit ${method} ${r.status}`);
  return (await r.json()) as T;
}

async function removeParticipant(ctx: AppContext, channelId: number, userId: string): Promise<void> {
  const room = roomOf(channelId);
  await roomService(ctx, 'RemoveParticipant', { room, identity: userId }, { roomAdmin: true, room });
}

/** 채널에서 빠진 사람을 음성에서도 내보낸다(기다리지 않는다. 실패하면 다음 맞추기가 다시 한다) */
export function kickFromVoice(ctx: AppContext, channelId: number, userId: string): void {
  if (!ctx.config.voice || !ctx.config.voiceSecret) return;
  if (!voiceUserIds(ctx.db, channelId).includes(userId)) return;
  setRoom(ctx, channelId, voiceUserIds(ctx.db, channelId).filter((u) => u !== userId));
  removeParticipant(ctx, channelId, userId).catch((e) => ctx.log.warn('voice.kick_failed', { channel: channelId, err: String(e) }));
}

/** 이 사람이 아직 그 음성 채널에 있어도 되는가 */
function stillAllowed(ctx: AppContext, channelId: number, userId: string): boolean {
  const row = ctx.db.get<{ ok: number }>(
    `select 1 as ok from channels c join channel_members m on m.channel_id = c.id and m.user_id = ?
       join users u on u.id = m.user_id
     where c.id = ? and (c.mode = 'voice' or c.kind in ('dm', 'group_dm')) and c.archived_at is null and u.status = 'active' and u.is_ai = 0 and u.deleted = 0 and u.temp_password = 0`,
    userId, channelId,
  );
  return !!row;
}

/** LiveKit에 물어 참여자 목록을 맞추고, 권한이 없어진 사람을 내보낸다 */
export async function reconcileVoice(ctx: AppContext): Promise<void> {
  if (!ctx.config.voice || !ctx.config.voiceSecret) return;
  const list = await roomService<{ rooms?: { name?: string }[] }>(ctx, 'ListRooms', {}, { roomList: true });
  const seen = new Set<number>();
  for (const r of list.rooms ?? []) {
    const ch = channelOfRoom(r.name);
    if (ch === null) continue;
    seen.add(ch);
    const room = roomOf(ch);
    const ps = await roomService<{ participants?: { identity?: string }[] }>(ctx, 'ListParticipants', { room }, { roomAdmin: true, room });
    const keep: string[] = [];
    for (const p of ps.participants ?? []) {
      const id = typeof p.identity === 'string' ? p.identity.toLowerCase() : '';
      if (!id) continue;
      if (stillAllowed(ctx, ch, id)) keep.push(id);
      else await removeParticipant(ctx, ch, id).catch((e) => ctx.log.warn('voice.kick_failed', { channel: ch, err: String(e) }));
    }
    setRoom(ctx, ch, keep);
  }
  for (const [ch] of voiceRooms(ctx.db)) if (!seen.has(ch)) setRoom(ctx, ch, []);
}

/** 30초마다 맞춘다. 끄는 함수를 돌려준다 */
export function scheduleVoiceReconcile(ctx: AppContext, everyMs = 30_000): () => void {
  if (!ctx.config.voice || !ctx.config.voiceSecret) return () => {};
  let failing = false;
  const run = () => {
    reconcileVoice(ctx).then(() => {
      if (failing) ctx.log.info('voice.reconcile_ok', {});
      failing = false;
    }).catch((e) => {
      if (!failing) ctx.log.warn('voice.reconcile_failed', { err: String(e) });
      failing = true;
    });
  };
  run();
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}

// ── 웹훅 ────────────────────────────────────────────
export const VOICE_WEBHOOK_PATH = '/v1/voice/webhook';

/**
 * LiveKit 웹훅(127.0.0.1에서 온다). Authorization 머리글은 API 비밀로 서명한 JWT이고 sha256 클레임이 본문 해시다.
 * 서명이 맞지 않으면 false(무시). 참여자 들어옴·나감·방 끝남만 쓴다.
 */
export function handleVoiceWebhook(ctx: AppContext, auth: string | undefined, raw: Buffer): boolean {
  const v = ctx.config.voice;
  const secret = ctx.config.voiceSecret;
  if (!v || !secret || !auth) return false;
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  const claims = verifyJwt(token, secret, Math.floor(ctx.clock.now() / 1000));
  if (!claims || claims.iss !== v.api_key) return false;
  const hash = createHash('sha256').update(raw).digest('base64');
  if (typeof claims.sha256 !== 'string' || claims.sha256 !== hash) return false;
  let ev: { event?: string; room?: { name?: string }; participant?: { identity?: string } };
  try {
    ev = JSON.parse(raw.toString('utf8'));
  } catch {
    return false;
  }
  const ch = channelOfRoom(ev.room?.name);
  if (ch === null) return true;
  const who = typeof ev.participant?.identity === 'string' ? ev.participant.identity.toLowerCase() : null;
  const cur = voiceUserIds(ctx.db, ch);
  switch (ev.event) {
    case 'participant_joined':
      if (who && stillAllowed(ctx, ch, who)) setRoom(ctx, ch, [...cur, who]);
      else if (who) removeParticipant(ctx, ch, who).catch(() => {});
      break;
    case 'participant_left':
      if (who) setRoom(ctx, ch, cur.filter((u) => u !== who));
      break;
    case 'room_finished':
      setRoom(ctx, ch, []);
      break;
    default:
      break;
  }
  return true;
}
