// 8.18 관리자 (위험 등급 A: TTY 확인 또는 --yes, --reason 필수)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { PtError, usage } from '../core/errors';
import { promptHidden, readStdinLine } from '../core/prompt';
import { userRef } from '../core/resolve';
import { MessengerEndpoint } from '../../../messenger/protocol/src/index';
import { MessengerClient, pushDirectory, readRegisteredEndpoint, rememberEndpoint, type Endpoint } from '../core/messenger';
import type { Ctx } from '../core/context';
import { A, cmd } from '../registry/types';

const ROLE = z.enum(['admin', 'editor', 'viewer', 'ai_drafter']);
const CAPS = ['doc.write', 'doc.canvas', 'doc.publish', 'doc.delete', 'lease', 'comment', 'issue.write', 'issue.delete', 'attachment', 'calendar', 'review', 'ack', 'notify', 'build.write', 'build.bulk', 'build.close', 'admin.users', 'admin.settings', 'admin.ops', 'profile', 'chat.write', 'chat.manage', 'chat.admin'] as const;

// 능력 목록은 서버(list_ai_capabilities)가 기준이다. 이전 서버면 이 pt가 아는 목록(CAPS)으로 검사한다(설계 10.3).
async function knownCaps(ctx: Ctx): Promise<readonly string[]> {
  try {
    const r = await ctx.api.read<{ capabilities?: unknown }>('list_ai_capabilities');
    if (Array.isArray(r?.capabilities) && r.capabilities.every((c) => typeof c === 'string')) return r.capabilities as string[];
  } catch (e) {
    if (!(e instanceof PtError) || !['UNSUPPORTED', 'NOT_FOUND'].includes(e.code)) throw e;
  }
  return CAPS;
}

export const adminCommands = [
  cmd({
    name: 'admin.user.list', summary: '사용자 목록(이메일 포함)', risk: 'R', cap: 'admin.users', human: 'admin',
    args: z.object({ status: z.enum(['pending', 'active', 'disabled']).optional() }),
    async run(ctx, a) {
      const rows = await ctx.api.read<Array<{ status: string }>>('list_users_admin');
      return { data: a.status ? rows.filter((r) => r.status === a.status) : rows };
    },
  }),
  cmd({
    name: 'admin.user.approve', summary: '가입 승인(AI 계정은 --role ai_drafter --delegate)', risk: 'A', cap: 'admin.users', human: 'admin', positional: ['user'],
    args: z.object({ user: z.string().describe('이메일·이름·UUID'), role: ROLE, discipline: z.enum(['planning', 'dev', 'art3d']).optional(), delegate: z.string().optional().describe('AI의 위임자(사람)'), reason: A.reason }),
    async run(ctx, a) {
      const u = await userRef(ctx, a.user);
      const delegate = a.delegate ? (await userRef(ctx, a.delegate)).id : null;
      if (a.role === 'ai_drafter' && !delegate) throw usage('AI 계정 승인에는 --delegate가 필요합니다.');
      await ctx.write('approve_user_v2', { p: { user_id: u.id, role: a.role, discipline: a.discipline ?? null, delegate_of: delegate } }, { summary: `${u.display_name} 승인: ${a.role}`, target: u.id });
      await pushDirectory(ctx);
      return { data: { user_id: u.id, role: a.role, delegate_of: delegate } };
    },
  }),
  cmd({
    name: 'admin.user.role', summary: '역할 바꾸기(AI 계정 대상은 사람 관리자만)', risk: 'A', cap: 'admin.users', human: 'admin', positional: ['user', 'role'],
    args: z.object({ user: z.string(), role: ROLE, reason: A.reasonReq }),
    async run(ctx, a) {
      const u = await userRef(ctx, a.user);
      await ctx.write('set_user_role', { p_user_id: u.id, p_role: a.role, p_reason: a.reason }, { summary: `${u.display_name}: ${u.role} → ${a.role}`, target: u.id });
      await pushDirectory(ctx);
      return { data: { user_id: u.id, from: u.role, role: a.role } };
    },
  }),
  cmd({
    name: 'admin.user.status', summary: '계정 활성·비활성', risk: 'A', cap: 'admin.users', human: 'admin', positional: ['user', 'status'],
    args: z.object({ user: z.string(), status: z.enum(['active', 'disabled']), reason: A.reasonReq }),
    async run(ctx, a) {
      const u = await userRef(ctx, a.user);
      await ctx.write('set_user_status', { p_user_id: u.id, p_status: a.status, p_reason: a.reason }, { summary: `${u.display_name}: ${u.status} → ${a.status}`, target: u.id });
      await pushDirectory(ctx);
      return { data: { user_id: u.id, status: a.status } };
    },
  }),
  cmd({
    name: 'admin.user.delegate', summary: 'AI 계정의 위임자 바꾸기(사람 관리자만)', risk: 'A', cap: 'human.only', human: 'admin', positional: ['ai', 'delegate'],
    args: z.object({ ai: z.string(), delegate: z.string(), reason: A.reasonReq }),
    async run(ctx, a) {
      const ai = await userRef(ctx, a.ai), d = await userRef(ctx, a.delegate);
      await ctx.write('set_ai_delegate', { p_ai_user: ai.id, p_delegate: d.id, p_reason: a.reason }, { summary: `${ai.display_name}의 위임자 → ${d.display_name}` });
      await pushDirectory(ctx);
      return { data: { ai_user: ai.id, delegate: d.id } };
    },
  }),
  cmd({
    name: 'admin.user.delegates', summary: 'AI 계정과 위임자 목록', risk: 'R', cap: 'admin.users', human: 'admin', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('list_ai_delegates_admin') }; },
  }),
  cmd({
    name: 'admin.user.reset-password', summary: '임시 비밀번호 발급(TTY 표시 또는 --password-file, JSON에는 싣지 않음)', risk: 'A', cap: 'admin.users', human: 'admin', mcp: false, positional: ['user'],
    args: z.object({ user: z.string(), reason: A.reasonReq, password_file: z.string().optional().describe('임시 비밀번호를 쓸 새 파일(이미 있으면 거부)') }),
    async run(ctx, a) {
      if (!ctx.g.interactive && !a.password_file) throw usage('비대화형 실행에서는 --password-file이 필요합니다(임시 비밀번호는 출력하지 않습니다).');
      if (a.password_file && existsSync(a.password_file)) throw usage('--password-file은 새 파일이어야 합니다.');
      const u = await userRef(ctx, a.user);
      if (ctx.g.dryRun) return { data: { plan: [{ edge: 'admin-reset-password', user_id: u.id }], server_checked: false } };
      if (!ctx.g.yes && !ctx.g.interactive) throw new PtError('CONFIRM_REQUIRED', '--yes가 필요합니다.');
      if (ctx.readOnly) throw new PtError('FORBIDDEN', '읽기 전용 모드입니다.', { reason: 'read_only' });
      const r = await ctx.api.edge<{ temp_password?: string }>('admin-reset-password', { user_id: u.id, reason: a.reason });
      if (!r?.temp_password) throw new PtError('INTERNAL', '임시 비밀번호를 받지 못했습니다.', { outcome: 'unknown' });
      let delivered: 'tty' | 'file';
      if (a.password_file) { writeFileSync(a.password_file, r.temp_password + '\n', { flag: 'wx', mode: 0o600 }); delivered = 'file'; }
      else { process.stderr.write(`\n${u.display_name}의 임시 비밀번호(한 번만 표시): ${r.temp_password}\n\n`); delivered = 'tty'; }
      await pushDirectory(ctx);
      return { data: { user_id: u.id, temp_password_delivered: delivered } };
    },
  }),
  cmd({
    name: 'admin.user.delete', summary: '사용자 삭제(Edge Function, 자동 재시도 없음)', risk: 'A', cap: 'admin.users', human: 'admin', positional: ['user'],
    args: z.object({ user: z.string(), reason: A.reasonReq }),
    async run(ctx, a) {
      const u = await userRef(ctx, a.user);
      if (ctx.g.dryRun) return { data: { plan: [{ edge: 'admin-delete-user', user_id: u.id }], server_checked: false } };
      if (!ctx.g.yes && !ctx.g.confirmed) throw new PtError('CONFIRM_REQUIRED', `${u.display_name} 계정을 삭제합니다. --yes가 필요합니다.`);
      if (ctx.readOnly) throw new PtError('FORBIDDEN', '읽기 전용 모드입니다.', { reason: 'read_only' });
      try {
        const r = await ctx.api.edge<Record<string, unknown>>('admin-delete-user', { user_id: u.id, reason: a.reason });
        await pushDirectory(ctx);
        return { data: { user_id: u.id, ...r } };
      } catch (e) {
        if (e instanceof PtError && e.outcome === 'unknown') e.next = [{ command: 'admin.user.list', args: {}, cli: 'pt admin user list' }];
        throw e;
      }
    },
  }),
  cmd({
    name: 'admin.user.reassign-issues', summary: '한 사람의 열린 이슈를 다른 사람에게 일괄 이관', risk: 'A', cap: 'admin.users', human: 'admin', positional: ['from', 'to'],
    args: z.object({ from: z.string(), to: z.string(), reason: A.reasonReq }),
    async run(ctx, a) {
      const f = await userRef(ctx, a.from), t = await userRef(ctx, a.to);
      const n = await ctx.write<number>('reassign_issues_admin', { p_from_user: f.id, p_to_user: t.id, p_reason: a.reason }, { summary: `${f.display_name}의 열린 이슈 → ${t.display_name}` });
      return { data: { from: f.id, to: t.id, moved: n } };
    },
  }),
  cmd({
    name: 'admin.ai-caps.get', summary: 'AI 계정 능력 목록(사람 관리자만)', risk: 'R', cap: 'human.only', human: 'admin',
    args: z.object({ user: z.string().optional() }),
    async run(ctx, a) {
      const rows = await ctx.api.read<Array<{ user_id: string }>>('list_ai_grants_admin');
      if (!a.user) return { data: rows };
      const u = await userRef(ctx, a.user);
      return { data: rows.filter((r) => r.user_id === u.id) };
    },
  }),
  cmd({
    name: 'admin.ai-caps.set', summary: 'AI 계정 능력 부여·회수(--preset all|none, --grant, --revoke, --expires)', risk: 'A', cap: 'human.only', human: 'admin', positional: ['user'],
    args: z.object({ user: z.string(), preset: z.enum(['all', 'none']).optional(), grant: A.list(`부여(${CAPS.join(',')})`), revoke: A.list('회수'), expires: z.string().optional().describe('ISO 시각(부여분 만료)'), reason: A.reasonReq }),
    async run(ctx, a) {
      const u = await userRef(ctx, a.user);
      if (!u.is_ai) throw usage('AI 계정만 능력을 바꿉니다.');
      const known = await knownCaps(ctx);
      for (const c of [...(a.grant ?? []), ...(a.revoke ?? [])]) if (!known.includes(c)) throw usage(`알 수 없는 능력입니다: ${c}`, { capabilities: known });
      if (!a.preset && !a.grant?.length && !a.revoke?.length) throw usage('--preset, --grant, --revoke 중 하나가 필요합니다.');
      const p: Record<string, unknown> = { user_id: u.id, reason: a.reason };
      if (a.preset) p.preset = a.preset;
      if (a.grant?.length) p.grant = a.grant;
      if (a.revoke?.length) p.revoke = a.revoke;
      if (a.expires) p.expires_at = a.expires;
      const r = await ctx.write('set_ai_grants_admin', { p }, { summary: `${u.display_name} 능력 변경: ${JSON.stringify(p)}`, target: u.id });
      await pushDirectory(ctx);
      return { data: r };
    },
  }),
  cmd({
    name: 'admin.signup-code.set', summary: '가입 코드 바꾸기(TTY 입력 또는 --stdin)', risk: 'A', cap: 'admin.settings', human: 'admin', mcp: false,
    args: z.object({ stdin: A.bool('표준 입력 첫 줄'), reason: A.reason }),
    async run(ctx, a) {
      const code = a.stdin ? readStdinLine() : await promptHidden('새 가입 코드: ');
      if (code.trim().length < 4) throw new PtError('INVALID', '가입 코드는 4자 이상입니다.');
      await ctx.write('set_signup_code', { p_code: code.trim() }, { summary: '가입 코드를 바꿉니다.' });
      return { data: { changed: true } };
    },
  }),
  cmd({
    name: 'admin.meta.get', summary: '앱 메타(작업 공간 이름·버전·기능 플래그)', risk: 'R', args: z.object({}),
    async run(ctx) { return { data: (await ctx.api.select('app_meta', { select: '*' }))[0] ?? null }; },
  }),
  cmd({
    name: 'admin.meta.set', summary: '앱 메타 바꾸기', risk: 'A', cap: 'admin.settings', human: 'admin',
    args: z.object({ workspace_name: z.string().optional(), min_app_version: z.string().optional(), latest_app_version: z.string().optional(), download_note: z.string().optional(), feature: A.list('기능 켜기·끄기 name=true|false'), reason: A.reason }),
    async run(ctx, a) {
      const p: Record<string, unknown> = {};
      for (const k of ['workspace_name', 'min_app_version', 'latest_app_version', 'download_note'] as const) if (a[k] !== undefined) p[k] = a[k];
      if (a.feature?.length) {
        const cur = (await ctx.api.select<{ features: Record<string, unknown> }>('app_meta', { select: 'features' }))[0]?.features ?? {};
        const f: Record<string, unknown> = { ...cur };
        for (const kv of a.feature) { const [k, v] = kv.split('='); if (!k || !/^(true|false)$/.test(v ?? '')) throw usage('--feature는 name=true|false입니다.'); f[k] = v === 'true'; }
        p.features = f;
      }
      if (!Object.keys(p).length) throw usage('바꿀 값을 주세요.');
      await ctx.write('update_app_meta_v2', { p }, { summary: `앱 메타 변경: ${Object.keys(p).join(', ')}` });
      return { data: p };
    },
  }),
  cmd({
    name: 'admin.usage', summary: 'DB·Storage 사용량', risk: 'R', cap: 'admin.ops', human: 'admin', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_usage_admin') }; },
  }),
  cmd({
    name: 'admin.egress', summary: '이번 달 전송량 추정', risk: 'R', cap: 'admin.ops', human: 'admin', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_egress_estimate_admin') }; },
  }),
  cmd({
    name: 'admin.restore-drill', summary: '마지막 복구 시험 결과(최근 5번, 조회만)', risk: 'R', cap: 'admin.ops', human: 'admin', args: z.object({}),
    async run(ctx) {
      const { drills } = await ctx.api.read<{ drills: unknown[] }>('get_restore_drills_admin');
      return { data: { last: drills[0] ?? null, drills } };
    },
  }),
  cmd({
    name: 'admin.badges', summary: '관리자 배지(승인 대기 등)', risk: 'R', cap: 'admin.ops', human: 'admin', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_admin_badges') }; },
  }),
  cmd({
    name: 'admin.orphans.list', summary: '고아 첨부 후보', risk: 'R', cap: 'admin.ops', human: 'admin', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_orphans_admin') }; },
  }),
  cmd({
    name: 'admin.orphans.clean', summary: '고아 첨부 정리(선점 → Storage 삭제 → 완료)', risk: 'A', cap: 'admin.ops', human: 'admin',
    args: z.object({ reason: A.reason }),
    async run(ctx) {
      const c = await ctx.api.read<{ candidates: Array<{ id: string | null; path: string }> }>('get_orphans_admin');
      if (!c.candidates.length) return { data: { removed: 0 } };
      const args = (rows: Array<{ id: string | null; path: string }>) => ({ p_ids: rows.flatMap((r) => r.id ? [r.id] : []), p_paths: rows.flatMap((r) => r.id ? [] : [r.path]) });
      const claimed = await ctx.write<Array<{ id: string | null; path: string }>>('claim_orphans_admin', args(c.candidates), { summary: `고아 첨부 ${c.candidates.length}개를 지웁니다.` });
      if (!claimed.length) return { data: { removed: 0, note: '후보가 바뀌었습니다.' } };
      await ctx.api.removeObjects(claimed.map((r) => r.path));
      const removed = await ctx.write<number>('finish_orphans_admin', args(claimed));
      return { data: { claimed: claimed.length, removed } };
    },
  }),
  // 메신저 서버 주소 등록 (docs/design/messenger-design.md 4.3, 10.2, 16.2 N-3)
  cmd({
    name: 'admin.messenger.show', summary: '등록된 메신저 서버 주소·TLS 방식·기능 플래그', risk: 'R', human: 'member', args: z.object({}),
    async run(ctx) {
      const r = await readRegisteredEndpoint(ctx);
      if (r.endpoint) rememberEndpoint(ctx.g.profile, r.endpoint, r.feature);
      return {
        data: {
          registered: !!r.endpoint,
          feature_enabled: r.feature,
          urls: r.endpoint?.urls ?? [],
          tls_mode: r.endpoint?.tls.mode ?? null,
          ca_count: r.endpoint?.tls.mode === 'pinned' ? r.endpoint.tls.ca_pem.length : 0,
          updated_at: r.endpoint?.updated_at ?? null,
        },
      };
    },
  }),
  cmd({
    name: 'admin.messenger.set', summary: '메신저 서버 등록(설치가 만든 endpoint.json) 후 접속·인증서·티켓을 시험', risk: 'A', cap: 'human.only', human: 'admin',
    args: z.object({ file: z.string().optional().describe('endpoint.json 경로'), clear: A.bool('등록 지우기'), no_test: A.bool('등록 뒤 시험하지 않음'), reason: A.reason }),
    async run(ctx, a) {
      if (!!a.file === !!a.clear) throw usage('--file이나 --clear 중 하나를 주세요.');
      if (a.clear) {
        await ctx.write('set_messenger_endpoint', { p_endpoint: { clear: true, reason: a.reason ?? null } }, { summary: '메신저 서버 등록을 지웁니다.' });
        rememberEndpoint(ctx.g.profile, null);
        return { data: { registered: false } };
      }
      let raw: unknown;
      try { raw = JSON.parse(readFileSync(a.file!, 'utf8').replace(/^\uFEFF/, '')); } catch { throw usage(`endpoint.json을 읽을 수 없습니다: ${a.file}`); }
      const parsed = MessengerEndpoint.partial({ updated_at: true }).safeParse(raw);
      if (!parsed.success) {
        throw new PtError('INVALID', 'endpoint.json 형식이 올바르지 않습니다.', { reason: 'validation', details: { issues: parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })) } });
      }
      const { urls, tls } = parsed.data;
      const r = await ctx.write<{ messenger_endpoint: Endpoint }>('set_messenger_endpoint', { p_endpoint: { urls, tls, reason: a.reason ?? null } },
        { summary: `메신저 서버 등록: ${urls.join(', ')} (${tls.mode})` });
      const ep = r.messenger_endpoint;
      rememberEndpoint(ctx.g.profile, ep);
      await pushDirectory(ctx).catch(() => undefined);
      if (a.no_test) return { data: { registered: true, urls: ep.urls, tls_mode: ep.tls.mode, test: null } };
      // 접속·인증서(등록된 루트로 표준 검증)·티켓 로그인을 시험한다. 실패해도 등록은 그대로다.
      const test: Record<string, unknown> = { reachable: false, tls: false, auth: false };
      try {
        const c = new MessengerClient(ctx, ep);
        const meta = await c.meta();
        Object.assign(test, { reachable: true, tls: true, server_version: meta.server_version, aud: meta.aud, epoch: meta.epoch });
        await c.ensure();
        test.auth = true;
      } catch (e) {
        test.error = e instanceof PtError ? { code: e.code, reason: e.reason ?? null, message: e.message } : { code: 'INTERNAL', message: String(e) };
        ctx.warn('등록은 했지만 메신저 서버 시험에 실패했습니다. test.error를 보세요.');
      }
      return { data: { registered: true, urls: ep.urls, tls_mode: ep.tls.mode, test } };
    },
  }),
];
