// 서명한 릴리스 빌드: 업데이트 서명 키로 설치 파일·.sig·latest.json을 만든다.
//   npm run release:build -- [--check]
// 변경 내용은 app/src/whatsnew/releaseNotes.json에서 가져온다. 이 버전이 비어 있으면 멈춘다.
//
// 서명 개인 키: TAURI_SIGNING_PRIVATE_KEY_PATH 또는 %USERPROFILE%\.tauri\planningtool.key
// 키 비밀번호: Windows 자격 증명 관리자(planningtool-updater / signing) 또는 TAURI_SIGNING_PRIVATE_KEY_PASSWORD
// 키와 비밀번호는 이 프로세스 안에서만 읽어 자식 빌드 프로세스의 환경 변수로 넘긴다. 출력·인자·로그에 남기지 않는다.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { releaseNotesFor } from './lib/release-notes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
if (args.includes('--notes')) console.warn('--notes는 더 쓰지 않습니다. app/src/whatsnew/releaseNotes.json의 내용을 씁니다.');

function fail(message) { console.error(message); process.exit(1); }

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
try { releaseNotesFor(root, version); } catch (e) { fail(e.message); }
console.log(`패치 내역 확인: ${version}`);

const keyPath = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || join(homedir(), '.tauri', 'planningtool.key');
if (!existsSync(keyPath)) fail(`서명 개인 키 파일이 없습니다: ${keyPath}\nREADME "업데이트 서명 키와 릴리스" 1단계로 만드세요.`);
const key = readFileSync(keyPath, 'utf8').trim();
if (!key) fail('서명 개인 키 파일이 비어 있습니다.');

let password = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? null;
if (password === null) {
  try {
    const { Entry } = await import('@napi-rs/keyring');
    password = new Entry('planningtool-updater', 'signing').getPassword() ?? null;
  } catch { password = null; }
}
if (password === null) fail('서명 키 비밀번호를 찾지 못했습니다. README의 자격 증명 관리자 등록 명령을 실행하세요.');

const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const pubkey = String(conf?.plugins?.updater?.pubkey ?? '').trim();
if (!pubkey) fail('src-tauri/tauri.conf.json의 plugins.updater.pubkey가 비어 있습니다. 공개 키(.pub 내용)를 넣으세요.');
const pubPath = `${keyPath}.pub`;
if (existsSync(pubPath) && readFileSync(pubPath, 'utf8').trim() !== pubkey) {
  fail(`tauri.conf.json의 공개 키가 ${pubPath}와 다릅니다. 다른 키로 서명하면 설치된 앱이 업데이트를 거부합니다.`);
}
if (conf.version !== version) fail(`버전이 다릅니다: package.json ${version}, tauri.conf.json ${conf.version}`);
console.log(`서명 키 확인: 키 파일 있음, 비밀번호 있음, 공개 키 일치. 버전 ${version}`);
if (checkOnly) process.exit(0);

const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, cmdArgs, withSecrets) => {
  // npm.cmd만 셸로 실행한다. node 경로(C:\Program Files\…)를 셸에 넘기면 공백에서 잘린다.
  const r = spawnSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', env: withSecrets ? env : process.env, shell: process.platform === 'win32' && cmd === npm });
  if (r.status !== 0) fail(`${[cmd, ...cmdArgs].join(' ')} 실패 (코드 ${r.status})`);
};
run(npm, ['run', 'build'], true);
run(process.execPath, [join(root, 'scripts', 'release-latest-json.mjs')], false);
