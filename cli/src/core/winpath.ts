// 사용자 PATH(HKCU\Environment\Path) 등록·해제. 앱 설치기(NSIS 훅)와 앱 설정의 CLI 칸이
// `pt.exe __path add|remove|status [폴더]`로 부른다. 명령 레지스트리에는 넣지 않는다(help·MCP에 안 보임).
// %USERPROFILE% 같은 항목이 펼쳐지지 않게 레지스트리 원문을 읽고 ExpandString으로 쓴다.
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { isSea } from 'node:sea';
import { CLI_VERSION } from './envelope';

const norm = (p: string) => p.trim().replace(/^"|"$/g, '').replace(/[\\/]+$/, '').toLowerCase();

function expand(p: string, env: NodeJS.ProcessEnv): string {
  return p.replace(/%([^%]+)%/g, (m, k: string) => {
    const hit = Object.keys(env).find((x) => x.toLowerCase() === k.toLowerCase());
    return hit ? env[hit] ?? m : m;
  });
}

export function pathHas(value: string, dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const d = norm(dir);
  return value.split(';').some((e) => e.trim() && (norm(e) === d || norm(expand(e, env)) === d));
}

export function pathAdd(value: string, dir: string, env: NodeJS.ProcessEnv = process.env): string {
  if (pathHas(value, dir, env)) return value;
  const parts = value.split(';').filter((e) => e.trim());
  return [...parts, dir].join(';');
}

export function pathRemove(value: string, dir: string, env: NodeJS.ProcessEnv = process.env): string {
  const d = norm(dir);
  return value.split(';').filter((e) => e.trim() && norm(e) !== d && norm(expand(e, env)) !== d).join(';');
}

const READ_PS = "$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); if ($k) { [Console]::Out.Write([string]$k.GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)) }";
const WRITE_PS = "$k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $v=$env:PT_PATH_VALUE; " +
  "if ($v) { $k.SetValue('Path', $v, [Microsoft.Win32.RegistryValueKind]::ExpandString) } else { $k.DeleteValue('Path', $false) }; " +
  "[Environment]::SetEnvironmentVariable('PT_PATH_REFRESH', $null, 'User')";

function ps(script: string, extraEnv: Record<string, string> = {}): string {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, ...extraEnv }, timeout: 30_000,
  });
  if (r.status !== 0) throw new Error(`사용자 PATH를 ${script === READ_PS ? '읽지' : '쓰지'} 못했습니다: ${(r.stderr || r.error?.message || '').trim().slice(0, 200)}`);
  return r.stdout;
}

export function readUserPath(): string { return ps(READ_PS); }
export function writeUserPath(value: string): void { ps(WRITE_PS, { PT_PATH_VALUE: value }); }

// pt __path <status|add|remove> [폴더]. 폴더를 생략하면 pt.exe가 있는 폴더(앱 설치본에서만).
export function pathCommand(args: string[]): { out: Record<string, unknown>; exit: number } {
  const [op, given] = args;
  const dir = given ?? (isSea() ? dirname(process.execPath) : undefined);
  if (!['status', 'add', 'remove'].includes(op ?? '') || !dir) {
    return { out: { ok: false, error: '사용법: pt __path <status|add|remove> [폴더]' }, exit: 2 };
  }
  if (process.platform !== 'win32') return { out: { ok: false, error: 'Windows 전용입니다.' }, exit: 2 };
  try {
    const before = readUserPath();
    let after = before;
    if (op === 'add') after = pathAdd(before, dir);
    if (op === 'remove') after = pathRemove(before, dir);
    const changed = after !== before;
    if (changed) writeUserPath(after);
    return { out: { ok: true, op, dir, registered: pathHas(after, dir), changed, cli_version: CLI_VERSION, exe: process.execPath, sea: isSea() }, exit: 0 };
  } catch (e) {
    return { out: { ok: false, op, dir, error: (e as Error).message }, exit: 1 };
  }
}
