// 세션: 키링에 {access_token, refresh_token, expires_at}, 갱신은 파일 잠금 안에서 (docs/DESIGN-ai-cli.md 5.2·5.3)
import { join } from 'node:path';
import { configDir, getProfile, putProfile, removeProfileUser, type Profile } from './config';
import { PtError } from './errors';
import { http, parseJson } from './http';
import { openVault, tokenStore } from './keyring';
import { withFileLock } from './lock';

export interface StoredSession { access_token: string; refresh_token: string; expires_at: number; user_id: string }
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const lockPath = () => join(configDir(), 'cli-auth.lock');
const nsFor = (p: Profile, userId: string) => `${new URL(p.url).host}/${userId}`;

function loginRequired(profile: string) {
  return new PtError('AUTH', `로그인이 필요합니다. pt auth login --profile ${profile}을 실행하세요.`, {
    next: [{ command: 'auth.login', args: { profile }, cli: `pt auth login --profile ${profile}` }],
  });
}

function asSession(v: unknown): StoredSession | null {
  const s = v as Record<string, unknown> | null;
  const user = s?.user as Record<string, unknown> | undefined;
  if (!s || typeof s.access_token !== 'string' || typeof s.refresh_token !== 'string' || !/^[\x21-\x7e]+$/.test(s.refresh_token)) return null;
  const id = typeof user?.id === 'string' ? user.id : typeof s.user_id === 'string' ? s.user_id : null;
  if (!id || !UUID_RE.test(id)) return null;
  const exp = typeof s.expires_at === 'number' ? s.expires_at : Math.floor(Date.now() / 1000) + Number(s.expires_in ?? 3600);
  return { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: exp, user_id: id };
}

async function authPost(p: Profile, path: string, body: unknown, token?: string) {
  const r = await http(p.url, path, {
    method: 'POST',
    headers: { apikey: p.key, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    timeoutMs: 15_000,
  });
  return { status: r.status, body: parseJson(r.text) as Record<string, unknown> | null };
}

function authFailure(status: number, body: Record<string, unknown> | null, fallback: string): PtError {
  const code = String(body?.error_code ?? body?.code ?? '');
  if (status === 429 || code === 'over_request_rate_limit') return new PtError('LIMIT', '로그인 시도가 너무 많습니다. 잠시 뒤 다시 하세요.', { reason: 'rate' });
  if (code === 'invalid_credentials' || code === 'invalid_grant') return new PtError('AUTH', '이메일 또는 비밀번호가 맞지 않습니다.');
  if (code === 'email_not_confirmed') return new PtError('AUTH', '이메일 인증이 끝나지 않은 계정입니다.');
  return new PtError('AUTH', fallback);
}

function persist(profileName: string, p: Profile, s: StoredSession) {
  tokenStore(openVault(p.url), nsFor(p, s.user_id)).write(JSON.stringify(s));
  if (p.user_id && p.user_id !== s.user_id) tokenStore(openVault(p.url), nsFor(p, p.user_id)).clear();
  putProfile(profileName, { ...p, user_id: s.user_id }, false);
}

export async function loginWithPassword(profileName: string, p: Profile, email: string, password: string): Promise<StoredSession> {
  const r = await authPost(p, '/auth/v1/token?grant_type=password', { email, password });
  const s = r.status === 200 ? asSession(r.body) : null;
  if (!s) throw authFailure(r.status, r.body, '로그인에 실패했습니다.');
  await withFileLock(lockPath(), async () => persist(profileName, p, s));
  return s;
}

export async function loginWithTokenHash(profileName: string, p: Profile, tokenHash: string): Promise<StoredSession> {
  const r = await authPost(p, '/auth/v1/verify', { type: 'magiclink', token_hash: tokenHash });
  const s = r.status === 200 ? asSession(r.body) : null;
  if (!s) throw authFailure(r.status, r.body, '앱 승인 로그인 토큰을 확인하지 못했습니다. 다시 시도하세요.');
  await withFileLock(lockPath(), async () => persist(profileName, p, s));
  return s;
}

// 유효한 접근 토큰. 만료 60초 전이면 잠금을 잡고 키링에서 최신 값을 다시 읽어 갱신한다.
export async function accessToken(profileName: string, force = false): Promise<{ token: string; userId: string; secrets: string[] }> {
  const p = getProfile(profileName);
  if (!p?.user_id) throw loginRequired(profileName);
  const read = () => {
    const raw = tokenStore(openVault(p.url), nsFor(p, p.user_id!)).read();
    return raw ? asSession(parseJson(raw)) : null;
  };
  const fresh = (s: StoredSession | null) => s && s.expires_at * 1000 > Date.now() + 60_000;
  let s = read();
  if (!s) throw loginRequired(profileName);
  if (!force && fresh(s)) return { token: s.access_token, userId: s.user_id, secrets: [s.access_token, s.refresh_token] };
  const stale = s.access_token;
  s = await withFileLock(lockPath(), async () => {
    const cur = read();
    if (!cur) throw loginRequired(profileName);
    if (cur.access_token !== stale && fresh(cur)) return cur;  // 다른 프로세스가 갱신했다
    const r = await authPost(p, '/auth/v1/token?grant_type=refresh_token', { refresh_token: cur.refresh_token });
    const next = r.status === 200 ? asSession(r.body) : null;
    if (!next || next.user_id !== cur.user_id) {
      if (r.status === 400 || r.status === 401) throw loginRequired(profileName);
      throw authFailure(r.status, r.body, '로그인 갱신에 실패했습니다.');
    }
    tokenStore(openVault(p.url), nsFor(p, next.user_id)).write(JSON.stringify(next));
    return next;
  });
  return { token: s.access_token, userId: s.user_id, secrets: [s.access_token, s.refresh_token] };
}

export async function logout(profileName: string): Promise<{ logged_out: boolean; user_id: string | null }> {
  const p = getProfile(profileName);
  if (!p?.user_id) return { logged_out: false, user_id: null };
  const userId = p.user_id;
  await withFileLock(lockPath(), async () => {
    const store = tokenStore(openVault(p.url), nsFor(p, userId));
    const raw = store.read();
    const s = raw ? asSession(parseJson(raw)) : null;
    if (s) {
      try { await authPost(p, '/auth/v1/logout?scope=local', {}, s.access_token); } catch { /* 서버 실패와 무관하게 지운다 */ }
    }
    store.clear();
    removeProfileUser(profileName);
  });
  return { logged_out: true, user_id: userId };
}

export async function changePassword(profileName: string, password: string): Promise<void> {
  const p = getProfile(profileName)!;
  const { token } = await accessToken(profileName);
  const r = await http(p.url, '/auth/v1/user', {
    method: 'PUT', headers: { apikey: p.key, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ password }), timeoutMs: 15_000, write: true,
  });
  if (r.status !== 200) {
    const body = parseJson(r.text) as Record<string, unknown> | null;
    if (body?.error_code === 'weak_password') throw new PtError('INVALID', '비밀번호가 너무 약합니다.');
    if (body?.error_code === 'same_password') throw new PtError('INVALID', '이전과 다른 비밀번호를 쓰세요.');
    throw new PtError('INTERNAL', '비밀번호를 바꾸지 못했습니다.', { outcome: 'unknown' });
  }
}
