// 프로필·설정 파일 (docs/DESIGN-ai-cli.md 5.2). 비밀은 여기에 두지 않는다(키링).
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PtError, usage } from './errors';
import { registerEndpoint, type ServerEndpoint } from './http';

export interface Profile {
  url: string;
  key: string;
  user_id?: string;
  kind?: 'human' | 'ai';
  read_only?: boolean;
  display_name?: string;
  /** 서버 PC의 Folio 서버: 연결 정보(주소·루트 인증서, 공개 값). url은 urls[0]의 원본이다 */
  endpoint?: ServerEndpoint;
}
export interface Settings {
  egress_warn_mb?: number;
  egress_block_mb?: number;
}
export interface ConfigFile {
  default?: string;
  profiles: Record<string, Profile>;
  settings?: Settings;
}

export function configDir(): string {
  if (process.env.PT_CONFIG_DIR) return process.env.PT_CONFIG_DIR;
  const base = process.env.APPDATA ?? join(homedir(), '.config');
  return join(base, 'PlanningTool');
}

export function dataDir(): string {
  if (process.env.PT_CONFIG_DIR) return join(process.env.PT_CONFIG_DIR, 'local');
  const base = process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  return join(base, 'PlanningTool', 'cli');
}

const file = () => join(configDir(), 'cli.json');

// Windows에서는 다른 pt 프로세스가 같은 설정 파일로 rename하는 순간 읽기·rename이 EPERM·EACCES·EBUSY로
// 잠깐 실패한다(동시에 뜬 두 pt가 프로필을 쓸 때). 그 오류만 짧게 다시 시도한다.
const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY']);
export function retryTransient<T>(fn: () => T, tries = 40): T {
  for (let i = 1; ; i++) {
    try { return fn(); } catch (e) {
      if (i >= tries || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(5 * i, 50));
    }
  }
}

export function loadConfig(): ConfigFile {
  let text: string;
  try { text = retryTransient(() => readFileSync(file(), 'utf8')); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { profiles: {} };
    throw e;
  }
  try {
    const v = JSON.parse(text) as ConfigFile;
    if (!v || typeof v !== 'object' || typeof v.profiles !== 'object') throw new Error('bad');
    return v;
  } catch {
    throw new PtError('USAGE', `설정 파일을 읽을 수 없습니다: ${file()}`);
  }
}

export function saveConfig(c: ConfigFile): void {
  mkdirSync(configDir(), { recursive: true });
  const tmp = `${file()}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { flag: 'wx' });
    retryTransient(() => renameSync(tmp, file()));
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function allowLocalhost(): boolean {
  return process.env.PT_ALLOW_LOCALHOST === '1';
}

export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  } catch { return false; }
}

// HTTPS 원본만. 로컬 시험은 PT_ALLOW_LOCALHOST=1일 때 http://127.0.0.1·localhost
export function validateServer(url: string, key: string): { url: string; key: string } {
  let u: URL | undefined;
  try { u = new URL(url); } catch { /* 아래에서 거절 */ }
  const local = u && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  const okProto = u && (u.protocol === 'https:' || (local && allowLocalhost() && u.protocol === 'http:'));
  if (!u || !okProto || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    throw usage('서버 주소는 https://<ref>.supabase.co 또는 https://<서버 주소>:<포트> 형태의 원본 URL이어야 합니다.');
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && !isAnonJwt(key) && !(local && allowLocalhost() && /^[A-Za-z0-9._-]{8,}$/.test(key))) {
    throw usage('Supabase publishable 키(sb_publishable_… 또는 이전 anon 키)를 넣으세요. secret·관리자 키는 쓰지 않습니다.');
  }
  return { url: u.origin, key };
}

// 이전 형식 공개 키(anon JWT). 앱이 이 형식을 쓰는 팀이 있다. role이 anon일 때만 받는다(관리자 키 거절).
export function isAnonJwt(key: string): boolean {
  const m = /^eyJ[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/.exec(key);
  if (!m) return false;
  try { return (JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')) as { role?: unknown }).role === 'anon'; } catch { return false; }
}

export function profileName(explicit?: string): string {
  return explicit ?? process.env.PT_PROFILE ?? loadConfig().default ?? 'default';
}

/** 연결 정보가 있는 프로필이면 그 원본으로 가는 요청을 고정 CA로 보내게 등록한다 */
export function useProfile(p: Profile | undefined): Profile | undefined {
  if (p?.endpoint) registerEndpoint(p.url, p.endpoint);
  return p;
}

export function getProfile(name: string): Profile | undefined {
  return useProfile(loadConfig().profiles[name]);
}

export function putProfile(name: string, p: Profile, makeDefault: boolean): void {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) throw usage('프로필 이름은 영문·숫자·_·- 40자 이하입니다.');
  const c = loadConfig();
  c.profiles[name] = p;
  useProfile(p);
  if (makeDefault || !c.default) c.default = name;
  saveConfig(c);
}

export function removeProfileUser(name: string): void {
  const c = loadConfig();
  const p = c.profiles[name];
  if (!p) return;
  delete p.user_id;
  delete p.display_name;
  saveConfig(c);
}
