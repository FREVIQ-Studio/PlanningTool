// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLI_BIN_FILES, cliResources } from './lib/cli-bundle.mjs';
import { defaultServer, seaConfig } from './build-cli-sea.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('앱 설치 파일의 CLI(pt.exe)', () => {
  it('리소스는 설치 폴더 bin\\ 아래로 간다', () => {
    const map = cliResources('C:\\repo', { check: false });
    expect(Object.values(map)).toEqual(CLI_BIN_FILES.map((n) => `bin/${n}`));
    expect(Object.keys(map)[0]).toBe('C:/repo/cli/dist-sea/bin/pt.exe');
    expect(() => cliResources(join(root, 'no-such-dir'))).toThrow(/build-cli-sea/);
  });

  it('기본 서버는 https URL과 publishable 키만 받는다', () => {
    expect(defaultServer({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_a' }))
      .toEqual({ url: 'https://x.supabase.co', key: 'sb_publishable_a' });
    expect(defaultServer({})).toBeNull();
    expect(() => defaultServer({ VITE_SUPABASE_URL: 'http://x', VITE_SUPABASE_PUBLISHABLE_KEY: 'k' })).toThrow(/https/);
    expect(() => defaultServer({ VITE_SUPABASE_URL: 'https://x', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_x' })).toThrow(/비밀/);
    const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.c2ln`;
    expect(defaultServer({ VITE_SUPABASE_URL: 'https://x', VITE_SUPABASE_PUBLISHABLE_KEY: jwt('anon') })).not.toBeNull();
    expect(() => defaultServer({ VITE_SUPABASE_URL: 'https://x', VITE_SUPABASE_PUBLISHABLE_KEY: jwt('supabase_admin') })).toThrow(/비밀/);
  });

  it('서버 모드 앱의 pt는 연결 정보(고정 CA)를 함께 넣는다', () => {
    const ca = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----';
    const ep = { urls: ['https://203.0.113.5:8443/', 'https://192.168.0.10:8443'], tls: { mode: 'pinned', ca_pem: [ca] }, updated_at: '2026-12-12T00:00:00Z' };
    const env = { VITE_APP_BACKEND: 'server', VITE_APP_SERVER_ENDPOINT: JSON.stringify(ep), VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_a', VITE_SUPABASE_URL: 'https://x.supabase.co' };
    expect(defaultServer(env)).toEqual({
      url: 'https://203.0.113.5:8443', key: 'sb_publishable_a',
      endpoint: { urls: ['https://203.0.113.5:8443', 'https://192.168.0.10:8443'], tls: { mode: 'pinned', ca_pem: [ca] } },
    });
    expect(() => defaultServer({ ...env, VITE_APP_SERVER_ENDPOINT: 'nope' })).toThrow();
  });

  it('SEA 설정은 경고 없이 스냅숏·코드 캐시 없이 만든다', () => {
    expect(seaConfig('a.cjs', 'pt.exe')).toEqual({ main: 'a.cjs', output: 'pt.exe', disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false });
  });

  it('NSIS 훅이 설치 시 PATH 등록, 제거 시 해제하고 실행 중 pt.exe를 비켜 둔다', () => {
    const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    const hooks = conf.bundle.windows.nsis.installerHooks;
    expect(existsSync(join(root, 'src-tauri', hooks))).toBe(true);
    const nsh = readFileSync(join(root, 'src-tauri', hooks), 'utf8');
    for (const m of ['NSIS_HOOK_PREINSTALL', 'NSIS_HOOK_POSTINSTALL', 'NSIS_HOOK_PREUNINSTALL', 'NSIS_HOOK_POSTUNINSTALL']) expect(nsh).toContain(`!macro ${m}`);
    expect(nsh).toContain('__path add "$INSTDIR\\bin"');
    expect(nsh).toContain('__path remove "$INSTDIR\\bin"');
    expect(nsh).toContain('Rename "$INSTDIR\\bin\\pt.exe" "$INSTDIR\\bin\\pt.exe.old"');
  });

  it('앱·CLI 버전이 같다', () => {
    const v = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    expect(JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version).toBe(v);
    expect(JSON.parse(readFileSync(join(root, 'cli', 'package.json'), 'utf8')).version).toBe(v);
    expect(readFileSync(join(root, 'cli', 'src', 'core', 'envelope.ts'), 'utf8')).toContain(`CLI_VERSION = '${v}'`);
  });
});
