// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseArgv } from '../src/argv';
import { commands } from '../src/registry/index';
import { EXIT, exitCode, fromServer, PtError } from '../src/core/errors';
import { failure, redact, success } from '../src/core/envelope';
import { canonical, decodeCursor, encodeCursor, inputHash, RequestIds, uuidV5 } from '../src/core/ids';
import { compose, eolOf, split, toLf, withEol, hasConflictMarkers } from '../src/edit/frontmatter';
import { applyPatch, decompose, findHeading, lint, visible } from '../src/edit/blocks';
import { merge3 } from '../src/edit/merge';
import { summarize, diffScenes } from '../src/edit/canvas';
import { listTools, mcpCommands, TOOLS } from '../src/mcp/server';
import { describe as describeCmd } from '../src/commands/meta';
import { pathAdd, pathCommand, pathHas, pathRemove } from '../src/core/winpath';
import { isAnonJwt, validateServer } from '../src/core/config';

const meta = { request_id: null, duration_ms: 0, cli_version: '0.5.0', server: null, profile: null };

describe('argv', () => {
  it('가장 긴 접두어로 명령을 찾고 kebab 플래그를 snake로 바꾼다', () => {
    const p = parseArgv(['doc', 'lease', 'take-over', '12', '--reason', '급함', '--yes']);
    expect(p.name).toBe('doc.lease.take-over');
    expect(p.args.target).toBe('12');
    expect(p.globals.yes).toBe(true);
    expect(p.args.reason ?? p.globals.reason).toBe('급함');
    expect(parseArgv(['doc', 'section', 'set', '--body-file', 'a.md']).args.body_file).toBe('a.md');
  });
  it('명령 앞의 전역 옵션도 읽는다', () => {
    const p = parseArgv(['--profile', 'ai', '--dry-run', 'doc', 'get', '7', '--meta-only']);
    expect(p.name).toBe('doc.get');
    expect(p.globals.profile).toBe('ai');
    expect(p.globals.dryRun).toBe(true);
    expect(p.args).toMatchObject({ target: '7', meta_only: true });
  });
  it('모르는 옵션·남는 인자는 USAGE', () => {
    expect(() => parseArgv(['doc', 'get', '--nope'])).toThrow(PtError);
    expect(() => parseArgv(['doc', 'get', '1', '2'])).toThrow(/너무 많습니다/);
  });
  it('--version / -v / -V는 version 명령', () => {
    for (const f of ['--version', '-v', '-V']) expect(parseArgv([f]).name).toBe('version');
    expect(parseArgv(['--profile', 'ai', '--version']).name).toBe('version');
    expect(parseArgv(['doc', 'get', '1', '--meta-only']).name).toBe('doc.get');
  });
  it('--no- 부정 불리언', () => {
    expect(parseArgv(['issue', 'attach', '1', 'a.png', '--no-no-append']).args.no_append).toBe(false);
  });
});

describe('레지스트리 불변식', () => {
  it('명령 이름이 겹치지 않고 위험 등급이 있다', () => {
    const names = commands.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of commands) expect(['R', 'W', 'D', 'A']).toContain(c.risk);
  });
  it('help 설명은 JSON Schema로 직렬화된다', () => {
    for (const c of commands) {
      const d = describeCmd(c) as { input_schema: { type: string } };
      expect(d.input_schema.type).toBe('object');
      JSON.stringify(d);
    }
  });
  it('모든 앱 기능 영역이 있다', () => {
    const prefixes = new Set(commands.map((c) => c.name.split('.')[0]));
    for (const p of ['auth', 'doc', 'canvas', 'table', 'datatable', 'build', 'category', 'item', 'issue', 'review', 'ack', 'comment', 'notify', 'calendar', 'search', 'history', 'attach', 'template', 'discipline', 'admin', 'plan', 'mcp', 'help']) {
      expect(prefixes.has(p), p).toBe(true);
    }
  });
});

describe('오류·봉투', () => {
  it('종료 코드 표', () => {
    expect(EXIT).toMatchObject({ OK: 0, USAGE: 2, AUTH: 3, FORBIDDEN: 4, NOT_FOUND: 5, CONFLICT: 6, LIMIT: 7, INVALID: 8, CONFIRM_REQUIRED: 9, NETWORK: 10, UNSUPPORTED: 11 });
    expect(exitCode('AMBIGUOUS')).toBe(2);
  });
  it('서버 SQLSTATE를 분류한다', () => {
    expect(fromServer({ code: 'PT409', message: 'stale' }, 409).code).toBe('CONFLICT');
    expect(fromServer({ code: 'PT403', message: 'no' }, 403).code).toBe('FORBIDDEN');
    expect(fromServer({ code: 'PT429', message: 'slow' }, 429).code).toBe('LIMIT');
    expect(fromServer({ code: '42501', message: 'denied' }, 403).code).toBe('FORBIDDEN');
    expect(fromServer({ code: 'PGRST202', message: 'nofn' }, 404).code).toBe('UNSUPPORTED');
  });
  it('성공·실패 봉투는 같은 모양이고 비밀을 가린다', () => {
    const ok = success('x', { a: 1 }, meta);
    expect(ok).toMatchObject({ schema: 'pt.v1', ok: true, command: 'x' });
    const f = failure('x', new PtError('FORBIDDEN', 'no'), meta);
    expect(f.exit).toBe(4);
    expect(f.envelope).toMatchObject({ schema: 'pt.v1', ok: false, error: { code: 'FORBIDDEN' } });
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijklmnop';
    const red = JSON.stringify(redact({ t: jwt, lease_token: 'abc', k: 'sb_secret_123456789', nested: { msg: `token ${jwt}` } }));
    expect(red).not.toContain(jwt);
    expect(red).not.toContain('sb_secret_123456789');
    expect(red).not.toContain('"abc"');
  });
});

describe('ids', () => {
  it('정규 JSON·입력 해시는 키 순서와 무관', () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(inputHash('f', { a: 1, b: 2 })).toBe(inputHash('f', { b: 2, a: 1 }));
  });
  it('UUID v5는 결정적이고 RequestIds는 단계마다 다르다', () => {
    const ns = '6f1c9a52-0d7e-4b8c-9a51-3e2f6a7b8c90';
    expect(uuidV5(ns, 'a')).toBe(uuidV5(ns, 'a'));
    expect(uuidV5(ns, 'a')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab]/);
    const ids = new RequestIds(ns);
    const first = ids.peek();
    expect(ids.next()).toBe(first);
    expect(ids.next()).not.toBe(first);
  });
  it('커서는 명령·필터·서버가 바뀌면 거부한다', () => {
    const c = encodeCursor('issue.list', { status: 'todo' }, 'a.supabase.co', [1, 'x']);
    expect(decodeCursor(c, 'issue.list', { status: 'todo' }, 'a.supabase.co')).toEqual([1, 'x']);
    expect(() => decodeCursor(c, 'issue.list', { status: 'done' }, 'a.supabase.co')).toThrow();
    expect(() => decodeCursor(c, 'doc.list', { status: 'todo' }, 'a.supabase.co')).toThrow();
    expect(() => decodeCursor(c, 'issue.list', { status: 'todo' }, 'b.supabase.co')).toThrow();
  });
});

describe('머리말·줄끝', () => {
  const front = { pt_doc: 3, pt_base_rev: 5, pt_kind: 'markdown' as const, pt_title: '제목: "따옴표"', pt_server: 'x.supabase.co', pt_eol: 'crlf' as const };
  it('compose ↔ split 왕복', () => {
    const text = compose(front, '# a\r\n본문\r\n');
    const s = split(text);
    expect(s.front).toEqual(front);
    expect(s.body).toBe('# a\n본문\n');
  });
  it('CRLF 보존', () => {
    expect(eolOf('a\r\nb')).toBe('crlf');
    expect(withEol('a\nb\n', 'crlf')).toBe('a\r\nb\r\n');
    expect(toLf('a\r\nb\rc')).toBe('a\nb\nc');
    expect(split('﻿' + compose(front, 'x')).front?.pt_doc).toBe(3);
  });
  it('충돌 표식 감지', () => {
    expect(hasConflictMarkers('a\n<<<<<<< 내 파일\nb\n=======\nc\n>>>>>>> 서버 최신\n')).toBe(true);
    expect(hasConflictMarkers('a\n=====\n')).toBe(false);
  });
});

describe('블록·패치', () => {
  const src = '# 개요\n\n첫 문단\n\n## 규칙\n\n- 하나\n- 둘\n\n## 규칙\n\n중복\n';
  it('콜아웃·접기·문서 링크가 든 본문도 원문 그대로 나누고 경고하지 않는다', () => {
    const md = '# 전투\n\n> [!NOTE]\n> 내용\n\n<details>\n<summary>예시</summary>\n\n## 안쪽 제목\n\n[경제](DOC-2)\n\n</details>\n\n## 끝\n\n값\n';
    expect(decompose(md).map((x) => x.raw).join('')).toBe(md);
    expect(applyPatch(md, [{ op: 'replace_section', heading: '끝', body: '## 끝\n\n새 값\n' }])).toBe(md.replace('값', '새 값'));
    expect(lint(md)).toEqual([]);
    expect(lint('<div>상자</div>\n').length).toBe(1);
  });
  it('블록 ID는 안정적이고 공백 블록은 숨긴다', () => {
    const b = visible(decompose(src));
    expect(b.map((x) => x.id)[0]).toMatch(/#0$/);
    expect(decompose(src).map((x) => x.raw).join('')).toBe(src);
  });
  it('같은 제목이 둘이면 AMBIGUOUS', () => {
    expect(() => findHeading(decompose(src), '규칙')).toThrow(/2|여러|AMBIG/i);
  });
  it('겹치지 않는 연산은 뒤에서부터 적용, 겹치면 거부', () => {
    const b = visible(decompose(src));
    const para = b.find((x) => x.raw.startsWith('첫 문단'))!;
    const out = applyPatch(src, [{ op: 'replace', id: para.id, body: '바뀐 문단' }, { op: 'insert_before', id: b[0].id, body: '머리' }]);
    expect(out).toMatch(/^머리\n+# 개요/);
    expect(out).toContain('바뀐 문단');
    expect(() => applyPatch(src, [{ op: 'replace', id: para.id, body: 'a' }, { op: 'delete', id: para.id }])).toThrow();
    expect(() => applyPatch(src, [{ op: 'replace', id: para.id, body: 'a', expect_hash: '000000000000' }])).toThrow();
  });
});

describe('3방향 병합', () => {
  it('겹치지 않는 변경은 합친다', () => {
    const m = merge3('a\nb\nc\n', 'A\nb\nc\n', 'a\nb\nC\n');
    expect(m).toEqual({ text: 'A\nb\nC\n', conflicts: 0 });
  });
  it('같은 줄을 다르게 바꾸면 표식을 남긴다', () => {
    const m = merge3('a\nb\n', 'X\nb\n', 'Y\nb\n');
    expect(m.conflicts).toBe(1);
    expect(hasConflictMarkers(m.text)).toBe(true);
  });
  it('양쪽이 같게 바꾸면 충돌이 아니다', () => {
    expect(merge3('a\n', 'b\n', 'b\n')).toEqual({ text: 'b\n', conflicts: 0 });
  });
});

describe('캔버스', () => {
  const scene = (els: object[]) => JSON.stringify({ type: 'excalidraw', version: 2, elements: els, appState: {} });
  it('요약과 차이', () => {
    const a = scene([{ id: '1', type: 'rectangle', version: 1, isDeleted: false }]);
    // version만 바뀐 것은 변경이 아니다 → x를 바꾼다
    const b = scene([{ id: '1', type: 'rectangle', version: 2, x: 10, isDeleted: false },{ id: '2', type: 'text', text: 'hi', version: 1, isDeleted: false }]);
    expect(summarize(a)).toMatchObject({ element_count: 1 });
    const d = diffScenes(a, b) as { added: unknown[]; changed: unknown[] };
    expect(d.added.length).toBe(1);
    expect(d.changed.length).toBe(1);
  });
});

describe('MCP 등급 분리', () => {
  it('도구는 다섯 개이고 각 명령은 자기 등급 도구에만 있다', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(['pt_describe', 'pt_query', 'pt_mutate', 'pt_danger', 'pt_admin']);
    const tools = listTools(false);
    const seen = new Map<string, string>();
    for (const t of tools) {
      const en = (t.inputSchema as { properties?: { command?: { enum?: string[] } } }).properties?.command?.enum ?? [];
      for (const n of en) { expect(seen.has(n), n).toBe(false); seen.set(n, t.name); }
    }
    for (const c of mcpCommands()) expect(seen.get(c.name), c.name).toBe(TOOLS.find((t) => t.risk === c.risk)!.name);
  });
  it('비밀 입력 명령은 MCP에 없다', () => {
    const names = mcpCommands().map((c) => c.name);
    for (const n of ['auth.login', 'me.password', 'admin.user.reset-password', 'admin.signup-code.set', 'mcp.serve']) expect(names).not.toContain(n);
  });
  it('읽기 전용이면 쓰기 도구를 숨긴다', () => {
    expect(listTools(true).map((t) => t.name)).toEqual(['pt_describe', 'pt_query']);
  });
  it('D·A 도구는 confirm을 받는다', () => {
    for (const t of listTools(false)) {
      const props = (t.inputSchema as { properties: Record<string, unknown> }).properties;
      expect('confirm' in props).toBe(t.name === 'pt_danger' || t.name === 'pt_admin');
    }
  });
});

describe('사용자 PATH 편집(pt __path)', () => {
  const env = { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  const dir = 'C:\\Users\\me\\AppData\\Local\\PlanningTool\\bin';
  it('대소문자·끝 역슬래시·%변수%를 같은 폴더로 본다', () => {
    expect(pathHas('C:\\a;%LOCALAPPDATA%\\PlanningTool\\bin\\', dir, env)).toBe(true);
    expect(pathHas('C:\\a;c:\\users\\ME\\appdata\\local\\planningtool\\BIN', dir, env)).toBe(true);
    expect(pathHas('C:\\a;C:\\Users\\me\\AppData\\Local\\PlanningTool', dir, env)).toBe(false);
  });
  it('추가는 한 번만, 원문 항목(%변수%)은 그대로 두고 빈 칸은 정리', () => {
    const before = '%USERPROFILE%\\bin;;C:\\tools;';
    const after = pathAdd(before, dir, env);
    expect(after).toBe(`%USERPROFILE%\\bin;C:\\tools;${dir}`);
    expect(pathAdd(after, dir, env)).toBe(after);
    expect(pathAdd('', dir, env)).toBe(dir);
  });
  it('제거는 같은 폴더의 모든 표기를 지우고 나머지는 순서대로 남긴다', () => {
    const v = `%USERPROFILE%\\bin;${dir};C:\\tools;%LOCALAPPDATA%\\PlanningTool\\bin`;
    expect(pathRemove(v, dir, env)).toBe('%USERPROFILE%\\bin;C:\\tools');
    expect(pathRemove('C:\\tools', dir, env)).toBe('C:\\tools');
  });
  it('사용법 오류는 exit 2', () => {
    expect(pathCommand(['nope', 'C:\\x']).exit).toBe(2);
    expect(pathCommand([]).exit).toBe(2);
  });
});

describe('서버 키 검사', () => {
  const jwt = (payload: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2ln`;
  it('sb_publishable_와 이전 anon JWT는 받고 다른 role·secret은 거절한다', () => {
    expect(validateServer('https://x.supabase.co', 'sb_publishable_abc').key).toBe('sb_publishable_abc');
    expect(validateServer('https://x.supabase.co', jwt({ role: 'anon' })).url).toBe('https://x.supabase.co');
    expect(isAnonJwt(jwt({ role: 'authenticated' }))).toBe(false);
    expect(() => validateServer('https://x.supabase.co', jwt({ role: 'supabase_admin' }))).toThrow(/publishable/);
    expect(() => validateServer('https://x.supabase.co', 'sb_secret_abc')).toThrow(PtError);
    expect(isAnonJwt('eyJ.not-json.x')).toBe(false);
  });
});

describe('설정 파일 동시 쓰기', () => {
  it('rename·읽기의 일시 EPERM·EACCES·EBUSY만 다시 시도한다', async () => {
    const { retryTransient } = await import('../src/core/config');
    const fail = (code: string) => Object.assign(new Error(code), { code });
    let n = 0;
    expect(retryTransient(() => { if (++n < 3) throw fail(n === 1 ? 'EPERM' : 'EBUSY'); return 'ok'; })).toBe('ok');
    expect(n).toBe(3);
    n = 0;
    expect(() => retryTransient(() => { n++; throw fail('ENOENT'); })).toThrow('ENOENT');
    expect(n).toBe(1);
    n = 0;
    expect(() => retryTransient(() => { n++; throw fail('EACCES'); }, 4)).toThrow('EACCES');
    expect(n).toBe(4);
  });
});
