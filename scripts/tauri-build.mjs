import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.mjs';
import { cspForEnv, cspTarget } from './gen-csp.mjs';
import { updaterBuildConfig } from './lib/updater.mjs';
import { cliResources } from './lib/cli-bundle.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = loadEnv(root);
// VITE_APP_BACKEND=server면 Folio 서버 모드(원격 출처 없음), 아니면 cloud(Supabase 프로젝트 한 곳)
const csp = cspForEnv(env);
const updater = updaterBuildConfig(JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')), process.env);
if (updater.warning) console.warn(updater.warning);
// 앱에 넣을 CLI(pt.exe)를 먼저 만든다 (scripts/build-cli-sea.mjs)
const sea = spawnSync(process.execPath, [join(root, 'scripts', 'build-cli-sea.mjs')], { cwd: root, stdio: 'inherit' });
if (sea.status !== 0) { console.error('pt.exe(CLI 단일 실행 파일)를 만들지 못했습니다.'); process.exit(sea.status ?? 1); }
const bundle = { ...(updater.bundle ?? {}), resources: cliResources(root) };
const work = mkdtempSync(join(tmpdir(), 'planningtool-csp-'));
try {
  if (process.platform === 'win32' && process.arch === 'x64') {
    const stage = join(work,'studio');
    const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-File',
      join(root,'scripts','studio-runtime.ps1'), '-Destination', stage], { windowsHide:true, stdio:'inherit' });
    if (result.status !== 0) throw Error('llama.cpp 검증 실패');
    bundle.resources[join(stage,'runtime').replaceAll('\\','/')] = 'runtime/';
  }
  const config = join(work, 'tauri.conf.json');
  writeFileSync(config, JSON.stringify({ app: { security: { csp } }, bundle }));
  const tauri = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  const result = spawnSync(process.execPath, [tauri, 'build', '--config', config, ...process.argv.slice(2)], {
    cwd: root, env: { ...process.env, PLANNINGTOOL_CSP_URL: cspTarget(env) }, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally { rmSync(work, { recursive: true }); }
