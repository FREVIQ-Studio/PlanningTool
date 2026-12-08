// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bridge, tools } from './core.mjs';
import { publicError } from './errors.mjs';
import { tokenStore, windowsKeyring } from './keyring.mjs';
import { serve } from './mcp.mjs';
import { openSession, validateConfig } from './session.mjs';

const config = validateConfig('https://example.test', 'sb_publishable_fixture');
const uid = 'ce9463e1-5cf7-40b3-a2e1-dff79c1a0b61';
const password = 'fixture-password-never-output';
const draft = { title: '초안', content: '본문', reason: '규칙 보완' };
const fixtureSession = (n) => ({
  access_token: `fixture-access-${n}`,
  refresh_token: `fixture-refresh-${n}`,
  expires_in: 3600,
  user: { id: uid },
});
const directories = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'planningtool-bridge-test-'));
  directories.push(dir);
  return dir;
}

function memoryVault() {
  const data = new Map();
  let queue = Promise.resolve();
  return {
    data,
    read: vi.fn(async (key) => data.get(key) ?? null),
    write: vi.fn(async (key, value) => { data.set(key, value); }),
    remove: vi.fn(async (key) => { data.delete(key); }),
    withLock(fn) {
      const action = queue.then(fn);
      queue = action.catch(() => {});
      return action;
    },
  };
}

async function fixture(handler = () => Response.json([]), profile = {}) {
  const keyring = memoryVault();
  const directory = await tempDir();
  const calls = [];
  let rotations = 0;
  const fetchImpl = async (url, init) => {
    const target = new URL(url);
    expect(target.origin).toBe(config.url);
    expect(init.redirect).toBe('error');
    const headers = new Headers(init.headers);
    expect(headers.get('apikey')).toBe(config.key);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const call = { path: target.pathname, params: target.searchParams, body, headers };
    calls.push(call);
    if (target.pathname === '/auth/v1/token') {
      if (call.params.get('grant_type') === 'password') {
        expect(body).toMatchObject({ email: 'ai@example.test', password });
        return Response.json(fixtureSession(0));
      }
      expect(call.params.get('grant_type')).toBe('refresh_token');
      expect(body.refresh_token).toBe(fixtureSession(rotations).refresh_token);
      return Response.json(fixtureSession(++rotations));
    }
    expect(headers.get('authorization')).toMatch(/^Bearer fixture-access-\d+$/);
    if (target.pathname === '/rest/v1/rpc/get_my_profile') {
      return Response.json([{ id: uid, role: 'ai_drafter', status: 'active', must_change_password: false, ...profile }]);
    }
    return handler(call);
  };
  const options = { directory, keyring, fetchImpl };
  const session = await openSession(options);
  const login = () => session.login(config, 'ai@example.test', password);
  return { session, call: bridge(session).call, login, directory, keyring, options, calls };
}

describe('AI 계정과 세션', () => {
  it('공개 키와 HTTPS 원본만 허용한다', () => {
    for (const url of ['http://example.test', 'https://user:pass@example.test', 'https://example.test/path', 'https://example.test/?key=foo']) {
      expect(() => validateConfig(url, config.key)).toThrow();
    }
    expect(() => validateConfig(config.url, 'private-fixture')).toThrow();
  });

  it('설정에 URL과 공개 키만 저장하고 다른 프로젝트를 거부한다', async () => {
    const f = await fixture();
    expect(await f.login()).toEqual({ id: uid, role: 'ai_drafter' });
    const json = await readFile(join(f.directory, 'ai-bridge.json'), 'utf8');
    expect(JSON.parse(json)).toEqual(config);
    expect([...f.keyring.data.values()].join(' ')).not.toMatch(/fixture-access|fixture-password/);
    const other = validateConfig('https://other.test', config.key);
    await expect(f.session.login(other, 'ai@example.test', password)).rejects.toMatchObject({ code: 'PROJECT_MISMATCH' });
    expect(f.calls.filter((call) => call.path.endsWith('/token'))).toHaveLength(1);
  });

  it.each([{ role: 'editor' }, { status: 'pending' }, { must_change_password: true }])('조건이 맞지 않는 계정은 저장하지 않는다 (%j)', async (profile) => {
    const f = await fixture(undefined, profile);
    await expect(f.login()).rejects.toMatchObject({ code: 'AI_REQUIRED' });
    expect(f.keyring.data.size).toBe(0);
  });

  it('두 프로세스 모델이 직렬로 최신 회전 토큰을 다시 읽는다', async () => {
    const f = await fixture();
    await f.login();
    const one = await openSession(f.options);
    const two = await openSession(f.options);
    const both = await Promise.all([one.get(), two.get()]);
    expect(both.map((entry) => entry.secrets[0])).toEqual(['fixture-access-1', 'fixture-access-2']);
    await f.session.logout();
    await expect(two.get()).rejects.toMatchObject({ code: 'LOGIN_REQUIRED' });
    expect(f.keyring.data.size).toBe(0);
  });
});

describe('Windows 자격 증명', () => {
  it('UTF-16 길이 1,000자 단위로 청크를 저장하고 복원한다', async () => {
    const keyring = memoryVault();
    const token = 'x'.repeat(2001);
    const store = tokenStore(keyring, 'demo');
    await store.write(token);
    expect([0, 1, 2].map((i) => keyring.data.get(`demo/a/${i}`).length)).toEqual([1000, 1000, 1]);
    expect(await store.read()).toBe(token);
  });

  it('승격 중 중단되면 완성된 임시 항목을 복구한다', async () => {
    const keyring = memoryVault();
    const store = tokenStore(keyring, 'demo');
    await store.write('old');
    const write = keyring.write.getMockImplementation();
    keyring.write.mockImplementation(async (name, value) => {
      if (name === 'demo/active') throw Error('interrupted');
      await write(name, value);
    });
    await expect(store.write('rotated')).rejects.toThrow();
    expect(keyring.data.get('demo/active')).toBe('a:1');
    keyring.write.mockImplementation(write);
    expect(await store.read()).toBe('rotated');
    expect(keyring.data.has('demo/pending')).toBe(false);
    expect(keyring.data.has('demo/a/0')).toBe(false);
  });

  it('완전하지 않은 임시 항목이 있으면 저장된 기존 슬롯을 사용한다', async () => {
    const keyring = memoryVault();
    const store = tokenStore(keyring, 'demo');
    await store.write('old');
    keyring.data.set('demo/pending', 'b:2');
    keyring.data.set('demo/b/0', 'partial');
    expect(await store.read()).toBe('old');
    expect(keyring.data.has('demo/pending')).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('실제 Windows 키링에서 청크 I/O와 프로세스 간 잠금을 검증한다', async () => {
    const path = join(await tempDir(), 'bridge.lock');
    const key = `planningtool-ai/test.invalid/${randomUUID()}`;
    const one = windowsKeyring(path);
    const two = windowsKeyring(path);
    const order = [];
    let enter;
    let release;
    const entered = new Promise((resolve) => { enter = resolve; });
    const released = new Promise((resolve) => { release = resolve; });
    try {
      // Start both helpers before timing contention.
      await two.read(key);
      const first = one.withLock(async () => {
        await one.write(key, '가'.repeat(1000));
        order.push('first entered');
        enter();
        await released;
        order.push('first leaving');
      });
      await Promise.race([entered, first]);
      const second = two.withLock(async () => {
        order.push('second entered');
        expect(await two.read(key)).toBe('가'.repeat(1000));
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      release();
      await Promise.all([first, second]);
      expect(order).toEqual(['first entered', 'first leaving', 'second entered']);
    } finally {
      release();
      await one.withLock(() => one.remove(key)).finally(() => { one.close(); two.close(); });
    }
  }, 10_000);
});

describe('공용 도구 코어와 RPC', () => {
  it('빌드 목록과 고정 리비전이 있는 빌드 항목을 조회한다', async () => {
    const f = await fixture(({ path, params }) => {
      if (path.endsWith('/builds')) return Response.json([{ id: 4, name: '1.0.0' }]);
      expect(path).toBe('/rest/v1/v_build_items');
      expect(params.get('build_id')).toBe('eq.4');
      return Response.json([{ id: 7, pinned_revision_id: 51, pinned_version_no: 2, pinned_rev_no: 3 }]);
    });
    await f.login();
    expect(await f.call('list_builds', { limit: 1 })).toMatchObject({ next_after_id: 4 });
    expect(await f.call('get_build', { id: 4, limit: 1 })).toMatchObject({
      build: { name: '1.0.0' }, items: [{ pinned_rev_no: 3 }], next_after_item_id: 7,
    });
  });

  it('검색 RPC를 호출하고 캔버스 본문 조각을 걸러낸다', async () => {
    const f = await fixture(({ path, body }) => {
      if (path.endsWith('/v_documents')) return Response.json([{ id: 6, kind: 'canvas' }]);
      expect(path).toBe('/rest/v1/rpc/search');
      expect(body).toEqual({ p_q: '검색' });
      return Response.json([{ id: 6, kind: 'document', snippet: '{"scene":3}' }]);
    });
    await f.login();
    expect(await f.call('search', { query: ' 검색 ' })).toEqual([{ id: 6, kind: 'document', snippet: null }]);
  });

  it('문서, 지정 리비전, 확정 버전과 줄 diff를 읽는다', async () => {
    const f = await fixture(({ path, params }) => {
      if (path.endsWith('/v_documents')) {
        return Response.json([{ id: 6, kind: 'markdown', head_rev_id: 12, head_rev_no: 2, latest_version_no: 1 }]);
      }
      expect(path).toBe('/rest/v1/doc_revisions');
      expect(params.get('document_id')).toBe('eq.6');
      const first = params.get('rev_no') === 'eq.1';
      return Response.json([{ rev_no: first ? 1 : 2, title: '문서', content: first ? '처음\n' : '변경\n' }]);
    });
    await f.login();
    expect(await f.call('get_document', { id: 6 })).toMatchObject({ latest_version_no: 1, content: '변경\n' });
    expect(await f.call('get_document', { id: 6, rev_no: 1 })).toMatchObject({ content: '처음\n' });
    const data = await f.call('get_revision_diff', { id: 6, from_rev_no: 1, to_rev_no: 2 });
    expect(data.diff).toContain('-처음\n+변경');
  });

  it('캔버스는 마크다운 본문 열을 요청하지 않고 줄 diff를 거부한다', async () => {
    const f = await fixture(({ path, params }) => {
      if (path.endsWith('/v_documents')) return Response.json([{ id: 6, kind: 'canvas', head_rev_id: 12 }]);
      expect(params.get('select').split(',')).not.toContain('content');
      return Response.json([{ rev_no: 1 }]);
    });
    await f.login();
    expect(await f.call('get_document', { id: 6 })).toMatchObject({ summary: '캔버스 문서' });
    await expect(f.call('get_revision_diff', { id: 6, from_rev_no: 1, to_rev_no: 2 })).rejects.toMatchObject({ code: 'UNSUPPORTED_KIND' });
  });

  it('초안 생성은 v2의 p JSON 인자만 보내고 결과에 새 요청 ID를 제공한다', async () => {
    const f = await fixture(({ path, body }) => {
      expect(path).toBe('/rest/v1/rpc/create_document_v2');
      expect(body).toEqual({ p: {
        title: draft.title, content: draft.content, reason: draft.reason, kind: 'markdown',
        parent_id: null, discipline: 'common', request_id: expect.any(String),
      } });
      return Response.json({ id: 6, rev_no: 1, duplicate: false });
    });
    await f.login();
    expect(await f.call('create_draft_document', { ...draft, discipline: 'common' })).toMatchObject({ id: 6, rev_no: 1, request_id: expect.any(String) });
  });

  it('인증 오류와 네트워크 실패를 재시도해도 같은 요청 ID와 전체 본문을 사용한다', async () => {
    const writes = [];
    const f = await fixture(({ path, body }) => {
      expect(path).toBe('/rest/v1/rpc/save_document_v2');
      writes.push(body);
      if (writes.length === 1) return Response.json({ message: 'expired' }, { status: 401 });
      if (writes.length === 2) throw Error('ambiguous response');
      return Response.json({ rev_no: 2, duplicate: true });
    });
    await f.login();
    const result = await f.call('save_draft', { ...draft, id: 6, base_rev_no: 1 });
    expect(writes).toEqual(Array(3).fill({ p: { title: draft.title, content: draft.content,
      change_note: draft.reason, id: 6, base_rev_no: 1, request_id: result.request_id } }));
    expect(result).toMatchObject({ rev_no: 2, duplicate: true });
  });

  it('409에서 최신 리비전과 작성자 및 지정 요청 ID만 전달한다', async () => {
    const f = await fixture(() => Response.json({
      code: 'PT409', message: password, hint: 'fixture-refresh-0',
      details: JSON.stringify({ reason: 'stale_base', head_rev_no: 3, by: '작성자', at: '2026-12-09T03:00:00Z', internal: password }),
    }, { status: 409 }));
    await f.login();
    const result = await f.call('save_draft', { ...draft, id: 6, base_rev_no: 1, request_id: uid }).catch(publicError);
    expect(result).toMatchObject({ code: 'PT409', head_rev_no: 3, by: '작성자', request_id: uid });
    expect(JSON.stringify(result)).not.toMatch(/fixture-password|fixture-refresh/);
    expect(f.calls.filter((call) => call.path.endsWith('save_document_v2'))).toHaveLength(1);
  });

  it('짧은 사유, 256KiB 초과, 알려지지 않은 입력을 호출 전에 거부한다', async () => {
    const f = await fixture();
    for (const args of [{ ...draft, reason: '  가 ' }, { ...draft, publish: true }]) {
      await expect(f.call('save_draft', { ...args, id: 6, base_rev_no: 1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    await expect(f.call('create_draft_document', { ...draft, discipline: 'dev', content: '가'.repeat(87_382) }))
      .rejects.toMatchObject({ code: 'CONTENT_LIMIT' });
    expect(f.calls).toHaveLength(0);
  });
});

describe('CLI와 stdio MCP', () => {
  it('stdio 초기화와 공개 도구 스키마를 반환하고 원격 오류를 숨긴다', async () => {
    const f = await fixture(() => Response.json({ message: password, details: 'fixture-access-0' }, { status: 400 }));
    await f.login();
    const lines = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'search', arguments: { query: 'test' } } },
    ].map((message) => JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const replies = [];
    const output = new Writable({ write(chunk, _encoding, done) { replies.push(String(chunk)); done(); } });
    await serve(Readable.from(lines), output, async () => f.session);
    const [init, list, error] = replies.map(JSON.parse);
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(list.result.tools.map((tool) => tool.name)).toEqual([
      'list_builds', 'get_build', 'search', 'get_document', 'get_revision_diff', 'create_draft_document', 'save_draft',
    ]);
    expect(tools.filter((tool) => !tool.annotations.readOnlyHint).every((tool) =>
      tool.inputSchema.required.includes('reason') && tool.inputSchema.additionalProperties === false)).toBe(true);
    expect(error.result.isError).toBe(true);
    expect(replies.join('')).not.toMatch(/fixture-password|fixture-access/);
  });

  it('성공 응답의 현재 인증 토큰도 도구 출력에서 가린다', async () => {
    const f = await fixture(() => Response.json([{ id: 1, name: 'fixture-access-0 fixture-refresh-0' }]));
    await f.login();
    expect(await f.call('list_builds')).toMatchObject({ builds: [{ name: '[가림] [가림]' }] });
  });

  it('비밀번호 argv 옵션을 거부하고 전달된 값을 stdout·stderr에 되쓰지 않는다', async () => {
    const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, [cli, 'login', '--password', password]).catch((error) => error);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('USAGE');
    expect(result.stdout + result.stderr).not.toContain(password);
  });
});
