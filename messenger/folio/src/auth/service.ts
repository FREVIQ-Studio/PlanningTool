// 로그인과 세션 (docs/design/folio-server-design.md 4.2). supabase-js(auth-js)와 pt CLI가 쓰는 GoTrue 동작만 한다.
// - 비밀번호: bcrypt. pgcrypto crypt()로 만들고 대조한다. 클라우드 GoTrue 해시($2a$10$)를 그대로 받는다.
// - 접근 토큰: HS256 JWT(PostgREST와 같은 비밀). claims는 GoTrue와 같은 이름.
// - 갱신 토큰: 무작위 32바이트. DB에는 SHA-256만 둔다. 쓰면 회전한다. 이미 쓴 토큰이 재사용 허용 시간 뒤에 다시 오면
//   그 세션을 끊는다(토큰 탈취 대비).
// - service_role 키는 만들지 않는다. 관리자 일은 이 모듈 함수를 서버 안에서 직접 부른다.
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { Db, Tx } from '../db/pool';

export class AuthError extends Error {
  constructor(readonly status: number, readonly errorCode: string, message: string) {
    super(message);
  }
  body() {
    return { code: this.status, error_code: this.errorCode, msg: this.message };
  }
}

export const AE = {
  invalidCredentials: () => new AuthError(400, 'invalid_credentials', 'Invalid login credentials'),
  badJwt: (m = 'invalid JWT: unable to parse or verify signature') => new AuthError(403, 'bad_jwt', m),
  noAuth: () => new AuthError(401, 'no_authorization', 'This endpoint requires a valid Bearer token'),
  sessionNotFound: () => new AuthError(403, 'session_not_found', 'Session from session_id claim in JWT does not exist'),
  refreshNotFound: () => new AuthError(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found'),
  refreshReused: () => new AuthError(400, 'refresh_token_already_used', 'Invalid Refresh Token: Already Used'),
  userExists: () => new AuthError(422, 'user_already_exists', 'User already registered'),
  weakPassword: (min: number) => new AuthError(422, 'weak_password', `Password should be at least ${min} characters.`),
  validation: (m: string) => new AuthError(400, 'validation_failed', m),
  signupRejected: () => new AuthError(500, 'unexpected_failure', 'Database error saving new user'),
  otpExpired: () => new AuthError(403, 'otp_expired', 'Email link is invalid or has expired'),
  banned: () => new AuthError(400, 'user_banned', 'User is banned'),
  rateLimited: () => new AuthError(429, 'over_request_rate_limit', 'Request rate limit reached'),
  userNotFound: () => new AuthError(404, 'user_not_found', 'User not found'),
};

export interface AuthOptions {
  jwtSecret: Uint8Array;
  issuer: string;
  accessTtlS: number;
  refreshReuseS: number;
  sessionMaxDays: number;
  passwordMin: number;
  magiclinkTtlS: number;
}

export interface UserRow {
  id: string;
  aud: string | null;
  role: string | null;
  email: string | null;
  email_confirmed_at: Date | null;
  confirmed_at: Date | null;
  last_sign_in_at: Date | null;
  raw_app_meta_data: Record<string, unknown> | null;
  raw_user_meta_data: Record<string, unknown> | null;
  created_at: Date | null;
  updated_at: Date | null;
  banned_until: Date | null;
  deleted_at: Date | null;
  is_anonymous: boolean;
}

export interface AccessClaims {
  sub: string;
  session_id: string;
  role: string;
  aud: string;
  email?: string;
  exp: number;
}

const USER_COLS = `id, aud, role, email, email_confirmed_at, confirmed_at, last_sign_in_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, banned_until, deleted_at, is_anonymous`;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const iso = (d: Date | null) => (d ? d.toISOString() : null);
/** 시간 맞추기용 bcrypt 해시(아무 비밀번호와도 맞지 않는다) */
const DUMMY_HASH = '$2a$10$' + 'N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

export function userJson(u: UserRow, identities: Record<string, unknown>[] = []) {
  return {
    id: u.id,
    aud: u.aud ?? 'authenticated',
    role: u.role ?? 'authenticated',
    email: u.email ?? '',
    email_confirmed_at: iso(u.email_confirmed_at),
    phone: '',
    confirmed_at: iso(u.confirmed_at),
    last_sign_in_at: iso(u.last_sign_in_at),
    app_metadata: u.raw_app_meta_data ?? { provider: 'email', providers: ['email'] },
    user_metadata: u.raw_user_meta_data ?? {},
    identities,
    created_at: iso(u.created_at),
    updated_at: iso(u.updated_at),
    is_anonymous: !!u.is_anonymous,
  };
}

export class AuthService {
  constructor(private readonly db: Db, private readonly o: AuthOptions) {}

  // ── 토큰 ──────────────────────────────────────────────────────────
  private async signAccess(u: UserRow, sessionId: string, method: string): Promise<{ token: string; exp: number }> {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + this.o.accessTtlS;
    const token = await new SignJWT({
      aud: 'authenticated',
      role: 'authenticated',
      email: u.email ?? '',
      phone: '',
      app_metadata: u.raw_app_meta_data ?? {},
      user_metadata: u.raw_user_meta_data ?? {},
      aal: 'aal1',
      amr: [{ method, timestamp: now }],
      session_id: sessionId,
      is_anonymous: false,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(u.id)
      .setIssuer(this.o.issuer)
      .setIssuedAt(now)
      .setExpirationTime(exp)
      .sign(this.o.jwtSecret);
    return { token, exp };
  }

  /** 접근 토큰 검사(서명, 만료, 역할). 세션 존재는 requireSession에서 본다 */
  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.o.jwtSecret, { algorithms: ['HS256'], audience: 'authenticated' });
      if (payload.role !== 'authenticated' || typeof payload.sub !== 'string' || typeof payload.session_id !== 'string') throw new Error('claims');
      return payload as unknown as AccessClaims;
    } catch {
      throw AE.badJwt();
    }
  }

  /** 토큰 + 세션이 살아 있는지 + 사용자가 막히지 않았는지 */
  async requireSession(token: string | null): Promise<{ claims: AccessClaims; user: UserRow }> {
    if (!token) throw AE.noAuth();
    const claims = await this.verifyAccess(token);
    const r = await this.db.query<UserRow & { sid: string | null }>(
      `select ${USER_COLS.split(',').map((c) => 'u.' + c.trim()).join(', ')}, s.id as sid
         from auth.users u left join auth.sessions s on s.id = $2 and s.user_id = u.id and (s.not_after is null or s.not_after > now())
        where u.id = $1`,
      [claims.sub, claims.session_id],
    );
    const u = r.rows[0];
    if (!u || !u.sid) throw AE.sessionNotFound();
    if (u.deleted_at || (u.banned_until && u.banned_until > new Date())) throw AE.banned();
    return { claims, user: u };
  }

  private async identities(c: Pick<Db, 'query'>, uid: string) {
    const r = await c.query<{ id: string; provider_id: string; user_id: string; identity_data: unknown; provider: string; last_sign_in_at: Date | null; created_at: Date | null; updated_at: Date | null; email: string | null }>(
      `select id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at, email from auth.identities where user_id = $1 order by created_at`,
      [uid],
    );
    return r.rows.map((i) => ({
      identity_id: i.id, id: i.provider_id, user_id: i.user_id, identity_data: i.identity_data, provider: i.provider,
      last_sign_in_at: iso(i.last_sign_in_at), created_at: iso(i.created_at), updated_at: iso(i.updated_at), email: i.email,
    }));
  }

  async userResponse(u: UserRow) {
    return userJson(u, await this.identities(this.db, u.id));
  }

  /** 새 세션 + 첫 갱신 토큰 → 세션 응답 */
  private async newSession(c: Tx, u: UserRow, meta: { ip?: string; ua?: string }, method: string) {
    const s = await c.query<{ id: string }>(
      `insert into auth.sessions (user_id, not_after, user_agent, ip) values ($1, now() + make_interval(days => $2), $3, $4) returning id`,
      [u.id, this.o.sessionMaxDays, meta.ua?.slice(0, 300) ?? null, meta.ip ?? null],
    );
    const sessionId = s.rows[0]!.id;
    const refresh = await this.mintRefresh(c, u.id, sessionId, null);
    await c.query(`update auth.users set last_sign_in_at = now(), updated_at = now() where id = $1`, [u.id]);
    const fresh = (await c.query<UserRow>(`select ${USER_COLS} from auth.users where id = $1`, [u.id])).rows[0]!;
    return this.sessionJson(c, fresh, sessionId, refresh, method);
  }

  private async mintRefresh(c: Tx, uid: string, sessionId: string, parent: number | null): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await c.query(`insert into auth.refresh_tokens (token_hash, user_id, session_id, parent) values ($1, $2, $3, $4)`, [sha256(token), uid, sessionId, parent]);
    return token;
  }

  private async sessionJson(c: Tx, u: UserRow, sessionId: string, refresh: string, method: string) {
    const { token, exp } = await this.signAccess(u, sessionId, method);
    return {
      access_token: token,
      token_type: 'bearer',
      expires_in: this.o.accessTtlS,
      expires_at: exp,
      refresh_token: refresh,
      user: userJson(u, await this.identities(c, u.id)),
    };
  }

  // ── 흐름 ──────────────────────────────────────────────────────────
  async passwordGrant(email: unknown, password: unknown, meta: { ip?: string; ua?: string }) {
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) throw AE.validation('missing email or phone');
    return this.db.tx(async (c) => {
      const r = await c.query<UserRow & { ok: boolean }>(
        `select ${USER_COLS}, (encrypted_password is not null and encrypted_password <> ''
                 and extensions.crypt($2, encrypted_password) = encrypted_password) as ok
           from auth.users where lower(email) = lower($1) and deleted_at is null`,
        [email.trim(), password],
      );
      const u = r.rows[0];
      if (!u) {
        // 없는 주소도 bcrypt 한 번만큼 걸리게 해서 가입 여부가 응답 시간으로 드러나지 않게 한다
        await c.query(`select extensions.crypt($1, $2)`, [password, DUMMY_HASH]);
        throw AE.invalidCredentials();
      }
      if (!u.ok) throw AE.invalidCredentials();
      if (u.banned_until && u.banned_until > new Date()) throw AE.banned();
      if (!u.email_confirmed_at) throw new AuthError(400, 'email_not_confirmed', 'Email not confirmed');
      return this.newSession(c, u, meta, 'password');
    });
  }

  async refreshGrant(refreshToken: unknown) {
    if (typeof refreshToken !== 'string' || !refreshToken) throw AE.refreshNotFound();
    // 재사용으로 세션을 끊는 일은 오류 응답과 함께 확정해야 하므로 트랜잭션 밖에서 한다
    let killSession: string | null = null;
    const out = await this.db.tx(async (c) => {
      const r = await c.query<{ id: number; user_id: string; session_id: string; revoked: boolean; updated_at: Date; not_after: Date | null }>(
        `select t.id, t.user_id, t.session_id, t.revoked, t.updated_at, s.not_after
           from auth.refresh_tokens t join auth.sessions s on s.id = t.session_id
          where t.token_hash = $1 for update of t`,
        [sha256(refreshToken)],
      );
      const t = r.rows[0];
      if (!t) throw AE.refreshNotFound();
      if (t.not_after && t.not_after < new Date()) throw AE.refreshNotFound();
      if (t.revoked) {
        const ageS = (Date.now() - t.updated_at.getTime()) / 1000;
        if (ageS > this.o.refreshReuseS) {
          // 재사용 허용 시간 뒤의 재사용: 탈취로 보고 세션을 끊는다
          killSession = t.session_id;
          return null;
        }
      } else {
        await c.query(`update auth.refresh_tokens set revoked = true, updated_at = now() where id = $1`, [t.id]);
      }
      const u = (await c.query<UserRow>(`select ${USER_COLS} from auth.users where id = $1 and deleted_at is null`, [t.user_id])).rows[0];
      if (!u) throw AE.refreshNotFound();
      if (u.banned_until && u.banned_until > new Date()) throw AE.banned();
      const next = await this.mintRefresh(c, u.id, t.session_id, t.id);
      await c.query(`update auth.sessions set refreshed_at = now(), updated_at = now() where id = $1`, [t.session_id]);
      return this.sessionJson(c, u, t.session_id, next, 'password');
    });
    if (out) return out;
    if (killSession) await this.db.query(`delete from auth.sessions where id = $1`, [killSession]);
    throw AE.refreshReused();
  }

  async signup(email: unknown, password: unknown, data: unknown, meta: { ip?: string; ua?: string }) {
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) throw AE.validation('Unable to validate email address: invalid format');
    if (typeof password !== 'string') throw AE.validation('Signup requires a valid password');
    if (password.length < this.o.passwordMin) throw AE.weakPassword(this.o.passwordMin);
    if (Buffer.byteLength(password) > 72) throw AE.validation('Password cannot be longer than 72 characters');
    const metaData = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    const addr = email.trim().toLowerCase();
    return this.db.tx(async (c) => {
      const exists = await c.query(`select 1 from auth.users where lower(email) = $1 and deleted_at is null`, [addr]);
      if (exists.rowCount) throw AE.userExists();
      let u: UserRow;
      try {
        await c.query('savepoint signup');
        // 가입 코드 검사·프로필 생성은 기존 auth.users 트리거가 한다(운영과 같다). 가입 즉시 확인(운영 설정과 같다)
        u = (await c.query<UserRow>(
          `insert into auth.users (instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
           values ('00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, extensions.crypt($2, extensions.gen_salt('bf', 10)), now(),
                   '{"provider":"email","providers":["email"]}', $3::jsonb)
           returning ${USER_COLS}`,
          [addr, password, JSON.stringify(metaData)],
        )).rows[0]!;
        await c.query(
          `insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at)
           values ($1::text, $2::uuid, jsonb_build_object('sub', $1::text, 'email', $3::text, 'email_verified', true, 'phone_verified', false), 'email', now())`,
          [u.id, u.id, addr],
        );
      } catch (e) {
        await c.query('rollback to savepoint signup');
        if ((e as { code?: string }).code === '23505') throw AE.userExists();
        throw AE.signupRejected();
      }
      return this.newSession(c, u, meta, 'password');
    });
  }

  async updatePassword(token: string | null, body: Record<string, unknown>) {
    const { claims, user } = await this.requireSession(token);
    // auth-js는 code_challenge(_method)를 늘 붙인다(PKCE가 아니면 null). 비밀번호 말고는 바꾸지 않는다
    const IGNORED = new Set(['code_challenge', 'code_challenge_method', 'nonce']);
    const keys = Object.keys(body).filter((k) => body[k] !== undefined && body[k] !== null && !IGNORED.has(k));
    if (keys.some((k) => k !== 'password')) throw AE.validation('Only password updates are supported');
    if (typeof body.password !== 'string') return this.userResponse(user);
    await this.setPassword(user.id, body.password, claims.session_id);
    const u = (await this.db.query<UserRow>(`select ${USER_COLS} from auth.users where id = $1`, [user.id])).rows[0]!;
    return this.userResponse(u);
  }

  /** 비밀번호를 바꾸고, keepSession이 아닌 세션은 모두 끊는다(관리자 재설정은 모두 끊는다) */
  async setPassword(uid: string, password: string, keepSession: string | null): Promise<void> {
    if (password.length < this.o.passwordMin) throw AE.weakPassword(this.o.passwordMin);
    if (Buffer.byteLength(password) > 72) throw AE.validation('Password cannot be longer than 72 characters');
    await this.db.tx(async (c) => {
      const r = await c.query(
        `update auth.users set encrypted_password = extensions.crypt($2, extensions.gen_salt('bf', 10)), updated_at = now()
          where id = $1 and deleted_at is null`,
        [uid, password],
      );
      if (!r.rowCount) throw AE.userNotFound();
      await c.query(`delete from auth.sessions where user_id = $1 and ($2::uuid is null or id <> $2::uuid)`, [uid, keepSession]);
    });
  }

  async logout(token: string | null, scope: string) {
    const { claims } = await this.requireSession(token);
    if (scope === 'global') await this.db.query(`delete from auth.sessions where user_id = $1`, [claims.sub]);
    else if (scope === 'others') await this.db.query(`delete from auth.sessions where user_id = $1 and id <> $2`, [claims.sub, claims.session_id]);
    else await this.db.query(`delete from auth.sessions where id = $1`, [claims.session_id]);
  }

  /** CLI 로그인 링크(magiclink): 일회용 해시를 만든다. 원문 해시는 호출자에게만 준다 */
  async generateMagiclink(uid: string): Promise<string> {
    const hash = randomBytes(28).toString('hex');
    await this.db.query(
      `insert into auth.one_time_tokens (user_id, token_type, token_hash, expires_at) values ($1, 'magiclink', $2, now() + make_interval(secs => $3))`,
      [uid, sha256(hash), this.o.magiclinkTtlS],
    );
    return hash;
  }

  async verifyMagiclink(type: unknown, tokenHash: unknown, meta: { ip?: string; ua?: string }) {
    if (type !== 'magiclink' || typeof tokenHash !== 'string' || !tokenHash) throw AE.validation('Only magiclink token_hash verification is supported');
    return this.db.tx(async (c) => {
      const r = await c.query<{ user_id: string }>(
        `update auth.one_time_tokens set used_at = now()
          where token_hash = $1 and token_type = 'magiclink' and used_at is null and expires_at > now()
          returning user_id`,
        [sha256(tokenHash)],
      );
      const t = r.rows[0];
      if (!t) throw AE.otpExpired();
      const u = (await c.query<UserRow>(`select ${USER_COLS} from auth.users where id = $1 and deleted_at is null`, [t.user_id])).rows[0];
      if (!u) throw AE.otpExpired();
      if (u.banned_until && u.banned_until > new Date()) throw AE.banned();
      return this.newSession(c, u, meta, 'otp');
    });
  }

  /** 관리자 삭제(GoTrue admin.deleteUser와 같이 행을 지운다. 세션·신원은 함께 지워진다) */
  async deleteUser(uid: string): Promise<void> {
    const r = await this.db.query(`delete from auth.users where id = $1`, [uid]);
    if (!r.rowCount) throw AE.userNotFound();
  }

  async findUserById(uid: string): Promise<UserRow | null> {
    return (await this.db.query<UserRow>(`select ${USER_COLS} from auth.users where id = $1`, [uid])).rows[0] ?? null;
  }

  async findUserByEmail(email: string): Promise<UserRow | null> {
    return (await this.db.query<UserRow>(`select ${USER_COLS} from auth.users where lower(email) = lower($1) and deleted_at is null`, [email])).rows[0] ?? null;
  }

  /** 오래된 기록 정리: 만료 세션, 쓴 지 오래된 갱신 토큰, 지난 일회용 토큰 */
  async sweep(): Promise<void> {
    await this.db.query(`delete from auth.sessions where not_after < now()`);
    await this.db.query(`delete from auth.refresh_tokens where revoked and updated_at < now() - interval '1 day'`);
    await this.db.query(`delete from auth.one_time_tokens where expires_at < now() - interval '1 day'`);
  }
}
