// 빌드 전(--env)과 설치 파일·번들 생성 후(--bundle)에 비밀 키가 섞였는지 검사한다.
//   --env    : 앱 번들에 들어갈 환경 파일(.env, .env.local, .env.production)의 VITE_ 값, cli/** 소스, messenger/** 소스
//   --bundle : dist/ 와 src-tauri/target/release/bundle/ 아래 모든 파일, 앱 exe, CLI 번들(cli/dist-sea/pt.cjs),
//              메신저 서버 번들(messenger/server/dist-sea/folio-messenger.cjs)
// 값은 출력하지 않고 파일과 위치만 알린다.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCliSecrets, findSecrets } from './lib/secrets.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? '--env';
let failed = 0;
let checked = 0;

function report(file, hits) {
  for (const h of hits) {
    console.error(`✗ ${relative(root, file)} (위치 ${h.index}): ${h.kind} — 앱·설치 파일에 들어가면 안 됩니다.`);
    failed++;
  }
}

if (mode === '--env') {
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    const p = join(root, name);
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const t = line.trim();
      if (!t || t.startsWith('#')) return;
      const key = t.slice(0, t.indexOf('=')).trim();
      // 번들에는 VITE_ 값만 들어간다. 그중에도 허용 목록만 (vite.config.ts envPrefix)
      if (!key.startsWith('VITE_')) return;
      checked++;
      const hits = findSecrets(t);
      if (hits.length) report(`${p}:${i + 1}`, hits.map((h) => ({ ...h, index: `${key}` })));
      if (key === 'VITE_SUPABASE_PUBLISHABLE_KEY' && !/^sb_publishable_/.test(t.slice(t.indexOf('=') + 1).trim().replace(/^["']|["']$/g, ''))
          && !/^eyJ/.test(t.slice(t.indexOf('=') + 1).trim())) {
        console.error(`! ${name}:${i + 1} VITE_SUPABASE_PUBLISHABLE_KEY가 sb_publishable_ 형식이 아닙니다. 대시보드의 Publishable key를 넣었는지 확인하세요.`);
      }
    });
  }
  // CLI 소스(cli/**, 빌드 결과·의존성 제외)에 관리자 자격 증명이 없어야 한다 (DESIGN-ai-cli 6.4)
  const cli = join(root, 'cli');
  if (existsSync(cli)) {
    for (const name of readdirSync(cli, { recursive: true })) {
      if (/^(?:dist|dist-sea|node_modules)(?:[\\/]|$)/.test(name)) continue;
      const file = join(cli, name);
      if (!statSync(file).isFile() || !/\.(?:[cm]?[jt]sx?|json|toml|md|ps1)$/.test(name)) continue;
      checked++;
      report(file, findCliSecrets(readFileSync(file, 'utf8')));
    }
  }
  // 메신저 소스(messenger/**, 빌드 결과·의존성 제외)에 세션 토큰·개인 키·service 키가 없어야 한다 (messenger-design 9.3)
  const messenger = join(root, 'messenger');
  if (existsSync(messenger)) {
    for (const name of readdirSync(messenger, { recursive: true })) {
      if (/(?:^|[\\/])(?:dist|dist-sea|node_modules)(?:[\\/]|$)/.test(name)) continue;
      const file = join(messenger, name);
      if (!statSync(file).isFile() || !/\.(?:[cm]?[jt]sx?|json|toml|md|ps1|pem|key|txt|ya?ml|snap)$/.test(name)) continue;
      checked++;
      report(file, findSecrets(readFileSync(file, 'utf8')));
    }
  }
} else if (mode === '--bundle') {
  const dirs = [join(root, 'dist'), join(root, 'src-tauri', 'target', 'release', 'bundle')];
  const exe = join(root, 'src-tauri', 'target', 'release', 'planning-tool.exe');
  const files = [];
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      const s = statSync(p);
      if (s.isDirectory()) walk(p); else files.push(p);
    }
  };
  dirs.forEach(walk);
  if (existsSync(exe)) files.push(exe);
  // 앱에 들어가는 CLI(pt.exe)의 JS 본체. 공개 값(URL·publishable 키)만 있어야 한다.
  const cliBundle = join(root, 'cli', 'dist-sea', 'pt.cjs');
  if (existsSync(cliBundle)) files.push(cliBundle);
  // 메신저 서버 실행 파일의 JS 본체. 설정·비밀은 데이터 폴더에서 읽으므로 비밀 값이 없어야 한다.
  const messengerBundle = join(root, 'messenger', 'server', 'dist-sea', 'folio-messenger.cjs');
  if (existsSync(messengerBundle)) files.push(messengerBundle);
  for (const f of files) {
    checked++;
    // 바이너리도 latin1로 읽어 ASCII 문자열을 찾는다 (NSIS 설치 파일은 압축돼 있어 exe 본체를 따로 검사)
    report(f, findSecrets(readFileSync(f).toString('latin1')));
  }
} else {
  console.error('사용법: node scripts/check-secrets.mjs --env | --bundle');
  process.exit(2);
}

if (failed) {
  console.error(`비밀 키 ${failed}건 발견. 빌드를 중단합니다.`);
  process.exit(1);
}
console.log(`비밀 키 검사 통과 (${mode}, ${checked}개 확인)`);
