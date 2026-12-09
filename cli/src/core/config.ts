// 프로필·설정 파일 (docs/DESIGN-ai-cli.md 5.2). 비밀은 여기에 두지 않는다(키링).
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PtError, usage } from './errors';

export interface Profile {
  url: string;
  key: string;
  user_id?: string;
  kind?: 'human' | 'ai';
  read_only?: boolean;
  display_name?: string;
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

export function loadConfig(): ConfigFile {
  let text: string;
  try { text = readFileSync(file(), 'utf8'); } catch (e) {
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
    renameSync(tmp, file());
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
    throw usage('서버 주소는 https://<ref>.supabase.co 형태의 원본 URL이어야 합니다.');
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && !(local && allowLocalhost() && /^[A-Za-z0-9._-]{8,}$/.test(key))) {
    throw usage('Supabase publishable 키(sb_publishable_…)를 넣으세요. secret 키는 쓰지 않습니다.');
  }
  return { url: u.origin, key };
}

export function profileName(explicit?: string): string {
  return explicit ?? process.env.PT_PROFILE ?? loadConfig().default ?? 'default';
}

export function getProfile(name: string): Profile | undefined {
  return loadConfig().profiles[name];
}

export function putProfile(name: string, p: Profile, makeDefault: boolean): void {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) throw usage('프로필 이름은 영문·숫자·_·- 40자 이하입니다.');
  const c = loadConfig();
  c.profiles[name] = p;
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
