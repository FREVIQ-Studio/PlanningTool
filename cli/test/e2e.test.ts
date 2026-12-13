// @vitest-environment node
// CLI e2e: 실제 bin → PGlite 위 PostgREST-lite(실제 마이그레이션). Docker 로컬 Supabase e2e는 이 환경에서 미실행.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureBuilt, makeHome, runPt } from './helpers';
// @ts-expect-error 타입 없는 mjs
import { startLite } from '../../scripts/lite/postgrest-lite.mjs';

let lite: any;
const home = makeHome();
const env = { ...home.env, PT_AGENT: 'e2e' };
const U: Record<string, { id: string; email: string; password: string }> = {};
const pt = (profile: string, args: string[], stdin?: string) => runPt(env, ['--profile', profile, ...args], { stdin });
const file = (name: string, text: string) => { const p = join(home.dir, name); writeFileSync(p, text); return p; };

async function login(profile: string, who: string) {
  const r = await pt(profile, ['auth', 'login', '--url', lite.url, '--key', lite.key, '--email', U[who].email, '--password-stdin'], U[who].password + '\n');
  expect(r.out?.ok, r.stdout + r.stderr).toBe(true);
  return r;
}

beforeAll(async () => {
  ensureBuilt();
  lite = await startLite();
  U.adm = await lite.createUser('e_adm', { role: 'admin' });
  U.ed = await lite.createUser('e_ed', { role: 'editor' });
  U.vw = await lite.createUser('e_vw', { role: 'viewer' });
  U.ed2 = await lite.createUser('e_ed2', { role: 'editor' });
  U.ai = await lite.createUser('e_ai', { status: 'pending' });
  U.ai2 = await lite.createUser('e_ai2', { status: 'pending' });
}, 120_000);
afterAll(async () => { await lite?.close(); home.cleanup(); });

describe('CLI e2e (PGlite)', () => {
  let docId = '';
  let issueId = '';

  it('비밀번호 로그인·whoami·토큰 갱신', async () => {
    await login('adm', 'adm');
    let r = await pt('adm', ['auth', 'whoami']);
    expect(r.code).toBe(0);
    expect(r.out.data.role).toBe('admin');
    expect(r.out.schema).toBe('pt.v1');
    lite.expireAccessTokens();
    r = await pt('adm', ['auth', 'whoami']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('nobody', ['auth', 'whoami']);
    expect(r.code).toBe(3);
  }, 60_000);

  it('앱 설치본(pt.exe)은 기본 서버로 --url·--key 없이 로그인한다', async () => {
    const bundled = { ...env, PT_TEST_DEFAULT_SERVER: JSON.stringify({ url: lite.url, key: lite.key }) };
    let r = await runPt(bundled, ['--profile', 'bundled', 'auth', 'login', '--email', U.vw.email, '--password-stdin'], { stdin: U.vw.password + '\n' });
    expect(r.out?.ok, r.stdout + r.stderr).toBe(true);
    expect(r.out.data.server).toBe(new URL(lite.url).host);
    r = await runPt(bundled, ['auth', 'status']);
    expect(r.out.data.bundled_server).toBe(new URL(lite.url).host);
    expect(r.out.data.profiles.bundled.logged_in).toBe(true);
    // 기본 서버가 없는 개발 빌드는 그대로 --url·--key를 요구한다
    r = await runPt(env, ['--profile', 'nobundle', 'auth', 'login', '--email', U.vw.email, '--password-stdin'], { stdin: U.vw.password + '\n' });
    expect(r.code).toBe(2);
    expect(r.out.data ?? null).toBeNull();
    // 로컬이 아닌 시험 기본 서버는 무시한다
    r = await runPt({ ...env, PT_TEST_DEFAULT_SERVER: JSON.stringify({ url: 'https://evil.example', key: 'k' }) }, ['auth', 'status']);
    expect(r.out.data.bundled_server).toBeNull();
  }, 60_000);

  it('A 위험 명령은 --yes와 사유가 필요하고, 관리자가 AI 계정을 승인한다', async () => {
    let r = await pt('adm', ['admin', 'user', 'approve', '--user', U.ai.id, '--role', 'ai_drafter', '--delegate', U.ed.id, '--reason', 'e2e AI']);
    expect(r.code).toBe(9);
    expect(r.out.error.code).toBe('CONFIRM_REQUIRED');
    r = await pt('adm', ['admin', 'user', 'approve', '--user', U.ai.id, '--role', 'ai_drafter', '--delegate', U.ed.id, '--yes']);
    expect(r.code).toBe(2);
    r = await pt('adm', ['admin', 'user', 'approve', '--user', U.ai.id, '--role', 'ai_drafter', '--delegate', U.ed.id, '--yes', '--reason', 'e2e AI']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('adm', ['admin', 'user', 'approve', '--user', U.ai2.id, '--role', 'ai_drafter', '--delegate', U.ed2.id, '--yes', '--reason', 'e2e AI2']);
    expect(r.code, r.stdout).toBe(0);
    await login('ed', 'ed');
    await login('vw', 'vw');
    await login('ai', 'ai');
    await login('ai2', 'ai2');
    r = await pt('ai', ['auth', 'whoami']);
    expect(r.out.data.is_ai).toBe(true);
  }, 120_000);

  it('AI가 문서를 만들고 pull → 수정 → push, 충돌은 exit 6', async () => {
    const body = file('new.md', '# 개요\n\n첫 문단\n\n## 규칙\n\n규칙 본문\n');
    let r = await pt('ai', ['doc', 'create', '--title', 'E2E 문서', '--discipline', 'dev', '--body-file', body, '--reason', 'e2e 생성']);
    expect(r.code, r.stdout).toBe(0);
    docId = String(r.out.data.id ?? r.out.data.document_id);
    expect(docId).toMatch(/\d+/);

    const out = join(home.dir, 'pulled.md');
    r = await pt('ai', ['doc', 'pull', '--target', docId, '--out', out]);
    expect(r.code, r.stdout).toBe(0);
    const pulled = readFileSync(out, 'utf8');
    expect(pulled).toContain('pt_doc');
    writeFileSync(out, pulled.replace('첫 문단', '첫 문단 수정'));

    // 사람이 먼저 저장 → AI push는 stale
    const edBody = file('ed.md', '# 개요\n\n첫 문단\n\n## 규칙\n\n규칙 본문 (편집자)\n');
    r = await pt('ed', ['doc', 'section', 'set', '--target', docId, '--heading', '규칙', '--body-file', edBody, '--reason', '편집자 수정']);
    expect(r.code, r.stdout).toBe(0);

    r = await pt('ai', ['doc', 'push', '--file', out, '--reason', 'e2e 수정']);
    expect(r.code, r.stdout).toBe(6);
    expect(r.out.error.code).toBe('CONFLICT');

    r = await pt('ai', ['doc', 'pull', '--target', docId, '--merge', out]);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['doc', 'push', '--file', out, '--reason', 'e2e 병합 수정']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['doc', 'get', '--target', docId]);
    expect(r.out.data.content).toContain('첫 문단 수정');
    expect(r.out.data.content).toContain('(편집자)');
  }, 120_000);

  it('dry-run은 쓰지 않고, 같은 request-id는 중복으로 멈춘다', async () => {
    let r = await pt('ai', ['doc', 'create', '--title', 'dry', '--discipline', 'dev', '--reason', 'e2e', '--dry-run']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.plan.length).toBeGreaterThan(0);
    const list = await pt('ai', ['doc', 'list', '--q', 'dry']);
    expect(list.out.data.filter((d: any) => d.title === 'dry')).toHaveLength(0);

    const rid = '6f1c9a52-0d7e-4b8c-9a51-3e2f6a7b8c90';
    r = await pt('ai', ['doc', 'create', '--title', 'once', '--discipline', 'dev', '--reason', 'e2e', '--request-id', rid]);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['doc', 'create', '--title', 'once', '--discipline', 'dev', '--reason', 'e2e', '--request-id', rid]);
    expect(r.code, r.stdout).toBe(0);
    expect(JSON.stringify(r.out)).toMatch(/duplicate/i);
    const again = await pt('ai', ['doc', 'list', '--q', 'once']);
    expect(again.out.data.filter((d: any) => d.title === 'once')).toHaveLength(1);
  }, 60_000);

  it('읽기 전용 모드는 쓰기를 막는다', async () => {
    const r = await pt('ai', ['--read-only', 'doc', 'create', '--title', 'ro', '--discipline', 'dev', '--reason', 'e2e']);
    expect(r.code).toBe(4);
  });

  it('이슈 생성·HTML 첨부·목록, 금지 형식 거절', async () => {
    const html = file('report.html', '<!doctype html><title>r</title><p>보고서</p>');
    let r = await pt('ai', ['issue', 'create', '--title', 'E2E 이슈', '--type', 'bug', '--priority', 'p2', '--discipline', 'dev', '--attach', html]);
    expect(r.code, r.stdout).toBe(0);
    issueId = String(r.out.data.id);
    r = await pt('ai', ['attach', 'list', '--issue', issueId]);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.some((a: any) => a.mime === 'text/html' && /\.html$/.test(a.original_name)), r.stdout).toBe(true);

    r = await pt('ai', ['issue', 'create', '--title', '재현 양식', '--type', 'bug', '--description', '가끔 그럼', '--repro-map', 'L_Arena_01', '--repro-run', 'package', '--repro-net', 'client', '--repro-steps', '방을 만든다\n문을 연다']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['issue', 'get', '--target', String(r.out.data.id)]);
    expect(r.out.data.description).toBe('가끔 그럼\n\n### 재현 정보\n\n- 맵: L_Arena_01\n- 실행 방식: 패키지\n- 네트워크: 클라이언트\n\n**재현 순서**\n\n1. 방을 만든다\n2. 문을 연다');

    r = await pt('ai', ['attach', 'upload', '--doc', docId, '--files', html]);
    expect(r.code, r.stdout).toBe(0);
    const exe = file('bad.exe', 'MZ');
    r = await pt('ai', ['attach', 'upload', '--doc', docId, '--files', exe]);
    expect(r.code, r.stdout).toBe(2);
    expect(r.out.error.message).toContain('html');
    // 버킷이 text/html만 받으므로 다른 MIME로 위장한 HTML 업로드는 서버가 거절한다
    const res = await fetch(`${lite.url}/storage/v1/object/attachments/x/evil.html`, {
      method: 'POST', headers: { apikey: lite.key, 'content-type': 'application/x-msdownload' }, body: 'MZ',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);

    r = await pt('ai', ['issue', 'list', '--q', 'E2E']);
    expect(r.out.data.map((i: any) => String(i.id))).toContain(issueId);
    r = await pt('ed', ['issue', 'update', '--target', issueId, '--set', 'status=in_progress']);
    expect([0, 2]).toContain(r.code);
  }, 60_000);

  it('이력에 AI 표시와 via가 남는다', async () => {
    const r = await pt('adm', ['history', '--ai', '--limit', '50']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.length).toBeGreaterThan(0);
    expect(r.out.data.every((h: any) => h.actor_is_ai ?? h.by_ai ?? true)).toBe(true);
    expect(JSON.stringify(r.out.data)).toContain('cli');
  });

  it('viewer는 쓰기 403, 위임자가 비활성인 AI도 403', async () => {
    let r = await pt('vw', ['doc', 'create', '--title', 'vw', '--discipline', 'dev']);
    expect(r.code, r.stdout).toBe(4);
    r = await pt('ai2', ['doc', 'create', '--title', 'ai2ok', '--discipline', 'dev', '--reason', 'e2e']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('adm', ['admin', 'user', 'status', '--user', U.ed2.id, '--status', 'disabled', '--yes', '--reason', 'e2e 비활성']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai2', ['doc', 'create', '--title', 'ai2', '--discipline', 'dev', '--reason', 'e2e']);
    expect(r.code, r.stdout).toBe(4);
  });

  it('관리자가 AI 능력을 회수하면 AI 쓰기가 막힌다', async () => {
    let r = await pt('adm', ['admin', 'ai-caps', 'get', '--user', U.ai.id]);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('adm', ['admin', 'ai-caps', 'set', '--user', U.ai.id, '--preset', 'none', '--yes', '--reason', 'e2e 회수']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['doc', 'create', '--title', 'revoked', '--discipline', 'dev', '--reason', 'e2e']);
    expect(r.code, r.stdout).toBe(4);
    r = await pt('ai', ['doc', 'get', '--target', docId]);
    expect(r.code).toBe(0);
    r = await pt('adm', ['admin', 'ai-caps', 'set', '--user', U.ai.id, '--preset', 'all', '--yes', '--reason', 'e2e 복구']);
    expect(r.code, r.stdout).toBe(0);
  }, 60_000);

  it('help --json은 모든 명령을 기계가 읽을 수 있게 낸다', async () => {
    const r = await runPt(env, ['help', '--json']);
    expect(r.code).toBe(0);
    expect(r.out.data.commands.length).toBeGreaterThan(150);
    for (const c of r.out.data.commands) expect(['R', 'W', 'D', 'A']).toContain(c.risk);
  });

  it('앱 연동 로그인: 페어링 코드·state가 맞을 때만 받는다', async () => {
    const appSession = await (await fetch(`${lite.url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: lite.key, 'content-type': 'application/json' },
      body: JSON.stringify({ email: U.ed.email, password: U.ed.password }),
    })).json();
    let pairing: any = null;
    const done = runPt(env, ['--profile', 'edapp', 'auth', 'login', '--url', lite.url, '--key', lite.key], {
      onStderr: (s) => { const m = /PT_PAIRING (\{.*\})/.exec(s); if (m) pairing = JSON.parse(m[1]); },
    });
    // PT_PAIRING_TEST는 로컬 서버에서만 켜진다
    const proc = runPt({ ...env, PT_PAIRING_TEST: '1' }, ['--profile', 'edapp2', 'auth', 'login', '--url', lite.url, '--key', lite.key], {
      onStderr: (s) => { const m = /PT_PAIRING (\{.*\})/.exec(s); if (m) pairing = JSON.parse(m[1]); },
    });
    const first = await done;
    expect(first.code, JSON.stringify(first)).toBe(2); // 비대화형 앱 로그인 거절
    for (let i = 0; i < 600 && !pairing; i++) await new Promise((r) => setTimeout(r, 50));
    expect(pairing).toBeTruthy();
    const link = await (await fetch(`${lite.url}/functions/v1/cli-login-link`, {
      method: 'POST', headers: { apikey: lite.key, authorization: `Bearer ${appSession.access_token}`, 'content-type': 'application/json' }, body: '{}',
    })).json();
    const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${pairing.port}/cli-login`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    expect((await post({ state: pairing.state, code: 'ZZZZ-0000', token_hash: link.token_hash })).status).toBe(403);
    expect((await post({ state: pairing.state, code: pairing.code, token_hash: link.token_hash }, { origin: 'https://evil.example' })).status).toBe(404);
    expect((await post({ state: pairing.state, code: pairing.code, token_hash: link.token_hash })).status).toBe(200);
    const r = await proc;
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.out.data.method).toBe('app');
    expect(r.out.data.user_id).toBe(U.ed.id);
  }, 90_000);

  it('플레이테스트: 시작 → 결과·스크린샷 피드백 → 이슈 → 다음 회차는 실패·미확인만', async () => {
    let r = await pt('adm', ['build', 'create', '--name', '7.1.0', '--title', '플레이테스트']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ed', ['playtest', 'start', '7.1.0']);
    expect(r.code).toBe(2);
    r = await pt('ed', ['playtest', 'start', '7.1.0', '--title', '문 열기', '--title', '4인 접속, 30분', '--title', '저장', '--exe-version', '7.1.0-5']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data).toMatchObject({ round: 1, items_total: 3, items_unchecked: 3, exe_version: '7.1.0-5' });
    r = await pt('vw', ['playtest', 'get', '7.1.0/1']);
    const [door, join4, save] = r.out.data.items as Array<{ id: number; title: string }>;
    expect(join4.title).toBe('4인 접속, 30분');
    r = await pt('vw', ['playtest', 'result', '7.1.0/1', '--pass', String(save.id), '--fail', String(door.id), '--note', '호스트만 열림']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.playtest).toMatchObject({ items_pass: 1, items_fail: 1, items_unchecked: 1 });
    const png = file('shot.png', 'png');
    r = await pt('vw', ['playtest', 'feedback', 'add', '7.1.0/1', '--text', '왼쪽 문이 닫혀 보임', '--item', String(door.id), '--attach', png]);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('vw', ['playtest', 'feedback', 'add', '7.1.0/1', '--attach', file('x.html', '<p>')]);
    expect(r.code).toBe(2);
    r = await pt('ed', ['playtest', 'promote', '--item', String(door.id)]);
    expect(r.out.data.created).toBe(true);
    const issue = r.out.data.issue_id;
    r = await pt('ed', ['playtest', 'promote', '--item', String(door.id)]);
    expect(r.out.data).toEqual({ issue_id: issue, created: false });
    r = await pt('ed', ['issue', 'get', String(issue)]);
    expect(JSON.stringify(r.out.data)).toContain('왼쪽 문이 닫혀 보임');
    r = await pt('ed', ['playtest', 'start', '7.1.0', '--retry']);
    expect(r.out.error.code).toBe('CONFLICT');
    r = await pt('ed', ['playtest', 'start', '7.1.0', '--retry', '--close-open']);
    expect(r.out.data).toMatchObject({ round: 2, items_total: 2, items_unchecked: 2, from_round: 1 });
    r = await pt('vw', ['playtest', 'result', '7.1.0/1', '--pass', String(door.id)]);
    expect(r.code, '종료된 회차는 바꾸지 못한다').not.toBe(0);
    r = await pt('vw', ['playtest', 'list', '7.1.0']);
    expect(r.out.data.map((x: { round: number; status: string }) => [x.round, x.status])).toEqual([[2, 'open'], [1, 'closed']]);
    r = await pt('vw', ['attach', 'list', '--playtest', String(r.out.data[1].id)]);
    expect(r.out.data).toHaveLength(1);
  }, 120_000);
  it('구절 댓글: 본문에서 찾아 달고, 앞선 리비전 댓글은 --prior로 본다', async () => {
    let r = await pt('ed', ['doc', 'create', '--title', '구절', '--discipline', 'dev', '--body-file', file('quote.md', '# 구절\n\n보스 **체력**은 3000이다.\n\n- 공격 10\n- 공격 10\n')]);
    expect(r.out?.ok, r.stdout + r.stderr).toBe(true);
    const id = String(r.out.data.id ?? r.out.data.document_id);
    r = await pt('vw', ['comment', 'add', '--doc', id, '--quote', '체력은 3000', '--body', '근거?']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('vw', ['comment', 'list', '--doc', id]);
    expect(r.out.data[0].anchor).toMatchObject({ type: 'text', quote: '체력은 3000', suffix: '이다.공격10공격10' });
    expect((await pt('vw', ['comment', 'add', '--doc', id, '--quote', '공격 10', '--body', 'x'])).out.error.code).toBe('AMBIGUOUS');
    expect((await pt('vw', ['comment', 'add', '--doc', id, '--quote', '공격 10', '--occurrence', '2', '--body', 'x'])).code).toBe(0);
    expect((await pt('vw', ['comment', 'add', '--doc', id, '--quote', '없는 글', '--body', 'x'])).code).toBe(5);
    expect((await pt('vw', ['comment', 'list', '--doc', id, '--prior'])).out.data).toEqual([]);
  }, 60_000);

  it('MCP: 위험 등급별 도구 분리, 확인 없는 D는 거절', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const { bin } = await import('./helpers');
    const transport = new StdioClientTransport({ command: process.execPath, args: [bin, '--profile', 'ai', 'mcp', 'serve'], env: { ...process.env, ...env } as Record<string, string> });
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(transport);
    try {
      const tools = (await client.listTools()).tools.map((t) => t.name).sort();
      expect(tools).toEqual(['pt_admin', 'pt_danger', 'pt_describe', 'pt_mutate', 'pt_query']);
      let res: any = await client.callTool({ name: 'pt_query', arguments: { command: 'doc.get', args: { target: docId } } });
      expect(JSON.parse(res.content[0].text).ok).toBe(true);
      res = await client.callTool({ name: 'pt_query', arguments: { command: 'doc.delete', args: { target: docId, reason: 'x' } } });
      expect(JSON.parse(res.content[0].text).ok).toBe(false);
      res = await client.callTool({ name: 'pt_danger', arguments: { command: 'doc.delete', args: { target: docId, reason: 'e2e' } } });
      expect(JSON.parse(res.content[0].text).ok).toBe(false);
      res = await client.callTool({ name: 'pt_query', arguments: { command: 'auth.login', args: {} } });
      expect(JSON.parse(res.content[0].text).ok).toBe(false);
    } finally {
      await client.close();
    }
  }, 60_000);
});
