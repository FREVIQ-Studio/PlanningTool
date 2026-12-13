// @vitest-environment node
// pt chat 단위 시험: 대상 해석, AI 안전장치, 객체 details 해석(PT422), 가림, MCP 노출 (docs/design/messenger-design.md 10)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockedName, checkBody, messageId, parseTarget, statusExpiry } from '../src/commands/chat';
import { fromServer, PtError } from '../src/core/errors';
import { redact } from '../src/core/envelope';
import { AI_SEND_LIMITS, aiSendCheck, aiSendRecord, messengerError } from '../src/core/messenger';
import { listTools, mcpCommands } from '../src/mcp/server';
import { commands } from '../src/registry/index';
import { computeInputHash } from '../../messenger/protocol/src/node';

describe('대상 해석', () => {
  it('채널·DM·메시지 키', () => {
    expect(parseTarget('#전투-기획')).toEqual({ kind: 'channel_name', name: '전투-기획' });
    expect(parseTarget('전투-기획')).toEqual({ kind: 'channel_name', name: '전투-기획' });   // PowerShell에서 #는 주석
    expect(parseTarget('12')).toEqual({ kind: 'channel_id', id: 12 });
    expect(parseTarget('c:12')).toEqual({ kind: 'channel_id', id: 12 });
    expect(parseTarget('@김기획')).toEqual({ kind: 'user', ref: '김기획' });
    expect(parseTarget('@me')).toEqual({ kind: 'user', ref: 'me' });
    expect(parseTarget('6f1c2b8e-3d4a-5e6f-8a9b-0c1d2e3f4a5b')).toEqual({ kind: 'user', ref: '6f1c2b8e-3d4a-5e6f-8a9b-0c1d2e3f4a5b' });
    // NFD로 들어온 한글 이름도 NFC로 맞춘다
    expect(parseTarget('#전투'.normalize('NFD'))).toEqual({ kind: 'channel_name', name: '전투' });
    expect(() => parseTarget('@')).toThrow(PtError);
    expect(messageId('MSG-42')).toBe(42);
    expect(messageId('msg-7')).toBe(7);
    expect(messageId(9)).toBe(9);
    expect(() => messageId('DOC-1')).toThrow(/메시지 키/);
    expect(() => messageId('0')).toThrow(PtError);
  });
});

describe('AI 안전장치(로컬)', () => {
  let dir = '';
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'pt-chat-')); process.env.PT_CONFIG_DIR = dir; });
  afterAll(() => { delete process.env.PT_CONFIG_DIR; rmSync(dir, { recursive: true, force: true }); });

  it('@채널·@여기는 AI만 막고, 본문 8,000자', () => {
    expect(() => checkBody('@[채널](channel) 공지', true)).toThrow(expect.objectContaining({ code: 'FORBIDDEN', reason: 'ai_broadcast_forbidden' }));
    expect(() => checkBody('@[여기](here) 모여요', true)).toThrow(PtError);
    expect(() => checkBody('@[채널](channel) 공지', false)).not.toThrow();
    expect(() => checkBody(`@[김기획](6f1c2b8e-3d4a-5e6f-8a9b-0c1d2e3f4a5b) 확인`, true)).not.toThrow();
    expect(() => checkBody('가'.repeat(8001), false)).toThrow(expect.objectContaining({ code: 'INVALID', reason: 'body_too_long' }));
  });

  it('시간당 60건·하루 300건, 다시 보낼 시각을 알린다', () => {
    const uid = '11111111-2222-4333-8444-555555555555';
    const t0 = Date.parse('2026-12-11T00:00:00Z');
    for (let i = 0; i < AI_SEND_LIMITS.perHour; i++) aiSendRecord(uid, t0 + i * 1000);
    let err: PtError | undefined;
    try { aiSendCheck(uid, t0 + 120_000); } catch (e) { err = e as PtError; }
    expect(err?.code).toBe('LIMIT');
    expect(err?.details?.retry_at).toBe(new Date(t0 + 3_600_000).toISOString());
    expect(() => aiSendCheck(uid, t0 + 3_600_000 + 60_000)).not.toThrow();   // 한 시간이 지나면 풀린다
  });

  it('실행 파일 확장자(이중 확장자 포함)', () => {
    expect(blockedName('setup.exe')).toBe(true);
    expect(blockedName('report.pdf.exe')).toBe(true);
    expect(blockedName('report.exe.txt')).toBe(true);     // 그 앞 확장자도 본다
    expect(blockedName('Run.PS1')).toBe(true);
    expect(blockedName('보고서.pdf')).toBe(false);
    expect(blockedName('archive.tar.gz')).toBe(false);
  });
});

describe('메신저 오류 본문(details 객체)', () => {
  const res = (status: number, body: unknown) => ({ status, headers: {}, body: Buffer.from(JSON.stringify(body)) });

  it('PT422 validation → INVALID, issues를 그대로', () => {
    const e = messengerError(res(422, { code: 'PT422', message: '입력이 올바르지 않습니다.', details: { reason: 'validation', issues: [{ path: 'body', message: '너무 깁니다' }] } }));
    expect(e).toMatchObject({ code: 'INVALID', server_code: 'PT422', reason: 'validation' });
    expect(e.details?.issues).toEqual([{ path: 'body', message: '너무 깁니다' }]);
  });
  it('PT409 request_id_reused와 in_progress를 나눈다', () => {
    expect(messengerError(res(409, { code: 'PT409', message: 'x', details: { reason: 'request_id_reused' } })).code).toBe('REQUEST_ID_REUSED');
    expect(messengerError(res(409, { code: 'PT409', message: 'x', details: { reason: 'in_progress' } }))).toMatchObject({ code: 'CONFLICT', reason: 'in_progress' });
  });
  it('PT429 retry_at, PT401, PT403 능력, PT426, 쓰기 5xx는 outcome unknown', () => {
    const l = messengerError(res(429, { code: 'PT429', message: '한도', details: { reason: 'rate', retry_at: '2026-12-11T01:00:00.000Z' } }));
    expect(l).toMatchObject({ code: 'LIMIT', reason: 'rate' });
    expect(l.message).toMatch(/2026-12-11T01:00/);
    expect(messengerError(res(401, { code: 'PT401', message: 'x', details: { reason: 'reverify_required' } }))).toMatchObject({ code: 'AUTH', reason: 'reverify_required' });
    expect(messengerError(res(403, { code: 'PT403', message: 'x', details: { reason: 'capability_missing', capability: 'chat.write' } })).details?.capability).toBe('chat.write');
    expect(messengerError(res(426, { code: 'PT426', message: 'x', details: { reason: 'client_too_old', min_version: '0.6.0' } })).code).toBe('UNSUPPORTED');
    expect(messengerError(res(500, { code: 'PT500', message: 'x' }), true).outcome).toBe('unknown');
    expect(messengerError({ status: 502, headers: {}, body: Buffer.from('<html>') }).code).toBe('INTERNAL');
  });
  it('PostgREST의 문자열 details도 그대로 읽는다', () => {
    expect(fromServer({ code: 'PT409', message: 'x', details: '{"reason":"request_id_reused"}' }, 409).code).toBe('REQUEST_ID_REUSED');
    expect(fromServer({ code: 'PT409', message: 'x', details: { reason: 'request_id_reused' } }, 409).code).toBe('REQUEST_ID_REUSED');
  });
});

describe('가림', () => {
  it('fm_sess_ 모양, session_token·ticket 키', () => {
    const tok = 'fm_sess_' + 'A'.repeat(32);
    expect(redact(`토큰 ${tok} 끝`)).toBe('토큰 [가림] 끝');
    expect(redact({ session_token: tok, ticket: { kid: 'k1', payload: 'abc', sig: 'x' }, other: 'ok' })).toEqual({ session_token: '[가림]', ticket: '[가림]', other: 'ok' });
  });
});

describe('입력 해시', () => {
  it('protocol computeInputHash와 같은 글(op + 정규 JSON)', () => {
    // pt가 보내는 값은 서버가 같은 방식으로 계산해 대조한다(e2e에서 흉내 서버가 확인). 키 순서와 무관해야 한다.
    expect(computeInputHash('messages.send', { params: { channel_id: 3 }, body: { body: 'a', file_ids: [], thread_root_id: null } }))
      .toBe(computeInputHash('messages.send', { body: { thread_root_id: null, file_ids: [], body: 'a' }, params: { channel_id: 3 }, query: {} }));
  });
});

describe('상태 만료', () => {
  it('--for와 --until', () => {
    const now = new Date(2026, 11, 13, 14, 0).getTime();
    expect(statusExpiry({}, now)).toBeUndefined();
    expect(statusExpiry({ for: 'none' }, now)).toBeNull();
    expect(Date.parse(statusExpiry({ for: '30m' }, now)!)).toBe(now + 1_800_000);
    expect(Date.parse(statusExpiry({ for: 'today' }, now)!)).toBe(new Date(2026, 11, 14).getTime());
    expect(Date.parse(statusExpiry({ until: '2026-12-31T00:00:00Z' }, now)!)).toBe(Date.parse('2026-12-31T00:00:00Z'));
    for (const bad of [{ for: '2x' }, { for: '0m' }, { until: '언젠가' }, { until: '2020-01-01T00:00:00Z' }, { for: '1h', until: '2026-12-31T00:00:00Z' }]) {
      expect(() => statusExpiry(bad, now)).toThrow();
    }
  });
});

describe('레지스트리·MCP', () => {
  it('chat 명령의 등급과 능력', () => {
    const by = (n: string) => commands.find((c) => c.name === n)!;
    expect(by('chat.send')).toMatchObject({ risk: 'W', cap: 'chat.write', untrusted: true });
    expect(by('chat.read')).toMatchObject({ risk: 'R', untrusted: true });
    expect(by('chat.channel.create')).toMatchObject({ risk: 'W', cap: 'chat.manage' });
    expect(by('chat.channel.archive')).toMatchObject({ risk: 'D', cap: 'chat.manage' });
    expect(by('chat.admin.stats')).toMatchObject({ risk: 'R', cap: 'chat.admin', human: 'admin' });
    expect(by('admin.messenger.set')).toMatchObject({ risk: 'A', cap: 'human.only' });
    for (const c of commands.filter((x) => x.name.startsWith('chat.'))) expect(c.mcp).not.toBe(false);
  });
  it('MCP 도구는 그대로 5개이고 chat 명령이 등급별로 들어간다', () => {
    const tools = listTools(false);
    expect(tools.map((t) => t.name)).toEqual(['pt_describe', 'pt_query', 'pt_mutate', 'pt_danger', 'pt_admin']);
    const en = (n: string) => (tools.find((t) => t.name === n)!.inputSchema as { properties: { command: { enum: string[] } } }).properties.command.enum;
    expect(en('pt_query')).toEqual(expect.arrayContaining(['chat.read', 'chat.search', 'chat.refs', 'chat.inbox', 'admin.messenger.show']));
    expect(en('pt_mutate')).toEqual(expect.arrayContaining(['chat.send', 'chat.reply', 'chat.mark-read', 'chat.presence.set', 'chat.presence.clear', 'chat.file.upload']));
    expect(en('pt_danger')).toContain('chat.channel.archive');
    expect(en('pt_admin')).toContain('admin.messenger.set');
    expect(mcpCommands().some((c) => c.name === 'chat.status')).toBe(true);
  });
});
