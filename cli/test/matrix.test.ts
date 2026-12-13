// @vitest-environment node
// 권한 행렬: 레지스트리의 risk/cap 정의와 따로 쓴 기대표를 실제 bin + PGlite 서버 결과와 맞춘다.
// 0=허용, 4=FORBIDDEN, 5=보이지 않음(RLS), 9=확인 필요, 'empty'=성공하지만 결과 없음(RLS로 걸러짐).
// 기대표는 설계(DESIGN-ai-cli 5장)와 기존 앱 규칙(문서 삭제는 작성자·관리자만)에서 손으로 옮겼다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureBuilt, makeHome, runPt } from './helpers';
// @ts-expect-error 타입 없는 mjs
import { startLite } from '../../scripts/lite/postgrest-lite.mjs';

type Who = 'viewer' | 'editor' | 'admin' | 'ai_all' | 'ai_revoked' | 'ai_inactive_delegate' | 'ai_admin_delegate';
const WHO: Who[] = ['viewer', 'editor', 'admin', 'ai_all', 'ai_revoked', 'ai_inactive_delegate', 'ai_admin_delegate'];

// 행: 명령, 열: WHO 순서
type Exp = number | 'empty';
const EXPECT: Array<[string, (ctx: Fx) => string[], Exp[]]> = [
  ['doc.list', () => ['doc', 'list', '--limit', '5'], [0, 0, 0, 0, 0, 'empty', 0]],
  ['doc.get', (f) => ['doc', 'get', '--target', f.doc], [0, 0, 0, 0, 0, 5, 0]],
  ['studio.source', (f) => ['studio', 'source', f.doc, '--rev', 'r1'], [0, 0, 0, 0, 0, 5, 0]],
  ['doc.create', () => ['doc', 'create', '--title', 'm', '--discipline', 'dev', '--reason', '행렬 시험'], [4, 0, 0, 0, 4, 4, 0]],
  ['build.create', (f) => ['build', 'create', '--name', `9.${f.n()}.0`, '--title', 'm'], [4, 0, 0, 0, 4, 4, 0]],
  ['issue.create', () => ['issue', 'create', '--title', 'm', '--type', 'task', '--priority', 'p3', '--discipline', 'dev'], [0, 0, 0, 0, 4, 4, 0]],
  // 플레이테스트: 시작은 편집자부터, 결과·피드백은 회원 누구나(위임자가 꺼진 AI는 회차가 보이지 않는다)
  ['playtest.start', (f) => ['playtest', 'start', f.build, '--title', 'm', '--close-open'], [4, 0, 0, 0, 4, 5, 0]],
  ['playtest.result', (f) => ['playtest', 'result', f.round, '--fail', f.roundItem], [0, 0, 0, 0, 4, 5, 0]],
  ['playtest.feedback.add', (f) => ['playtest', 'feedback', 'add', f.round, '--text', 'm'], [0, 0, 0, 0, 4, 5, 0]],
  ['playtest.promote', (f) => ['playtest', 'promote', '--item', f.roundItem], [0, 0, 0, 0, 4, 4, 0]],
  ['playtest.delete', (f) => ['playtest', 'delete', f.oldRound(), '--yes', '--reason', '행렬 시험'], [4, 4, 0, 4, 4, 5, 0]],
  // 남이 만든 문서 삭제: 관리자(관리자 위임 AI 포함)만
  ['doc.delete', (f) => ['doc', 'delete', '--target', f.fresh(), '--yes', '--reason', '행렬 시험'], [4, 4, 0, 4, 4, 5, 0]],
  ['doc.delete(--yes 없음)', (f) => ['doc', 'delete', '--target', f.doc, '--reason', '행렬 시험'], [9, 9, 9, 9, 9, 9, 9]],
  ['admin.user.list', () => ['admin', 'user', 'list'], [4, 4, 0, 4, 4, 4, 0]],
  ['admin.restore-drill', () => ['admin', 'restore-drill'], [4, 4, 0, 4, 4, 4, 0]],
  ['admin.meta.set', () => ['admin', 'meta', 'set', '--download-note', 'm', '--yes', '--reason', '행렬 시험'], [4, 4, 0, 4, 4, 4, 0]],
];

interface Fx { doc: string; build: string; round: string; roundItem: string; oldRound: () => string; n: () => number; fresh: () => string }

let lite: any;
const home = makeHome();
const env = { ...home.env, PT_AGENT: 'matrix' };
const fx: Fx = { doc: '', build: '8.8.8', round: '', roundItem: '', oldRound: () => '', n: (() => { let i = 0; return () => ++i; })(), fresh: () => '' };
const freshDocs: string[] = [];

beforeAll(async () => {
  ensureBuilt();
  lite = await startLite();
  const mk = async (label: string, opts: object) => lite.createUser(label, opts);
  const users: Record<string, any> = {
    viewer: await mk('m_vw', { role: 'viewer' }),
    editor: await mk('m_ed', { role: 'editor' }),
    admin: await mk('m_adm', { role: 'admin' }),
    ed2: await mk('m_ed2', { role: 'editor' }),
    ai_all: await mk('m_ai_all', { status: 'pending' }),
    ai_revoked: await mk('m_ai_rev', { status: 'pending' }),
    ai_inactive_delegate: await mk('m_ai_ina', { status: 'pending' }),
    ai_admin_delegate: await mk('m_ai_adm', { status: 'pending' }),
  };
  const login = async (profile: string, u: any) => {
    const r = await runPt(env, ['--profile', profile, 'auth', 'login', '--url', lite.url, '--key', lite.key, '--email', u.email, '--password-stdin'], { stdin: u.password + '\n' });
    expect(r.code, r.stdout).toBe(0);
  };
  await login('admin', users.admin);
  const adm = (args: string[]) => runPt(env, ['--profile', 'admin', ...args, '--yes', '--reason', '행렬 준비']);
  const approve = async (who: string, delegate: string) => {
    const r = await adm(['admin', 'user', 'approve', '--user', users[who].id, '--role', 'ai_drafter', '--delegate', users[delegate].id]);
    expect(r.code, r.stdout).toBe(0);
  };
  await approve('ai_all', 'editor');
  await approve('ai_revoked', 'editor');
  await approve('ai_inactive_delegate', 'ed2');
  await approve('ai_admin_delegate', 'admin');
  expect((await adm(['admin', 'ai-caps', 'set', '--user', users.ai_revoked.id, '--preset', 'none'])).code).toBe(0);
  for (const w of WHO) if (w !== 'admin') await login(w, users[w]);
  expect((await adm(['admin', 'user', 'status', '--user', users.ed2.id, '--status', 'disabled'])).code).toBe(0);

  const body = join(home.dir, 'm.md');
  writeFileSync(body, '# 행렬\n');
  const mkDoc = async () => {
    const r = await runPt(env, ['--profile', 'admin', 'doc', 'create', '--title', 'matrix', '--discipline', 'dev', '--body-file', body]);
    expect(r.code, r.stdout).toBe(0);
    return String(r.out.data.id ?? r.out.data.document_id);
  };
  fx.doc = await mkDoc();
  for (let i = 0; i < WHO.length; i++) freshDocs.push(await mkDoc());
  fx.fresh = () => freshDocs.shift()!;
  // 결과를 적을 회차와 새로 시작해 볼 빌드를 나눈다(빌드당 열린 회차는 하나)
  for (const name of ['8.8.8', '8.8.9']) expect((await adm(['build', 'create', '--name', name, '--title', 'm'])).code).toBe(0);
  const start = async () => {
    const r = await runPt(env, ['--profile', 'admin', 'playtest', 'start', '8.8.9', '--title', '문', '--close-open']);
    expect(r.code, r.stdout).toBe(0);
    return String(r.out.data.id);
  };
  const old: string[] = [];
  for (let i = 0; i < WHO.length; i++) old.push(await start());
  fx.oldRound = () => old.shift()!;
  fx.round = await start();
  fx.roundItem = String((await runPt(env, ['--profile', 'admin', 'playtest', 'get', fx.round])).out.data.items[0].id);
}, 180_000);
afterAll(async () => { await lite?.close(); home.cleanup(); });

describe('권한 행렬', () => {
  it('기대표와 실제 종료 코드가 같다', async () => {
    const got: Record<string, Record<string, number>> = {};
    const mismatches: string[] = [];
    for (const [name, argsOf, expected] of EXPECT) {
      got[name] = {};
      for (let i = 0; i < WHO.length; i++) {
        const r = await runPt(env, ['--profile', WHO[i], ...argsOf(fx)]);
        const e = expected[i];
        const ok = e === 'empty'
          ? r.code === 0 && Array.isArray(r.out?.data) && r.out.data.length === 0
          : r.code === e && (e !== 0 || name !== 'doc.list' || r.out.data.length > 0);
        got[name][WHO[i]] = r.code;
        if (!ok) mismatches.push(`${name} × ${WHO[i]}: 기대 ${expected[i]}, 실제 ${r.code} ${r.stdout.slice(0, 300)}`);
      }
    }
    expect(mismatches, JSON.stringify(got, null, 1)).toEqual([]);
  }, 300_000);
});
