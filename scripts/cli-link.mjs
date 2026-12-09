// pt / planningtool 명령 설치 (DESIGN-ai-cli 3장, 결정 O4/O5)
//   node scripts/cli-link.mjs          npm link를 먼저 시도하고, 실패하면 .cmd 심을 만든다
//   node scripts/cli-link.mjs --shim   npm link 없이 %LOCALAPPDATA%\PlanningTool\bin에 .cmd 심을 만들고 사용자 PATH에 더한다
//   node scripts/cli-link.mjs --print  심 내용만 출력(시험용)
// 심은 이 저장소의 cli/bin/*.mjs를 현재 node로 실행한다. 비밀 값은 쓰지 않는다.
//
// Windows PowerShell의 기본 실행 정책(Restricted)은 npm link가 만드는 pt.ps1을 막는다
// ("스크립트 실행이 사용하지 않도록 설정되어 있으므로 ... pt.ps1을 로드할 수 없습니다").
// 그래서 Windows에서는 link 뒤 우리 패키지를 가리키는 pt.ps1·planningtool.ps1을 지워
// PowerShell도 실행 정책과 무관한 pt.cmd를 쓰게 한다.
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = join(root, 'cli');
const NAMES = ['pt', 'planningtool'];
const PKG = 'planningtool-cli';

export function shimText(binPath) {
  return `@echo off\r\nnode "${binPath}" %*\r\n`;
}

export function shimDir(env = process.env) {
  const base = env.LOCALAPPDATA ?? join(env.USERPROFILE ?? '.', 'AppData', 'Local');
  return join(base, 'PlanningTool', 'bin');
}

export function nodeOk(version = process.versions.node) {
  const [maj, min] = version.split('.').map(Number);
  return maj > 22 || (maj === 22 && min >= 18);
}

// 인자 없는 한 줄 명령만 셸로 넘긴다(DEP0190 경고·인자 이어붙이기 회피)
function sh(cmd, opts = {}) {
  return spawnSync(cmd, { shell: true, encoding: 'utf8', ...opts });
}

function onPath(dir) {
  return (process.env.PATH ?? '').toLowerCase().split(';').some((p) => p.replace(/\\$/, '') === dir.toLowerCase());
}

// 사용자 PATH(레지스트리 HKCU\Environment)에 dir을 더한다. 값은 환경 변수로 넘겨 따옴표 문제를 피한다.
// %USERPROFILE% 같은 기존 항목이 펼쳐지지 않게 원문으로 읽어 ExpandString으로 쓰고, 빈 변수 설정으로 변경을 알린다.
function addUserPath(dir) {
  const ps = "$d=$env:PT_SHIM_DIR; $k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); " +
    "$p=[string]$k.GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); " +
    "if (($p -split ';') -contains $d) { 'present' } else { " +
    "$k.SetValue('Path', ((@($p.TrimEnd(';'), $d) | Where-Object { $_ }) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString); " +
    "[Environment]::SetEnvironmentVariable('PT_PATH_REFRESH', $null, 'User'); 'added' }";
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', env: { ...process.env, PT_SHIM_DIR: dir },
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

function writeShims() {
  const dir = shimDir();
  mkdirSync(dir, { recursive: true });
  for (const name of NAMES) writeFileSync(join(dir, `${name}.cmd`), shimText(join(cliDir, 'bin', `${name}.mjs`)));
  console.log(`심을 만들었습니다: ${dir}\\pt.cmd, planningtool.cmd`);
  if (onPath(dir)) return;
  const added = process.platform === 'win32' ? addUserPath(dir) : null;
  if (added) {
    console.log(`사용자 PATH에 ${dir}${added === 'added' ? '을(를) 더했습니다' : '이(가) 이미 있습니다'}. 새 터미널을 열면 pt를 쓸 수 있습니다.`);
  } else {
    console.log('이 폴더가 PATH에 없습니다. PowerShell에서 한 번 실행하세요:');
    console.log(`  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';${dir}', 'User')`);
    console.log('그다음 새 터미널을 여세요.');
  }
}

// npm link가 만든 .ps1 중 우리 패키지를 가리키는 것만 지운다(.cmd와 확장자 없는 sh 심은 남긴다)
function dropPs1Shims() {
  const r = sh('npm prefix -g');
  const prefix = r.status === 0 ? r.stdout.trim() : '';
  if (!prefix) return;
  for (const name of NAMES) {
    const f = join(prefix, `${name}.ps1`);
    try {
      if (existsSync(f) && readFileSync(f, 'utf8').includes(PKG)) unlinkSync(f);
    } catch (e) {
      console.log(`${f}를 지우지 못했습니다(${e.code ?? e.message}). PowerShell 실행 정책이 막으면 pt.cmd로 실행하세요.`);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!nodeOk()) {
    console.error(`Node ${process.versions.node}입니다. pt는 Node 22.18 이상이 필요합니다. https://nodejs.org 에서 LTS를 설치한 뒤 새 터미널에서 다시 실행하세요.`);
    process.exit(1);
  }
  if (!existsSync(join(cliDir, 'dist', 'pt.mjs'))) {
    console.error('cli/dist/pt.mjs가 없습니다. 먼저 npm run cli:build를 실행하세요(또는 npm run cli:install).');
    process.exit(1);
  }
  if (process.argv.includes('--print')) {
    console.log(shimText(join(cliDir, 'bin', 'pt.mjs')));
  } else if (process.argv.includes('--shim')) {
    writeShims();
  } else {
    const r = sh('npm link', { cwd: cliDir, stdio: 'inherit' });
    if (r.status === 0) {
      if (process.platform === 'win32') dropPs1Shims();
      console.log('npm link 완료: pt, planningtool 명령을 쓸 수 있습니다. 새 터미널에서 pt --version으로 확인하세요.');
    } else {
      console.log('npm link에 실패해 .cmd 심으로 설치합니다.');
      writeShims();
    }
  }
}
