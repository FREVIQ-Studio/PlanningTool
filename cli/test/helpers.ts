// e2e 도우미: 실제 bin(cli/bin/pt.mjs)을 자식 프로세스로 띄워 PGlite PostgREST-lite에 붙인다.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const repo = resolve(__dirname, '..', '..');
export const bin = join(repo, 'cli', 'bin', 'pt.mjs');

// npm test만 실행해도 되도록 번들이 없으면 한 번 빌드한다(npm run cli:test는 항상 새로 빌드)
export function ensureBuilt() {
  if (existsSync(join(repo, 'cli', 'dist', 'pt.mjs'))) return;
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '-c', 'cli/vite.config.ts'], { cwd: repo, stdio: 'pipe' });
  if (r.status !== 0) throw new Error(`CLI 빌드 실패: ${r.stderr}`);
}

export interface RunResult { code: number; out: any; stdout: string; stderr: string }

export function makeHome() {
  const dir = mkdtempSync(join(tmpdir(), 'pt-e2e-'));
  return {
    dir,
    env: {
      PT_CONFIG_DIR: join(dir, 'config'),
      PT_DATA_DIR: join(dir, 'data'),
      PT_TEST_KEYRING_DIR: join(dir, 'keyring'),
      PT_ALLOW_LOCALHOST: '1',
      PT_NONINTERACTIVE: '1',
      PT_NO_OPEN: '1',
      PT_AGENT: '',
    } as Record<string, string>,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function runPt(env: Record<string, string>, args: string[], opts: { stdin?: string; onStderr?: (s: string) => void; cwd?: string } = {}): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      cwd: opts.cwd ?? repo,
      env: { ...process.env, CLAUDECODE: '', CODEX_SANDBOX: '', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; opts.onStderr?.(String(d)); });
    child.on('error', reject);
    child.on('close', (code) => {
      let out: any = null;
      try { out = JSON.parse(stdout.trim().split('\n').pop() ?? 'null'); } catch { /* 표 출력 */ }
      resolvePromise({ code: code ?? -1, out, stdout, stderr });
    });
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}
