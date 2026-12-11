// 앱 설치 파일에 넣을 pt 단일 실행 파일(Node SEA)을 만든다. (DESIGN-ai-cli 3장, 0.5.1)
//   node scripts/build-cli-sea.mjs
// 결과: cli/dist-sea/bin/{pt.exe, keyring.node, planningtool.cmd}
//   pt.exe        이 빌드의 node 실행 파일 + CJS 번들(cli/dist-sea/pt.cjs)
//   keyring.node  @napi-rs/keyring 네이티브 바인딩. SEA에는 node_modules가 없어 pt.exe 옆에서 process.dlopen으로 연다.
// 앱 기본 서버(VITE_SUPABASE_URL·VITE_SUPABASE_PUBLISHABLE_KEY, 둘 다 공개 값)를 번들에 넣어
// 인자 없는 `pt auth login`이 앱과 같은 서버로 로그인하게 한다. 값은 출력하지 않는다.
import { copyFileSync, mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.mjs';
import { backendOf, serverEndpointOf } from './gen-csp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'cli', 'dist-sea');
const bin = join(out, 'bin');

export function seaConfig(main, output) {
  return { main, output, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false };
}

export function defaultServer(env) {
  const server = backendOf(env) === 'server';
  // 서버 모드 앱(Folio 서버 설계 4.7): 주소는 연결 정보의 첫 주소, 고정 CA 연결 정보도 넣는다(공개 값)
  const ep = server ? serverEndpointOf(env.VITE_APP_SERVER_ENDPOINT) : null;
  const url = server ? new URL(ep.urls[0]).origin : env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) return null;
  if (!/^https:\/\//.test(url)) throw new Error('VITE_SUPABASE_URL은 https:// 주소여야 합니다.');
  if (/^sb_secret_|service_role/i.test(key) || (/^eyJ/.test(key) && jwtRole(key) !== 'anon')) throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY에 비밀 키가 들어 있습니다.');
  return ep ? { url, key, endpoint: { urls: ep.urls.map((u) => new URL(u).origin), tls: ep.tls } } : { url, key };
}

function jwtRole(key) {
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role ?? null; } catch { return null; }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('pt.exe는 Windows에서만 만듭니다.');
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 25 || (maj === 25 && min < 5)) throw new Error(`Node ${process.versions.node}: SEA 빌드(--build-sea)에는 Node 25.5 이상이 필요합니다.`);
  const server = defaultServer(loadEnv(root));
  if (!server) console.warn('경고: .env.local에 VITE_SUPABASE_URL·VITE_SUPABASE_PUBLISHABLE_KEY가 없어 pt auth login 기본 서버 없이 만듭니다.');

  rmSync(out, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });

  const { build } = await import('vite');
  await build({
    configFile: join(root, 'cli', 'vite.config.ts'),
    logLevel: 'warn',
    define: { __PT_DEFAULT_SERVER__: JSON.stringify(server) },
    build: {
      outDir: 'cli/dist-sea',
      emptyOutDir: false,
      rollupOptions: { output: { entryFileNames: 'pt.cjs', codeSplitting: false, format: 'cjs' } },
    },
  });

  const cfgPath = join(out, 'sea-config.json');
  writeFileSync(cfgPath, JSON.stringify(seaConfig(join(out, 'pt.cjs'), join(bin, 'pt.exe')), null, 2));
  const r = spawnSync(process.execPath, ['--build-sea', cfgPath], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`node --build-sea 실패 (코드 ${r.status})`);

  const req = createRequire(join(root, 'package.json'));
  const nativeDir = dirname(req.resolve('@napi-rs/keyring-win32-x64-msvc/package.json'));
  copyFileSync(join(nativeDir, 'keyring.win32-x64-msvc.node'), join(bin, 'keyring.node'));
  writeFileSync(join(bin, 'planningtool.cmd'), '@echo off\r\n"%~dp0pt.exe" %*\r\n');

  const v = spawnSync(join(bin, 'pt.exe'), ['version'], { encoding: 'utf8' });
  const env = (() => { try { return JSON.parse(v.stdout); } catch { return null; } })();
  if (v.status !== 0 || !env?.ok) throw new Error(`만든 pt.exe가 실행되지 않습니다: ${v.stdout || v.stderr}`);
  const mb = (statSync(join(bin, 'pt.exe')).size / 1048576).toFixed(1);
  console.log(`pt.exe ${env.data.cli_version} (node ${env.data.node}, ${mb}MB, 기본 서버 ${server ? '있음' : '없음'}) → ${bin}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
