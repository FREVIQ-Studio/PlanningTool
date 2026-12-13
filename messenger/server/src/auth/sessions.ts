// 티켓·명부·세션 (설계 5.3, 5.4)
import { SESSION_TOKEN_PREFIX, type ClientInfo, type DirectoryClaims, type DirectoryMember, type TicketClaims } from '@folio/messenger-protocol';
import { WS_CLOSE } from '@folio/messenger-protocol';
import type { Actor, AppContext, SessionRow } from '../context';
import { E } from '../util/errors';
import { iso, randomToken, sha256hex } from '../util/misc';
import { userView, type UserRow } from '../services/views';
import { ensureDefaultChannel, joinChannel } from '../services/channels';

export const SESSION_IDLE_MS = 7 * 86400_000;
export const AI_REVERIFY_MS = 30 * 60_000;
export const ADMIN_WINDOW_MS = 30 * 60_000;
const LAST_USED_GRANULARITY_MS = 60_000;
/** 같이 발급된 티켓과 명부의 시각 차(초). 오래된 명부를 새 티켓에 붙여 내는 것을 막는다 */
const DIR_TICKET_SKEW_S = 120;

const KNOWN_CAPS = new Set(['chat.write', 'chat.manage', 'chat.admin']);

export function reverifyDeadline(ctx: AppContext, s: { reverified_at: number }, isAi: boolean): number {
  return s.reverified_at + (isAi ? AI_REVERIFY_MS : ctx.config.reverify_hours * 3600_000);
}

function delegateValid(m: DirectoryMember, byId: Map<string, DirectoryMember>): boolean {
  if (!m.is_ai) return true;
  const d = m.delegate_id ? byId.get(m.delegate_id) : undefined;
  return !!d && d.status === 'active' && !d.temp_password && !d.is_ai && (d.role === 'admin' || d.role === 'editor');
}

function usable(m: DirectoryMember, byId: Map<string, DirectoryMember>): boolean {
  return m.status === 'active' && !m.temp_password && delegateValid(m, byId);
}

/**
 * 명부 적용. 마지막으로 적용한 것보다 새 명부만 받는다. 쓸 수 없게 된 사람(비활성, 임시 비밀번호, 삭제, AI 위임자 무효)의
 * 세션을 모두 폐기하고 WebSocket을 4003으로 닫는다. 능력·역할·이름은 users에 바로 반영된다.
 */
export function applyDirectory(ctx: AppContext, dir: DirectoryClaims): boolean {
  const { db } = ctx;
  return db.tx(() => {
    const last = db.get<{ v: number }>('select last_dir_issued_at as v from workspace where id = 1')!.v;
    if (dir.dir_issued_at <= last) return false;
    const now = ctx.clock.now();
    const byId = new Map(dir.members.map((m) => [m.id.toLowerCase(), { ...m, id: m.id.toLowerCase(), delegate_id: m.delegate_id?.toLowerCase() ?? null }]));
    const revokeUsers: string[] = [];
    for (const m of byId.values()) {
      const caps = m.is_ai ? m.chat_caps.filter((c) => KNOWN_CAPS.has(c)).sort() : [];
      const eff = m.is_ai ? m.effective_role : null;
      db.run(
        `insert into users (id, display_name, role, status, job, is_ai, temp_password, delegate_id, effective_role, chat_caps, deleted, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
         on conflict (id) do update set display_name = excluded.display_name, role = excluded.role, status = excluded.status,
           job = excluded.job, is_ai = excluded.is_ai, temp_password = excluded.temp_password, delegate_id = excluded.delegate_id,
           effective_role = excluded.effective_role, chat_caps = excluded.chat_caps, deleted = 0, updated_at = excluded.updated_at`,
        m.id, m.display_name.slice(0, 80), m.role, m.status, m.job, m.is_ai ? 1 : 0, m.temp_password ? 1 : 0, m.delegate_id, eff, JSON.stringify(caps), now,
      );
      if (!usable(m, byId)) revokeUsers.push(m.id);
    }
    // 명부에 없는 사용자는 삭제된 것으로 본다
    const gone = db.all<{ id: string }>('select id from users where deleted = 0').filter((u) => !byId.has(u.id));
    for (const u of gone) {
      db.run('update users set deleted = 1, status = ?, updated_at = ? where id = ?', 'disabled', now, u.id);
      revokeUsers.push(u.id);
    }
    db.run('update workspace set last_dir_issued_at = ? where id = 1', dir.dir_issued_at);
    revokeUserSessions(ctx, revokeUsers, WS_CLOSE.FORBIDDEN, 'user_inactive');
    return true;
  });
}

export function revokeUserSessions(ctx: AppContext, userIds: string[], code: number, reason: string): void {
  if (userIds.length === 0) return;
  const now = ctx.clock.now();
  const ids: string[] = [];
  for (const u of userIds) {
    for (const s of ctx.db.all<{ id: string }>('select id from sessions where user_id = ? and revoked_at is null', u)) ids.push(s.id);
    ctx.db.run('update sessions set revoked_at = ? where user_id = ? and revoked_at is null', now, u);
  }
  if (ids.length) {
    ctx.db.run('insert into audit_log (actor, action, target, reason, route, created_at) values (null, ?, ?, ?, ?, ?)',
      'sessions.revoke_by_directory', userIds.join(','), reason, 'directory', now);
    ctx.db.onCommit(() => ctx.sink.closeSessions(ids, code, reason));
  }
}

export function revokeSession(ctx: AppContext, sessionId: string, reason: string): void {
  ctx.db.run('update sessions set revoked_at = ? where id = ? and revoked_at is null', ctx.clock.now(), sessionId);
  ctx.db.onCommit(() => ctx.sink.closeSessions([sessionId], WS_CLOSE.SESSION_EXPIRED, reason));
}

function consumeTicket(ctx: AppContext, t: TicketClaims): void {
  const { db } = ctx;
  if (db.get('select 1 from used_tickets where jti = ?', t.jti)) throw E.unauth('ticket_reused', '이미 쓴 티켓입니다.', true);
  db.run('insert into used_tickets (jti, exp) values (?, ?)', t.jti, t.exp);
}

function verifyPair(ctx: AppContext, ticket: unknown, directory: unknown): { t: TicketClaims; d: DirectoryClaims } {
  const t = ctx.keys.ticket(ticket, ctx.config.aud, ctx.clock.now());
  const d = ctx.keys.directory(directory, ctx.config.aud);
  if (Math.abs(d.dir_issued_at / 1000 - t.iat) > DIR_TICKET_SKEW_S) throw E.unauth('directory_invalid', '티켓과 함께 발급된 명부가 아닙니다.', true);
  if (!d.members.some((m) => m.id.toLowerCase() === t.sub.toLowerCase())) throw E.unauth('user_inactive', '명부에 없는 사용자입니다.');
  return { t, d };
}

function ticketRate(ctx: AppContext, sub: string): void {
  const retry = ctx.limiter.ticket.hit(sub.toLowerCase());
  if (retry !== null) throw E.rate(retry);
}

function userRow(ctx: AppContext, id: string): UserRow | undefined {
  return ctx.db.get<UserRow>('select * from users where id = ?', id);
}

function assertUsable(ctx: AppContext, u: UserRow | undefined): asserts u is UserRow {
  if (!u || u.deleted || u.status !== 'active' || u.temp_password) throw E.unauth('user_inactive', '메신저를 쓸 수 없는 계정입니다.');
  if (u.is_ai) {
    const d = u.delegate_id ? userRow(ctx, u.delegate_id) : undefined;
    if (!d || d.deleted || d.status !== 'active' || d.temp_password || d.is_ai || (d.role !== 'admin' && d.role !== 'editor')) {
      throw E.unauth('user_inactive', 'AI 계정의 위임자가 유효하지 않습니다.');
    }
  }
}

function adminUntil(u: UserRow, reverifiedAt: number): string | null {
  return !u.is_ai && u.role === 'admin' ? iso(reverifiedAt + ADMIN_WINDOW_MS) : null;
}

export function login(ctx: AppContext, body: { ticket: unknown; directory: unknown; client: ClientInfo }) {
  const { t, d } = verifyPair(ctx, body.ticket, body.directory);
  ticketRate(ctx, t.sub);
  applyDirectory(ctx, d);
  const { db } = ctx;
  const sub = t.sub.toLowerCase();
  return db.tx(() => {
    consumeTicket(ctx, t);
    const u = userRow(ctx, sub);
    assertUsable(ctx, u);
    const now = ctx.clock.now();
    const token = SESSION_TOKEN_PREFIX + randomToken(32);
    const sid = randomToken(12);
    db.run(
      `insert into sessions (id, token_hash, user_id, kind, agent, client_version, created_at, last_used_at, reverified_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sid, sha256hex(token), sub, body.client.kind, body.client.agent ?? null, body.client.version, now, now, now,
    );
    if (u.first_login_at == null) {
      db.run('update users set first_login_at = ? where id = ?', now, sub);
      const def = ensureDefaultChannel(ctx);
      joinChannel(ctx, def, sub, 'member');
    }
    db.run('delete from used_tickets where exp < ?', Math.floor(now / 1000) - 600);
    return {
      session_token: token,
      session_id: sid,
      user: userView(u),
      epoch: epoch(ctx),
      expires_at: iso(now + SESSION_IDLE_MS),
      reverify_by: iso(reverifyDeadline(ctx, { reverified_at: now }, !!u.is_ai)),
      admin_until: adminUntil(u, now),
    };
  });
}

export function reverify(ctx: AppContext, actor: Actor, body: { ticket: unknown; directory: unknown }) {
  const { t, d } = verifyPair(ctx, body.ticket, body.directory);
  if (t.sub.toLowerCase() !== actor.id) throw E.unauth('ticket_invalid', '이 세션의 사용자 티켓이 아닙니다.', true);
  ticketRate(ctx, t.sub);
  const applied = applyDirectory(ctx, d);
  const { db } = ctx;
  return db.tx(() => {
    consumeTicket(ctx, t);
    const u = userRow(ctx, actor.id);
    try {
      assertUsable(ctx, u);
    } catch (e) {
      revokeUserSessions(ctx, [actor.id], WS_CLOSE.FORBIDDEN, 'user_inactive');
      throw e;
    }
    const s = db.get<{ revoked_at: number | null }>('select revoked_at from sessions where id = ?', actor.session.id);
    if (!s || s.revoked_at != null) throw E.unauth('session_revoked', '세션이 끝났습니다. 다시 로그인하세요.');
    const now = ctx.clock.now();
    db.run('update sessions set reverified_at = ?, last_used_at = ? where id = ?', now, now, actor.session.id);
    return {
      session_id: actor.session.id,
      user: userView(u),
      reverified_at: iso(now),
      reverify_by: iso(reverifyDeadline(ctx, { reverified_at: now }, !!u.is_ai)),
      admin_until: adminUntil(u, now),
      directory_applied: applied,
    };
  });
}

export function epoch(ctx: AppContext): string {
  return ctx.db.get<{ e: string }>('select instance_epoch as e from workspace where id = 1')!.e;
}

export interface AuthOptions {
  /** 재확인 기한이 지나도 통과(reverify·logout) */
  allowPastDeadline?: boolean;
}

/** 세션 토큰 → 행위자. HTTP와 WebSocket이 함께 쓴다 */
export function authenticate(ctx: AppContext, token: string | null, opts: AuthOptions = {}): Actor {
  if (!token) throw E.unauth('session_missing', '로그인이 필요합니다.', true);
  if (!token.startsWith(SESSION_TOKEN_PREFIX) || token.length > 128) throw E.unauth('session_revoked', '세션이 올바르지 않습니다.', true);
  const { db } = ctx;
  const s = db.get<SessionRow>('select * from sessions where token_hash = ?', sha256hex(token));
  if (!s) throw E.unauth('session_revoked', '세션이 올바르지 않습니다.', true);
  if (s.revoked_at != null) throw E.unauth('session_revoked', '세션이 끝났습니다. 다시 로그인하세요.');
  const now = ctx.clock.now();
  if (now - s.last_used_at > SESSION_IDLE_MS) throw E.unauth('session_expired', '세션이 만료되었습니다. 다시 로그인하세요.');
  const u = userRow(ctx, s.user_id);
  try {
    assertUsable(ctx, u);
  } catch (e) {
    db.tx(() => revokeUserSessions(ctx, [s.user_id], WS_CLOSE.FORBIDDEN, 'user_inactive'));
    throw e;
  }
  if (!opts.allowPastDeadline && now > reverifyDeadline(ctx, s, !!u.is_ai)) {
    throw E.unauth('reverify_required', '다시 확인이 필요합니다. 새 티켓으로 재확인하세요.');
  }
  if (now - s.last_used_at > LAST_USED_GRANULARITY_MS && !db.inTx) {
    db.run('update sessions set last_used_at = ? where id = ?', now, s.id);
    s.last_used_at = now;
  }
  return actorOf(u, s, now);
}

export function actorOf(u: UserRow, s: SessionRow, now: number): Actor {
  const isAi = !!u.is_ai;
  const eff = isAi ? u.effective_role : u.role;
  return {
    id: u.id,
    displayName: u.display_name,
    role: u.role,
    effectiveRole: eff === 'admin' || eff === 'editor' || eff === 'viewer' ? eff : 'viewer',
    isAi,
    caps: new Set(isAi ? (JSON.parse(u.chat_caps) as string[]) : []),
    session: s,
    adminWindow: !isAi && u.role === 'admin' && now - s.reverified_at <= ADMIN_WINDOW_MS,
    clientFeatures: new Set(),
  };
}
