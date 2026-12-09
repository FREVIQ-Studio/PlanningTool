// @vitest-environment node
// 앱에 들어가는 단일 실행 파일(cli/dist-sea/bin/pt.exe) 점검. node scripts/build-cli-sea.mjs(또는 npm run build) 뒤에만 돈다.
// 새 PowerShell 창(Windows PowerShell 5.1, 실행 정책 Restricted)에서도 .exe라 막히지 않는지 함께 본다.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repo } from './helpers';

const exe = join(repo, 'cli', 'dist-sea', 'bin', 'pt.exe');
const built = process.platform === 'win32' && existsSync(exe);
const home = mkdtempSync(join(tmpdir(), 'pt-sea-'));
const env = { ...process.env, PT_CONFIG_DIR: join(home, 'config'), PT_DATA_DIR: join(home, 'data'), PT_NONINTERACTIVE: '1', CLAUDECODE: '' };

function run(args: string[]) {
  const r = spawnSync(exe, args, { encoding: 'utf8', env, timeout: 60_000 });
  return { code: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop() || 'null'), stdout: r.stdout };
}

describe.skipIf(!built)('pt.exe (Node SEA)', () => {
  it('--version·help --json·auth status가 node_modules 없이 돈다', () => {
    let r = run(['--version']);
    expect(r.code).toBe(0);
    expect(r.out.data.cli_version).toMatch(/^\d+\.\d+\.\d+$/);
    r = run(['help', '--json']);
    expect(r.code).toBe(0);
    expect(r.out.data.commands.length).toBeGreaterThan(100);
    r = run(['auth', 'status']);
    expect(r.code).toBe(0);
    expect(r.out.data).toHaveProperty('bundled_server');
  });

  it('같은 폴더의 keyring.node로 자격 증명 저장소를 연다', () => {
    const r = run(['__selftest']);
    expect(r.out, r.stdout).toMatchObject({ ok: true, keyring: true });
  });

  it('__path status는 PATH를 바꾸지 않고 상태만 낸다', () => {
    const r = run(['__path', 'status', join(home, 'not-on-path')]);
    expect(r.out).toMatchObject({ ok: true, registered: false, changed: false, sea: true });
  });

  it('Restricted 실행 정책의 새 PowerShell 창에서도 실행된다', () => {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Restricted', '-Command', `& '${exe}' --version`], { encoding: 'utf8', env, timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim()).ok).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });
});
