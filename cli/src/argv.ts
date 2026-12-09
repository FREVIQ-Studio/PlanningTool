// argv → (명령, 인자, 전역 옵션)
import { z } from 'zod';
import { usage } from './core/errors';
import type { Globals } from './core/context';
import { profileName } from './core/config';
import { commands } from './registry/index';
import type { Cmd } from './registry/types';

const GLOBAL_BOOL = new Set(['dry-run', 'yes', 'y', 'read-only', 'quiet', 'q', 'help', 'h', 'json']);
const GLOBAL_VAL = new Set(['profile', 'format', 'fields', 'reason', 'request-id', 'agent', 'max-writes', 'input']);

function unwrap(t: z.ZodType): z.ZodType {
  let cur = t as unknown as { def?: { type: string; innerType?: z.ZodType; in?: z.ZodType; options?: z.ZodType[] } };
  for (let i = 0; i < 8 && cur?.def; i++) {
    const d = cur.def;
    if ((d.type === 'optional' || d.type === 'default' || d.type === 'nullable' || d.type === 'prefault') && d.innerType) cur = d.innerType as never;
    else if (d.type === 'pipe' && d.in) cur = d.in as never;
    else break;
  }
  return cur as unknown as z.ZodType;
}

export function fieldKind(t: z.ZodType): 'boolean' | 'array' | 'other' {
  const u = unwrap(t) as unknown as { def: { type: string; options?: z.ZodType[] } };
  if (u.def.type === 'boolean') return 'boolean';
  if (u.def.type === 'array') return 'array';
  if (u.def.type === 'union' && u.def.options?.some((o) => (unwrap(o) as unknown as { def: { type: string } }).def.type === 'array')) return 'array';
  return 'other';
}

export interface Parsed { name: string; args: Record<string, unknown>; globals: Partial<Globals>; help: boolean; words: string[] }

// 가장 긴 접두어로 명령을 찾는다: pt doc lease take-over DOC-1 → doc.lease.take-over
export function matchCommand(words: string[]): { cmd?: Cmd; used: number } {
  for (let n = Math.min(words.length, 4); n >= 1; n--) {
    const name = words.slice(0, n).join('.');
    const c = commands.find((x) => x.name === name);
    if (c) return { cmd: c, used: n };
  }
  return { used: 0 };
}

// 명령 앞에 둔 전역 옵션(pt --profile ai doc get …)은 명령 뒤로 옮겨 같은 규칙으로 읽는다
function hoistGlobals(argv: string[]): string[] {
  const lead: string[] = [];
  let i = 0;
  while (i < argv.length && argv[i].startsWith('-') && argv[i] !== '--') {
    const flag = argv[i].replace(/^--?/, '').split('=')[0];
    if (GLOBAL_VAL.has(flag) && !argv[i].includes('=')) { lead.push(argv[i], argv[i + 1]); i += 2; }
    else if (GLOBAL_BOOL.has(flag) || GLOBAL_VAL.has(flag)) lead.push(argv[i++]);
    else break;
  }
  if (!lead.length || i >= argv.length) return argv;
  const rest = argv.slice(i);
  let w = 0;
  while (w < rest.length && !rest[w].startsWith('-')) w++;
  return [...rest.slice(0, w), ...lead.filter((x) => x !== undefined), ...rest.slice(w)];
}

// 관례 플래그: pt --version / -v / -V → pt version
const VERSION_FLAGS = new Set(['--version', '-v', '-V']);

export function parseArgv(rawArgv: string[]): Parsed {
  for (let k = 0; k < rawArgv.length && rawArgv[k].startsWith('-') && rawArgv[k] !== '--'; k++) {
    if (VERSION_FLAGS.has(rawArgv[k])) { rawArgv = [...rawArgv.slice(0, k), ...rawArgv.slice(k + 1), 'version']; break; }
    if (GLOBAL_VAL.has(rawArgv[k].replace(/^--?/, '')) && !rawArgv[k].includes('=')) k++;
  }
  const argv = hoistGlobals(rawArgv);
  const words: string[] = [];
  let i = 0;
  while (i < argv.length && !argv[i].startsWith('-')) words.push(argv[i++]);
  const { cmd, used } = matchCommand(words);
  const positional = words.slice(used);
  const g: Partial<Globals> & { fieldsRaw?: string } = {};
  const args: Record<string, unknown> = {};
  let help = false;
  const shape = cmd?.args.shape ?? {};
  const set = (key: string, value: unknown, kind: string) => {
    if (kind === 'array') args[key] = [...((args[key] as unknown[]) ?? []), ...(Array.isArray(value) ? value : [value])];
    else args[key] = value;
  };
  for (; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (!tok.startsWith('-') || tok === '-') { positional.push(tok); continue; }
    let [flag, inline] = tok.replace(/^--?/, '').split(/=(.*)/s, 2) as [string, string | undefined];
    const neg = flag.startsWith('no-') && Object.hasOwn(shape, flag.slice(3).replace(/-/g, '_'));
    if (neg) flag = flag.slice(3);
    const key = flag.replace(/-/g, '_');
    if (Object.hasOwn(shape, key)) {
      const kind = fieldKind(shape[key] as z.ZodType);
      if (kind === 'boolean') { args[key] = neg ? false : inline === undefined ? true : inline !== 'false'; continue; }
      const v = inline ?? argv[++i];
      if (v === undefined) throw usage(`--${flag}에 값이 필요합니다.`);
      set(key, v, kind);
      continue;
    }
    if (GLOBAL_BOOL.has(flag)) {
      if (flag === 'help' || flag === 'h') help = true;
      else if (flag === 'dry-run') g.dryRun = true;
      else if (flag === 'yes' || flag === 'y') g.yes = true;
      else if (flag === 'read-only') g.readOnly = true;
      else if (flag === 'quiet' || flag === 'q') g.quiet = true;
      else if (flag === 'json') g.format = 'json';
      continue;
    }
    if (GLOBAL_VAL.has(flag)) {
      const v = inline ?? argv[++i];
      if (v === undefined) throw usage(`--${flag}에 값이 필요합니다.`);
      if (flag === 'profile') g.profile = v;
      else if (flag === 'format') {
        if (!['json', 'table', 'md'].includes(v)) throw usage('--format은 json, table, md 중 하나입니다.');
        g.format = v as Globals['format'];
      } else if (flag === 'fields') g.fields = v.split(',').map((s) => s.trim()).filter(Boolean);
      else if (flag === 'reason') g.reason = v;
      else if (flag === 'request-id') g.requestId = v;
      else if (flag === 'agent') g.agent = v;
      else if (flag === 'max-writes') g.maxWrites = Math.max(1, Math.min(1000, Number(v) || 100));
      else if (flag === 'input') args.input = v;
      continue;
    }
    throw usage(`알 수 없는 옵션입니다: --${flag}`, { command: cmd?.name ?? null });
  }
  if (cmd) {
    const pos = cmd.positional ?? [];
    if (positional.length > pos.length) {
      // 마지막 위치 인자가 배열이면 나머지를 모은다
      const last = pos[pos.length - 1];
      if (last && fieldKind(shape[last] as z.ZodType) === 'array') {
        pos.slice(0, -1).forEach((k, j) => { args[k] ??= positional[j]; });
        args[last] = positional.slice(pos.length - 1);
      } else throw usage(`인자가 너무 많습니다: ${positional.slice(pos.length).join(' ')}`, { positional: pos });
    } else pos.forEach((k, j) => { if (positional[j] !== undefined) args[k] ??= positional[j]; });
  }
  return { name: cmd?.name ?? words.join('.'), args, globals: g, help, words };
}

export function detectAgent(explicit?: string | null): string | null {
  if (explicit) return explicit;
  const e = process.env;
  if (e.PT_AGENT) return e.PT_AGENT;
  if (e.CLAUDECODE || e.CLAUDE_CODE_ENTRYPOINT) return 'claude-code';
  if (Object.keys(e).some((k) => k.startsWith('CODEX_'))) return 'codex';
  if (e.GEMINI_CLI) return 'gemini-cli';
  if (e.CURSOR_TRACE_ID || e.CURSOR_AGENT) return 'cursor';
  return null;
}

export function resolveGlobals(g: Partial<Globals>, via: 'cli' | 'mcp'): Globals {
  const fmt = (process.env.PT_FORMAT as Globals['format'] | undefined);
  return {
    profile: profileName(g.profile),
    format: g.format ?? (fmt && ['json', 'table', 'md'].includes(fmt) ? fmt : 'json'),
    fields: g.fields,
    dryRun: !!g.dryRun,
    yes: !!g.yes,
    reason: g.reason,
    requestId: g.requestId,
    readOnly: !!g.readOnly,
    agent: detectAgent(g.agent),
    quiet: !!g.quiet,
    maxWrites: g.maxWrites ?? 100,
    via,
    confirmed: g.confirmed,
    interactive: via === 'cli' && !!process.stdin.isTTY && !!process.stderr.isTTY && process.env.PT_NONINTERACTIVE !== '1',
  };
}
