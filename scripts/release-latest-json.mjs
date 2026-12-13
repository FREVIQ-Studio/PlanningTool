// 사용: npm run release:latest-json
// npm run build로 만든 NSIS 설치 파일과 .sig를 찾아 같은 폴더에 latest.json을 만든다.
// 변경 내용은 app/src/whatsnew/releaseNotes.json에서 가져온다(release-notes.md도 함께 만든다).
// 이 세 파일(설치 파일, .sig, latest.json)을 GitHub Release v<버전>에 올리면 설치된 앱이 알림을 띄운다.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestJson } from './lib/updater.mjs';
import { releaseNotesFor } from './lib/release-notes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const dir = join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis');
const { markdown, recent } = releaseNotesFor(root, version);
const installer = readdirSync(dir).find((f) => f.endsWith('-setup.exe') && f.includes(`_${version}_`));
if (!installer) throw new Error(`${dir}에서 ${version} 설치 파일을 찾지 못했습니다. 먼저 서명 키를 넣고 npm run build를 실행하세요.`);
let signature;
try { signature = readFileSync(join(dir, `${installer}.sig`), 'utf8'); } catch {
  throw new Error(`${installer}.sig가 없습니다. TAURI_SIGNING_PRIVATE_KEY를 설정하고 다시 빌드하세요.`);
}
const out = latestJson({ version, notes: markdown, releases: recent, pubDate: new Date().toISOString(), installerName: installer, signature });
writeFileSync(join(dir, 'latest.json'), JSON.stringify(out, null, 2));
writeFileSync(join(dir, 'release-notes.md'), markdown);
console.log(`latest.json을 만들었습니다: ${join(dir, 'latest.json')}`);
console.log(`GitHub Release v${version}에 올릴 파일: ${installer}, ${installer}.sig, latest.json`);
console.log(`릴리스 설명: gh release create v${version} … --notes-file "${join(dir, 'release-notes.md')}"`);
