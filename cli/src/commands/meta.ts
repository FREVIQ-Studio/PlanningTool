// 9장 AI 친화 요소: help --json, schema export, docs agents, plan validate/apply (8.20), mcp serve
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Ctx } from '../core/context';
import { PtError, usage } from '../core/errors';
import { canonical, sha256, uuidV5 } from '../core/ids';
import { A, cmd, type Cmd, type Risk } from '../registry/types';
import { AGENTS_DOC } from './agentsDoc';

const PLAN_NS = '7b7e0c52-3d5f-5a43-9a51-6c1f0f0d2a11';
const RANK: Record<Risk, number> = { R: 0, W: 1, D: 2, A: 3 };

export function describe(c: Cmd) {
  let schema: unknown;
  try { schema = z.toJSONSchema(c.args, { io: 'input', unrepresentable: 'any' }); } catch { schema = { type: 'object' }; }
  return { name: c.name, cli: `pt ${c.name.replace(/\./g, ' ')}`, summary: c.summary, risk: c.risk, capability: c.cap ?? null, human: c.human ?? null, positional: c.positional ?? [], mcp: c.mcp !== false, untrusted_content: !!c.untrusted, examples: c.examples ?? [], input_schema: schema };
}

async function forMe(ctx: Ctx, list: Cmd[]): Promise<Cmd[]> {
  const caps = await ctx.api.read<{ is_ai: boolean; effective_role: string; capabilities: string[] }>('get_my_caps');
  return list.filter((c) => {
    if (caps.is_ai) {
      if (c.cap === 'human.only' || c.mcp === false && c.risk !== 'R') return false;
      if (c.cap && !caps.capabilities.includes(c.cap)) return false;
    }
    if (c.human === 'admin' && caps.effective_role !== 'admin') return false;
    if (caps.effective_role === 'viewer' && c.human === 'editor') return false;
    return true;
  });
}

interface PlanStep { run: string; args?: Record<string, unknown>; as?: string }
interface Plan { schema: 'pt.plan.v1'; id?: string; steps: PlanStep[] }

function loadPlan(path: string): { plan: Plan; id: string } {
  let plan: Plan;
  try { plan = JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8')); } catch { throw usage('계획 파일이 JSON이 아닙니다.'); }
  if (plan?.schema !== 'pt.plan.v1' || !Array.isArray(plan.steps) || !plan.steps.length || plan.steps.length > 200) throw usage('계획은 {"schema":"pt.plan.v1","steps":[…]} 형식이며 단계는 1~200개입니다.');
  const id = plan.id && /^[A-Za-z0-9._-]{1,80}$/.test(plan.id) ? plan.id : sha256(canonical(plan)).slice(0, 16);
  return { plan, id };
}

const REF = /\$\{([A-Za-z_][\w-]*)((?:\.[\w-]+)*)\}/g;
function hasRef(v: unknown): boolean { return JSON.stringify(v ?? null).includes('${'); }
function substitute(v: unknown, vars: Record<string, unknown>): unknown {
  if (typeof v === 'string') {
    const whole = /^\$\{([A-Za-z_][\w-]*)((?:\.[\w-]+)*)\}$/.exec(v);
    const get = (name: string, path: string) => {
      if (!(name in vars)) throw usage(`계획 참조 \${${name}}가 앞 단계에 없습니다.`);
      let cur = vars[name];
      for (const k of path.split('.').filter(Boolean)) cur = (cur as Record<string, unknown> | null)?.[k];
      if (cur === undefined) throw usage(`계획 참조 \${${name}${path}} 값을 찾지 못했습니다.`);
      return cur;
    };
    if (whole) return get(whole[1], whole[2]);
    return v.replace(REF, (_m, n, p) => String(get(n, p)));
  }
  if (Array.isArray(v)) return v.map((x) => substitute(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, vars)]));
  return v;
}

export function metaCommands(all: () => Cmd[]) {
  return [
    cmd({
      name: 'help', summary: '명령 도움말. --json: 이름·위험·능력·입력 JSON Schema, --for-me: 내가 쓸 수 있는 것만', risk: 'R', auth: false, positional: ['topic'],
      args: z.object({ topic: A.list('리소스 [동작]'), json: z.boolean().optional(), for_me: A.bool('내 권한으로 쓸 수 있는 명령만') }),
      async run(ctx, a) {
        const prefix = (a.topic ?? []).join('.');
        let list = all().filter((c) => !prefix || c.name === prefix || c.name.startsWith(prefix + '.'));
        if (prefix && !list.length) throw usage(`'${prefix.replace(/\./g, ' ')}'에 해당하는 명령이 없습니다.`);
        if (a.for_me) list = await forMe(ctx, list);
        if (a.json || ctx.g.format === 'json') return { data: { schema: 'pt.help.v1', commands: list.map(describe) } };
        return { data: list.map((c) => ({ command: `pt ${c.name.replace(/\./g, ' ')}${(c.positional ?? []).map((p) => ` <${p}>`).join('')}`, risk: c.risk, summary: c.summary })) };
      },
    }),
    cmd({
      name: 'schema.export', summary: '모든 명령의 입력 JSON Schema를 파일로', risk: 'R', auth: false,
      args: z.object({ out: z.string().optional() }),
      async run(_ctx, a) {
        const body = { schema: 'pt.help.v1', commands: all().map(describe) };
        if (a.out) { writeFileSync(a.out, JSON.stringify(body, null, 2) + '\n'); return { data: { file: a.out, commands: body.commands.length } }; }
        return { data: body };
      },
    }),
    cmd({
      name: 'docs.agents', summary: 'AI 에이전트용 사용 안내(cli/AGENTS.md와 같은 내용)', risk: 'R', auth: false,
      args: z.object({}),
      async run() { return { data: { markdown: AGENTS_DOC } }; },
    }),
    cmd({
      name: 'plan.validate', summary: '일괄 계획 정적 검증(명령·입력·참조)', risk: 'R', auth: false, positional: ['file'],
      args: z.object({ file: z.string().min(1) }),
      async run(_ctx, a) {
        const { plan, id } = loadPlan(a.file);
        const aliases = new Set<string>();
        const steps = plan.steps.map((s, i) => {
          const c = all().find((x) => x.name === s.run);
          if (!c) return { step: i, run: s.run, ok: false, error: '알 수 없는 명령' };
          if (c.name.startsWith('plan.') || c.name.startsWith('mcp.') || c.name.startsWith('auth.')) return { step: i, run: s.run, ok: false, error: '계획에서 쓸 수 없는 명령' };
          const refs = [...JSON.stringify(s.args ?? {}).matchAll(REF)].map((m) => m[1]);
          const missing = refs.filter((r) => !aliases.has(r));
          if (s.as) aliases.add(s.as);
          if (missing.length) return { step: i, run: s.run, ok: false, error: `앞 단계에 없는 참조: ${missing.join(', ')}` };
          if (hasRef(s.args)) return { step: i, run: s.run, ok: true, risk: c.risk, status: 'unverified' };
          const r = c.args.strict().safeParse(s.args ?? {});
          return r.success ? { step: i, run: s.run, ok: true, risk: c.risk } : { step: i, run: s.run, ok: false, error: r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') };
        });
        const bad = steps.filter((s) => !s.ok);
        if (bad.length) throw new PtError('USAGE', `계획에 오류가 ${bad.length}개 있습니다.`, { details: { id, steps } });
        return { data: { id, steps, max_risk: steps.reduce<Risk>((m, s) => (RANK[(s.risk ?? 'R') as Risk] > RANK[m] ? s.risk as Risk : m), 'R') } };
      },
    }),
    cmd({
      name: 'plan.apply', summary: '일괄 계획 실행(단계별 요청 ID=UUID v5, 결과는 .pt-plan/에 저장, 첫 실패에서 멈춤)', risk: 'W', positional: ['file'],
      args: z.object({ file: z.string().min(1), state_dir: z.string().default('.pt-plan') }),
      async run(ctx, a) {
        const { plan, id } = loadPlan(a.file);
        const { runCommand } = await import('../run');
        const maxRisk = plan.steps.reduce<Risk>((m, s) => { const c = all().find((x) => x.name === s.run); return c && RANK[c.risk] > RANK[m] ? c.risk : m; }, 'R');
        if ((maxRisk === 'D' || maxRisk === 'A') && !ctx.g.yes && !ctx.g.confirmed && !ctx.g.dryRun) {
          throw new PtError('CONFIRM_REQUIRED', `계획에 위험 등급 ${maxRisk} 단계가 있습니다. --yes가 필요합니다.`);
        }
        mkdirSync(a.state_dir, { recursive: true });
        const statePath = join(a.state_dir, `${id}.json`);
        const state: { id: string; results: Record<string, unknown> } = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { id, results: {} };
        const vars: Record<string, unknown> = {};
        const ns = uuidV5(PLAN_NS, id);
        const out: unknown[] = [];
        for (const [i, s] of plan.steps.entries()) {
          if (s.run.startsWith('plan.') || s.run.startsWith('mcp.') || s.run.startsWith('auth.')) throw usage(`단계 ${i}: 계획에서 쓸 수 없는 명령입니다.`);
          const key = String(i);
          if (state.results[key] !== undefined) {
            if (s.as) vars[s.as] = state.results[key];
            out.push({ step: i, run: s.run, status: 'cached' });
            continue;
          }
          const args = substitute(s.args ?? {}, vars) as Record<string, unknown>;
          const r = await runCommand(s.run, args, { ...ctx.g, requestId: uuidV5(ns, `step#${i}`), yes: true, confirmed: true });
          if (!r.envelope.ok) {
            throw new PtError('INTERNAL', `단계 ${i}(${s.run})에서 멈췄습니다: ${(r.envelope.error as { message: string }).message}`, {
              details: { id, failed_step: i, error: r.envelope.error, completed: out }, outcome: i === 0 ? 'not_applied' : 'applied',
            });
          }
          if (!ctx.g.dryRun) {
            state.results[key] = r.envelope.data;
            writeFileSync(statePath, JSON.stringify(state, null, 2));
          }
          if (s.as) vars[s.as] = r.envelope.data;
          out.push({ step: i, run: s.run, status: 'done', data: r.envelope.data, warnings: r.envelope.warnings });
        }
        return { data: { id, state_file: statePath, steps: out } };
      },
    }),
    cmd({
      name: 'mcp.serve', summary: 'MCP 서버(stdio): pt_describe, pt_query, pt_mutate, pt_danger, pt_admin', risk: 'R', mcp: false, auth: false,
      args: z.object({}),
      async run(ctx) {
        const { serveMcp } = await import('../mcp/server');
        await serveMcp(ctx.g);
        return { data: { stopped: true } };
      },
    }),
  ];
}
