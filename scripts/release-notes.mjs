// 사용: npm run release:notes -- [--check] [버전]
// 패치 내역을 검사하고 GitHub 릴리스 노트로 쓸 글을 출력한다. 버전을 빼면 package.json의 버전.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNotesFor } from './lib/release-notes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const version = args.find((a) => !a.startsWith('--')) ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
try {
  const { markdown } = releaseNotesFor(root, version);
  console.log(args.includes('--check') ? `패치 내역 확인: ${version}` : markdown);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
