// pt / planningtool 명령 설치 (DESIGN-ai-cli 3장, 결정 O4/O5)
//   node scripts/cli-link.mjs          npm link를 먼저 시도하고, 실패하면 .cmd 심을 만든다
//   node scripts/cli-link.mjs --shim   npm link 없이 %LOCALAPPDATA%\PlanningTool\bin에 .cmd 심만 만든다
//   node scripts/cli-link.mjs --print  심 내용만 출력(시험용)
// 심은 이 저장소의 cli/bin/*.mjs를 현재 node로 실행한다. 비밀 값은 쓰지 않는다.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = join(root, 'cli');

export function shimText(binPath) {
  return `@echo off\r\nnode "${binPath}" %*\r\n`;
}

export function shimDir(env = process.env) {
  const base = env.LOCALAPPDATA ?? join(env.USERPROFILE ?? '.', 'AppData', 'Local');
  return join(base, 'PlanningTool', 'bin');
}

function writeShims() {
  const dir = shimDir();
  mkdirSync(dir, { recursive: true });
  for (const name of ['pt', 'planningtool']) {
    writeFileSync(join(dir, `${name}.cmd`), shimText(join(cliDir, 'bin', `${name}.mjs`)));
  }
  const onPath = (process.env.PATH ?? '').toLowerCase().split(';').some((p) => p.replace(/\\$/, '') === dir.toLowerCase());
  console.log(`심을 만들었습니다: ${dir}\\pt.cmd, planningtool.cmd`);
  if (!onPath) {
    console.log('이 폴더가 PATH에 없습니다. PowerShell에서 한 번 실행하세요:');
    console.log(`  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';${dir}', 'User')`);
    console.log('그다음 새 터미널을 여세요.');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!existsSync(join(cliDir, 'dist', 'pt.mjs'))) {
    console.error('cli/dist/pt.mjs가 없습니다. 먼저 npm run cli:build를 실행하세요.');
    process.exit(1);
  }
  if (process.argv.includes('--print')) {
    console.log(shimText(join(cliDir, 'bin', 'pt.mjs')));
  } else if (process.argv.includes('--shim')) {
    writeShims();
  } else {
    const r = spawnSync('npm', ['link'], { cwd: cliDir, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status === 0) console.log('npm link 완료: pt, planningtool 명령을 쓸 수 있습니다. (pt version으로 확인)');
    else { console.log('npm link에 실패해 .cmd 심으로 설치합니다.'); writeShims(); }
  }
}
