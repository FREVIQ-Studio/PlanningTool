// 명령 실행: 인자 검증 → 처리기 → 봉투. CLI와 MCP가 같이 쓴다.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { Ctx, DryRunStop, DuplicateStop, type Globals } from './core/context';
import { CLI_VERSION, failure, redact, success, type Envelope } from './core/envelope';
import { PtError, usage } from './core/errors';
import { getProfile } from './core/config';
import { egress } from './core/usage';
import { commands, findCommand } from './registry/index';
import type { Cmd } from './registry/types';

export interface RunResult { envelope: Envelope; exit: number }

function zodMessage(e: z.ZodError): string {
  return e.issues.slice(0, 5).map((i) => `${i.path.join('.') || '입력'}: ${i.message}`).join('; ');
}

export function hasArg(c: Cmd, key: string): boolean {
  return Object.hasOwn(c.args.shape, key);
}

export async function runCommand(name: string, rawArgs: Record<string, unknown>, g: Globals): Promise<RunResult> {
  const started = Date.now();
  const c = findCommand(name);
  const profile = getProfile(g.profile);
  const meta = () => ({
    request_id: ctx?.lastRequestId ?? null,
    duration_ms: Date.now() - started,
    cli_version: CLI_VERSION,
    server: profile ? new URL(profile.url).host : null,
    profile: g.profile,
  });
  let ctx: Ctx | undefined;
  if (!c) {
    const near = commands.filter((x) => x.name.startsWith(name.split('.')[0] + '.')).map((x) => x.name).slice(0, 20);
    return failure(name, usage(`알 수 없는 명령입니다: ${name.replace(/\./g, ' ')}`, { candidates: near }), meta());
  }
  try {
    const args = { ...rawArgs };
    if (g.reason !== undefined && hasArg(c, 'reason') && args.reason === undefined) args.reason = g.reason;
    if (typeof args.input === 'string' && !hasArg(c, 'input')) {
      const text = args.input === '-' ? readFileSync(0, 'utf8') : readFileSync(args.input, 'utf8');
      delete args.input;
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { throw usage('--input 파일이 JSON이 아닙니다.'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw usage('--input은 JSON 객체여야 합니다.');
      for (const [k, v] of Object.entries(parsed)) if (args[k] === undefined) args[k] = v;
    }
    const parsed = c.args.strict().safeParse(args);
    if (!parsed.success) throw usage(`입력이 올바르지 않습니다: ${zodMessage(parsed.error)}`, { command: c.name, positional: c.positional ?? [] });
    if (c.risk === 'A' && hasArg(c, 'reason') && !(parsed.data as Record<string, unknown>).reason) {
      throw usage('관리 명령에는 --reason이 필요합니다.');
    }
    if ((c.risk === 'D' || c.risk === 'A') && !g.yes && !g.confirmed && !g.interactive && !g.dryRun) {
      throw new PtError('CONFIRM_REQUIRED', `위험 등급 ${c.risk} 명령입니다. 비대화형 실행에는 --yes가 필요합니다.`, {
        details: { risk: c.risk }, next: [],
      });
    }
    if (c.risk !== 'R' && (g.readOnly || process.env.PT_READONLY === '1' || profile?.read_only) && !g.dryRun) {
      throw new PtError('FORBIDDEN', '읽기 전용 모드입니다(--read-only, PT_READONLY, 프로필 read_only).', { reason: 'read_only' });
    }
    ctx = new Ctx(g, c);
    let out;
    try {
      out = await c.run(ctx, parsed.data as never);
    } catch (e) {
      if (e instanceof DryRunStop) {
        out = { data: { plan: e.plan, server_checked: false, note: '첫 쓰기 전까지 검증했습니다. 이후 단계는 실행 결과에 따라 달라질 수 있습니다.' } };
      } else if (e instanceof DuplicateStop) {
        out = { data: { duplicate: true, step: e.step, ...e.details } };
        ctx.warn('같은 요청 ID로 이미 처리된 작업입니다. 서버는 다시 실행하지 않았습니다.');
      } else throw e;
    }
    const w = egress.warning();
    if (w) ctx.warn(w);
    const warnings = [...ctx.warnings, ...(out.warnings ?? [])];
    const untrusted = out.untrusted ?? c.untrusted ?? false;
    const data = redact(pickFields(out.data, g.fields), ctx.secrets);
    return {
      envelope: success(c.name, data, meta(), {
        ...(out.page ? { page: out.page } : {}),
        warnings,
        untrusted_content: untrusted,
      }),
      exit: 0,
    };
  } catch (e) {
    const r = failure(c.name, e, meta());
    r.envelope = redact(r.envelope, ctx?.secrets ?? []) as Envelope;
    return r;
  } finally {
    egress.flush();
  }
}

function pickFields(data: unknown, fields?: string[]): unknown {
  if (!fields?.length) return data;
  const pick = (o: unknown) => (o && typeof o === 'object' && !Array.isArray(o))
    ? Object.fromEntries(fields.filter((f) => Object.hasOwn(o, f)).map((f) => [f, (o as Record<string, unknown>)[f]]))
    : o;
  return Array.isArray(data) ? data.map(pick) : pick(data);
}
