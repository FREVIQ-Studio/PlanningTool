// 메신저 서버 단일 실행 파일(Node SEA)을 만든다. (설계 12.1, 0단계 결과: Node 26 SEA 안에서 node:sqlite·WAL·FTS5·백업 동작 확인)
//   node messenger/server/scripts/build-sea.mjs        (또는 messenger/server에서 npm run build:sea)
// 결과: messenger/server/dist-sea/bin/folio-messenger.exe
//   서버와 백업 서비스가 같은 exe를 쓴다. 교체할 때는 두 Node 서비스를 모두 멈춘 뒤 바꾼다(0단계 결과 6).
// 비밀은 넣지 않는다: 설정(config.json)과 프록시 비밀 파일은 설치 폴더 밖 데이터 폴더에서 읽는다.
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = fileURLToPath(new URL('..', import.meta.url));
const messengerDir = join(serverDir, '..');
const out = join(serverDir, 'dist-sea');
const bin = join(out, 'bin');
const exeName = process.platform === 'win32' ? 'folio-messenger.exe' : 'folio-messenger';

export function seaConfig(main, output) {
  return { main, output, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false };
}

async function main() {
  const [maj] = process.versions.node.split('.').map(Number);
  if (maj < 26) throw new Error(`Node ${process.versions.node}: 서버는 Node 26(node:sqlite, --build-sea)으로 만든다.`);

  rmSync(out, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });

  const { build } = await import('vite');
  await build({
    configFile: false,
    root: messengerDir,
    logLevel: 'warn',
    publicDir: false,
    resolve: {
      alias: [
        { find: /^@folio\/messenger-protocol\/node$/, replacement: join(messengerDir, 'protocol', 'src', 'node.ts') },
        { find: /^@folio\/messenger-protocol$/, replacement: join(messengerDir, 'protocol', 'src', 'index.ts') },
      ],
    },
    ssr: { noExternal: true, target: 'node' },
    build: {
      ssr: join(serverDir, 'src', 'main.ts'),
      outDir: out,
      emptyOutDir: false,
      target: 'node26',
      minify: false,
      sourcemap: false,
      rollupOptions: { output: { entryFileNames: 'folio-messenger.cjs', codeSplitting: false, format: 'cjs' } },
    },
  });

  const cfgPath = join(out, 'sea-config.json');
  writeFileSync(cfgPath, JSON.stringify(seaConfig(join(out, 'folio-messenger.cjs'), join(bin, exeName)), null, 2));
  const r = spawnSync(process.execPath, ['--build-sea', cfgPath], { cwd: serverDir, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`node --build-sea 실패 (코드 ${r.status})`);

  const v = spawnSync(join(bin, exeName), ['version'], { encoding: 'utf8' });
  const info = (() => {
    try {
      return JSON.parse(v.stdout);
    } catch {
      return null;
    }
  })();
  if (v.status !== 0 || !info?.ok) throw new Error(`만든 ${exeName}가 실행되지 않습니다: ${v.stdout || v.stderr}`);
  const mb = (statSync(join(bin, exeName)).size / 1048576).toFixed(1);
  console.log(`${exeName} ${info.version} (node ${info.node}, sqlite ${info.sqlite}, ${mb}MB) → ${bin}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
