// @vitest-environment node
// pt chat e2e: 실제 bin → PGlite PostgREST-lite(실제 마이그레이션, messenger-ticket 흉내) + 메신저 서버 흉내(HTTPS, 사설 CA 고정).
// 메신저 서버 흉내는 공유 계약(messenger/protocol)에서 만들었다(test/messenger/mockServer.ts). 실제 서버가 들어오면 같은 시험을 그쪽에 돌린다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureBuilt, makeHome, runPt } from './helpers';
import { findOpenssl, makeCa } from './messenger/certs';
import { startMockMessenger } from './messenger/mockServer';
import { makeKeys, ticketEdge } from './messenger/ticket';
// @ts-expect-error 타입 없는 mjs
import { startLite } from '../../scripts/lite/postgrest-lite.mjs';

const openssl = findOpenssl();
const AUD = 'folio-messenger:e2e';
let lite: any;
let mock: Awaited<ReturnType<typeof startMockMessenger>>;
const home = makeHome();
const env = { ...home.env, PT_AGENT: 'e2e-chat' };
const U: Record<string, { id: string; email: string; password: string }> = {};
const tickets = { issued: 0 };
const outputs: string[] = [];
const pt = async (profile: string, args: string[], stdin?: string) => {
  const r = await runPt(env, ['--profile', profile, ...args], { stdin });
  outputs.push(r.stdout, r.stderr);
  return r;
};
const file = (name: string, text: string | Buffer) => { const p = join(home.dir, name); writeFileSync(p, text); return p; };
let goodCa = '';
let otherCa = '';

async function login(profile: string, who: string) {
  const r = await pt(profile, ['auth', 'login', '--url', lite.url, '--key', lite.key, '--email', U[who].email, '--password-stdin'], U[who].password + '\n');
  expect(r.out?.ok, r.stdout + r.stderr).toBe(true);
}

beforeAll(async () => {
  if (!openssl) return;
  ensureBuilt();
  const good = makeCa(openssl, home.dir, 'good');
  const other = makeCa(openssl, home.dir, 'other', false);
  goodCa = good.caPem;
  otherCa = other.caPem;
  const keys = makeKeys('k1');
  mock = await startMockMessenger({ cert: good.leafPem, key: good.leafKey, aud: AUD, keys: { k1: keys.publicKey } });
  lite = await startLite({ edges: { 'messenger-ticket': ticketEdge(keys, AUD, tickets) } });
  U.adm = await lite.createUser('c_adm', { role: 'admin' });
  U.ed = await lite.createUser('c_ed', { role: 'editor' });
  U.vw = await lite.createUser('c_vw', { role: 'viewer' });
  U.ai = await lite.createUser('c_ai', { status: 'pending' });
  for (const w of ['adm', 'ed', 'vw']) await login(w, w);
  const r = await pt('adm', ['admin', 'user', 'approve', '--user', U.ai.id, '--role', 'ai_drafter', '--delegate', U.ed.id, '--yes', '--reason', 'e2e AI']);
  expect(r.code, r.stdout).toBe(0);
  await login('ai', 'ai');
}, 180_000);
afterAll(async () => { await lite?.close(); await mock?.close(); home.cleanup(); });

const endpointFile = (ca: string, name: string) => file(name, JSON.stringify({ urls: [mock.url], tls: { mode: 'pinned', ca_pem: [ca] }, updated_at: new Date().toISOString() }));

describe.skipIf(!openssl)('pt chat e2e (PGlite + 메신저 흉내)', () => {
  let plan = 0;
  let msgId = 0;

  it('주소가 등록되지 않았으면 UNSUPPORTED(11)', async () => {
    const r = await pt('ed', ['chat', 'status']);
    expect(r.code, r.stdout).toBe(11);
    expect(r.out.error.reason).toBe('messenger_not_registered');
    const s = await pt('vw', ['admin', 'messenger', 'show']);
    expect(s.out.data.registered).toBe(false);
  }, 60_000);

  it('admin messenger set: 사람 관리자만, 다른 CA면 TLS 실패, 맞는 루트면 접속·티켓 성공', async () => {
    let r = await pt('ed', ['admin', 'messenger', 'set', '--file', endpointFile(goodCa, 'ep.json'), '--yes', '--reason', '편집자']);
    expect(r.code, r.stdout).toBe(4);
    r = await pt('adm', ['admin', 'messenger', 'set', '--file', endpointFile(otherCa, 'ep-other.json'), '--yes', '--reason', '잘못된 루트']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.test.tls).toBe(false);
    expect(r.out.data.test.error.reason).toBe('tls');     // 등록된 루트만 믿는다(설계 4.4)
    r = await pt('ed', ['chat', 'status']);
    expect(r.code, r.stdout).toBe(10);
    r = await pt('adm', ['admin', 'messenger', 'set', '--file', endpointFile(goodCa, 'ep.json'), '--yes', '--reason', '설치']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.test).toMatchObject({ reachable: true, tls: true, auth: true, server_version: '0.0.0-mock', aud: AUD });
    r = await pt('vw', ['admin', 'messenger', 'show']);
    expect(r.out.data).toMatchObject({ registered: true, urls: [mock.url], tls_mode: 'pinned', ca_count: 1 });
  }, 60_000);

  it('status: 티켓으로 로그인하고 세션을 다시 쓴다', async () => {
    const before = mock.state.counts.login;
    let r = await pt('ed', ['chat', 'status']);    // 다른 프로필이 기억한 잘못된 주소 대신 app_meta를 다시 읽는다
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.session.user.id).toBe(U.ed.id);
    expect(r.out.data.endpoint.tls_mode).toBe('pinned');
    r = await pt('ed', ['chat', 'channel', 'list']);
    expect(r.code).toBe(0);
    expect(mock.state.counts.login).toBe(before + 1);  // 두 번째 명령은 세션을 다시 쓴다
    expect(r.out.data.find((c: any) => c.is_default).name).toBe('일반');
    expect(r.out.untrusted_content).toBe(true);
  }, 60_000);

  it('채널 만들기는 editor 이상(viewer는 FORBIDDEN), 보내기·읽기·스레드', async () => {
    let r = await pt('vw', ['chat', 'channel', 'create', '뷰어채널']);
    expect(r.code, r.stdout).toBe(4);
    expect(r.out.error.reason).toBe('role_required');
    expect(r.out.error.details.role).toBe('editor');          // 객체 details를 그대로 읽는다
    r = await pt('ed', ['chat', 'channel', 'create', '전투-기획', '--topic', '전투']);
    expect(r.code, r.stdout).toBe(0);
    plan = r.out.data.channel.id;
    r = await pt('vw', ['chat', 'channel', 'join', '#전투-기획']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ed', ['chat', 'send', '전투-기획', '--body', 'DOC-12@v3 확인 부탁', '--mention', 'c_vw']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.untrusted_content).toBe(true);
    msgId = r.out.data.message.id;
    expect(r.out.data.message.body).toBe(`@[c_vw](${U.vw.id}) DOC-12@v3 확인 부탁`);
    expect(r.out.data.message.mentions).toEqual([{ kind: 'user', target: U.vw.id }]);
    expect(r.out.data.message.via).toEqual({ route: 'cli', agent: 'e2e-chat' });
    r = await pt('vw', ['chat', 'reply', `MSG-${msgId}`, '--body', '확인했습니다']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.message.thread_root_id).toBe(msgId);
    r = await pt('ed', ['chat', 'get', `MSG-${msgId}`]);
    expect(r.out.data.message, r.stdout).toMatchObject({ id: msgId, ref: `MSG-${msgId}` });
    r = await pt('ed', ['chat', 'thread', 'get', String(msgId)]);
    expect(r.out.data.replies.map((m: any) => m.body)).toEqual(['확인했습니다']);
    r = await pt('vw', ['chat', 'thread', 'subscribe', `MSG-${r.out.data.replies[0].id}`]);   // 답글을 가리켜도 뿌리를 구독한다
    expect(r.out.data, r.stdout).toMatchObject({ root_id: msgId, subscribed: true });
    r = await pt('vw', ['chat', 'thread', 'unsubscribe', `MSG-${msgId}`]);
    expect(r.out.data, r.stdout).toMatchObject({ root_id: msgId, subscribed: false });
    r = await pt('ed', ['chat', 'read', String(plan)]);
    expect(r.out.data.messages.map((m: any) => m.id)).toEqual([msgId]);   // 답글은 채널 목록에 없다
    expect(r.out.data.messages[0].reply_count).toBe(1);
    r = await pt('vw', ['chat', 'inbox']);
    expect(r.out.data.map((i: any) => i.message_id)).toContain(msgId);
    r = await pt('vw', ['chat', 'unread']);
    expect(r.out.data.channels.find((c: any) => c.channel_id === plan).mention_count).toBe(1);
    r = await pt('vw', ['chat', 'mark-read', '전투-기획']);
    expect(r.out.data).toMatchObject({ channel_id: plan, unread_count: 0 });
  }, 90_000);

  it('상태: 바꾸고(주지 않은 값은 그대로), 남이 보고, 지운다', async () => {
    let r = await pt('ed', ['chat', 'presence', 'set', '--mode', 'dnd', '--text', '집중 작업 중', '--for', '2h']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data).toMatchObject({ mode: 'dnd', text: '집중 작업 중' });
    const until = r.out.data.expires_at as string;
    expect(Math.abs(Date.parse(until) - Date.now() - 7_200_000)).toBeLessThan(60_000);
    r = await pt('ed', ['chat', 'presence', 'set', '--text', '회의 중']);
    expect(r.out.data).toMatchObject({ mode: 'dnd', text: '회의 중', expires_at: until });
    r = await pt('vw', ['chat', 'presence', 'list', '@c_ed']);
    expect(r.out.data).toEqual([expect.objectContaining({ display_name: 'c_ed', presence: 'dnd', text: '회의 중', expires_at: until })]);
    expect(r.out.untrusted_content).toBe(true);
    expect((await pt('ed', ['chat', 'presence', 'set'])).code).toBe(2);
    r = await pt('ed', ['chat', 'presence', 'clear']);
    expect(r.out.data).toMatchObject({ mode: 'auto', text: '', expires_at: null });
    r = await pt('vw', ['chat', 'presence', 'list']);
    expect(r.out.data.find((u: any) => u.display_name === 'c_ed')).toMatchObject({ presence: 'online', mode: 'auto', text: '' });
  }, 90_000);

  it('같은 요청 ID는 한 번만 실행(duplicate), 다른 내용이면 REQUEST_ID_REUSED', async () => {
    const rid = '3f0e7c3e-5a3b-4f1e-9b8e-1c2d3e4f5a6b';
    const before = mock.state.counts.send;
    let r = await pt('ed', ['chat', 'send', 'c:' + plan, '--body', '한 번만', '--request-id', rid]);
    expect(r.code, r.stdout).toBe(0);
    const id = r.out.data.message.id;
    expect(r.out.meta.request_id).toBe(rid);
    expect(r.out.data.message.client_msg_id).toBe(rid);
    r = await pt('ed', ['chat', 'send', 'c:' + plan, '--body', '한 번만', '--request-id', rid]);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data).toMatchObject({ duplicate: true, message: { id } });
    expect(r.out.warnings.join()).toMatch(/이미 처리된/);
    expect(mock.state.counts.send).toBe(before + 1);
    r = await pt('ed', ['chat', 'send', 'c:' + plan, '--body', '다른 내용', '--request-id', rid]);
    expect(r.code).toBe(6);
    expect(r.out.error.code).toBe('REQUEST_ID_REUSED');
    expect(mock.state.hashMismatch).toBe(0);     // pt의 입력 해시가 서버 계산과 같다
  }, 60_000);

  it('고정과 개인 저장함, 옛 서버 안내', async () => {
    let r = await pt('vw', ['chat', 'pin', 'add', String(msgId)]);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data).toMatchObject({ message_id: msgId, pinned: true, pin_count: 1 });
    r = await pt('ed', ['chat', 'pin', 'list', '전투-기획']);
    expect(r.out.data.pins.map((p: any) => [p.id, p.pinned_by])).toEqual([[msgId, U.vw.id]]);
    expect(r.out.untrusted_content).toBe(true);
    r = await pt('vw', ['chat', 'pin', 'rm', `MSG-${msgId}`]);
    expect(r.out.data.pinned).toBe(false);
    r = await pt('vw', ['chat', 'saved', 'add', String(msgId)]);
    expect(r.code, r.stdout).toBe(0);
    expect((await pt('vw', ['chat', 'saved', 'list'])).out.data.map((x: any) => [x.id, x.channel_name])).toEqual([[msgId, '전투-기획']]);
    expect((await pt('ed', ['chat', 'saved', 'list'])).out.data).toEqual([]);
    r = await pt('vw', ['chat', 'saved', 'rm', String(msgId)]);
    expect(r.out.data.saved).toBe(false);
    const all = mock.state.features;
    mock.state.features = [];
    r = await pt('vw', ['chat', 'pin', 'list', '전투-기획']);
    mock.state.features = all;
    expect(r.code).toBe(11);
    expect(r.out.error.reason).toBe('server_outdated');
    expect(mock.state.hashMismatch).toBe(0);
  }, 90_000);

  it('수정·삭제는 본인만, 반응, 검색', async () => {
    let r = await pt('vw', ['chat', 'edit', String(msgId), '--body', '남의 글']);
    expect(r.code).toBe(4);
    expect(r.out.error.reason).toBe('not_author');
    r = await pt('ed', ['chat', 'edit', String(msgId), '--body', 'DOC-12@v3 다시 확인 부탁']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.message.edited_at).not.toBeNull();
    r = await pt('vw', ['chat', 'react', 'add', String(msgId), '👍']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ed', ['chat', 'read', '전투-기획']);
    expect(r.out.data.messages.find((m: any) => m.id === msgId).reactions).toEqual([{ emoji: '👍', count: 1 }]);
    r = await pt('vw', ['chat', 'react', 'rm', String(msgId), '👍']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('vw', ['chat', 'search', '다시 확인']);
    expect(r.out.data.map((h: any) => h.id)).toContain(msgId);
    expect(r.out.untrusted_content).toBe(true);
    // 언급된 대화: 코드를 인용한 메시지만, 버전으로 좁히기, 틀린 코드는 사용법 오류
    r = await pt('vw', ['chat', 'refs', 'DOC-12']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data).toMatchObject({ code: 'DOC-12' });
    expect(r.out.data.messages.find((x: any) => x.id === msgId)).toMatchObject({ channel_name: '전투-기획', versions: [3] });
    expect(r.out.untrusted_content).toBe(true);
    expect((await pt('vw', ['chat', 'refs', 'doc-12@v4'])).out.data).toMatchObject({ total: 0, messages: [] });
    expect((await pt('vw', ['chat', 'refs', '전투'])).code).toBe(2);
    const tmp = await pt('ed', ['chat', 'send', '전투-기획', '--body', '지울 글']);
    r = await pt('vw', ['chat', 'delete', String(tmp.out.data.message.id)]);
    expect(r.code).toBe(4);
    r = await pt('ed', ['chat', 'delete', `MSG-${tmp.out.data.message.id}`]);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.deleted_at).toBeTruthy();
  }, 90_000);

  it('PT422 validation의 객체 details(issues)를 INVALID(8)로 읽는다', async () => {
    const r = await pt('ed', ['chat', 'mark-read', '전투-기획', '--upto', '-1']);
    expect(r.code, r.stdout).toBe(8);
    expect(r.out.error).toMatchObject({ code: 'INVALID', server_code: 'PT422', reason: 'validation' });
    expect(r.out.error.details.issues[0].path).toBe('upto_seq');
  }, 60_000);

  it('사람의 DM: @사용자로 열고, read·search는 --include-dm일 때만', async () => {
    let r = await pt('ed', ['chat', 'send', '@c_vw', '--body', '비밀 이야기']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.dm_opened).toBe(true);
    r = await pt('ed', ['chat', 'send', '@c_vw', '--body', '두 번째']);
    expect(r.out.data.dm_opened).toBeUndefined();          // 있는 DM을 다시 쓴다
    r = await pt('vw', ['chat', 'read', '@c_ed']);
    expect(r.code).toBe(2);
    expect(r.out.error.reason).toBe('dm_excluded');
    r = await pt('vw', ['chat', 'read', '@c_ed', '--include-dm']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.messages.map((m: any) => m.body)).toEqual(['비밀 이야기', '두 번째']);
    r = await pt('vw', ['chat', 'search', '비밀']);
    expect(r.out.data).toEqual([]);
    r = await pt('vw', ['chat', 'search', '비밀', '--include-dm']);
    expect(r.out.data.length).toBe(1);
    r = await pt('vw', ['chat', 'inbox']);
    expect(r.out.data.some((i: any) => i.kind === 'dm')).toBe(false);
    r = await pt('vw', ['chat', 'inbox', '--include-dm']);
    expect(r.out.data.some((i: any) => i.kind === 'dm')).toBe(true);
  }, 90_000);

  it('AI: 새 DM을 열지 못하고, 사람이 연 DM에서만 답한다. @채널 거부, 비공개 채널은 초대받은 곳만', async () => {
    const opens = mock.state.counts.dmOpen;
    let r = await pt('ai', ['chat', 'send', '@c_vw', '--body', '먼저 말 걸기']);
    expect(r.code, r.stdout).toBe(4);
    expect(r.out.error.reason).toBe('ai_cannot_open_dm');
    expect(mock.state.counts.dmOpen).toBe(opens);        // 서버에 열기 요청도 보내지 않는다
    r = await pt('vw', ['chat', 'send', '@c_ai', '--body', `@[c_ai](${U.ai.id}) 회의록 정리 부탁`]);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['chat', 'inbox']);                // AI 세션은 사람이 연 DM을 기본으로 넣는다
    expect(r.code, r.stdout).toBe(0);
    const task = r.out.data.find((i: any) => i.kind === 'dm');
    expect(task.author_id).toBe(U.vw.id);
    r = await pt('ai', ['chat', 'reply', String(task.message_id), '--body', '정리했습니다']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.message.is_ai).toBe(true);
    r = await pt('ai', ['chat', 'send', '일반', '--body', '@[채널](channel) 공지']);
    expect(r.code).toBe(4);
    expect(r.out.error.reason).toBe('ai_broadcast_forbidden');
    // 비공개 채널: 초대 전에는 없는 것처럼(404), 초대 뒤에는 읽는다
    r = await pt('ed', ['chat', 'channel', 'create', '비밀-기획', '--private']);
    expect(r.code, r.stdout).toBe(0);
    const secret = r.out.data.channel.id;
    r = await pt('ai', ['chat', 'read', String(secret)]);
    expect(r.code).toBe(5);
    r = await pt('ed', ['chat', 'channel', 'invite', String(secret), '--users', 'c_ai']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['chat', 'read', String(secret)]);
    expect(r.code, r.stdout).toBe(0);
    // 공개 채널은 스스로 참여해서 읽는다
    r = await pt('ai', ['chat', 'channel', 'join', '전투-기획']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ai', ['chat', 'read', '전투-기획']);
    expect(r.out.data.messages.length).toBeGreaterThan(0);
    // AI는 chat.manage가 없으면 채널을 만들지 못한다(서버 판정)
    r = await pt('ai', ['chat', 'channel', 'create', 'AI채널']);
    expect(r.code).toBe(4);
    expect(r.out.error.details.capability).toBe('chat.manage');
  }, 120_000);

  it('AI 메시지 한도: 서버 PT429를 LIMIT(7)과 retry_at으로', async () => {
    mock.state.aiPerHour = 1;
    try {
      const r = await pt('ai', ['chat', 'send', '전투-기획', '--body', '한도 넘김']);
      expect(r.code, r.stdout).toBe(7);
      expect(r.out.error.reason).toBe('rate');
      expect(r.out.error.details.retry_at).toMatch(/^\d{4}-/);
    } finally { mock.state.aiPerHour = 60; }
  }, 60_000);

  it('능력 회수는 명부로 바로 반영되고, 모르는 능력은 거부', async () => {
    let r = await pt('adm', ['admin', 'ai-caps', 'set', 'c_ai', '--grant', 'chat.bogus', '--yes', '--reason', '모름']);
    expect(r.code).toBe(2);
    expect(r.out.error.details.capabilities).toContain('chat.admin');
    const rev = mock.state.counts.reverify;
    r = await pt('adm', ['admin', 'ai-caps', 'set', 'c_ai', '--revoke', 'chat.write', '--yes', '--reason', '쓰기 회수']);
    expect(r.code, r.stdout).toBe(0);
    expect(mock.state.counts.reverify).toBe(rev + 1);        // 관리 동작 뒤 명부 밀어 넣기(설계 5.4)
    r = await pt('ai', ['chat', 'send', '전투-기획', '--body', '회수 뒤']);
    expect(r.code).toBe(4);
    expect(r.out.error.reason).toBe('capability_missing');
    r = await pt('adm', ['admin', 'ai-caps', 'set', 'c_ai', '--grant', 'chat.write', '--yes', '--reason', '다시 부여']);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('adm', ['admin', 'ai-caps', 'set', 'c_ai', '--grant', 'chat.admin', '--yes', '--reason', 'editor 위임']);
    expect(r.code).toBe(8);                                   // 위임자가 admin이 아니면 chat.admin을 줄 수 없다
  }, 90_000);

  it('계정 비활성화는 명부 도착 즉시 세션을 끊는다', async () => {
    await pt('vw', ['chat', 'status']);
    expect(mock.sessionsOf(U.vw.id).length).toBeGreaterThan(0);
    let r = await pt('adm', ['admin', 'user', 'status', 'c_vw', 'disabled', '--yes', '--reason', '퇴사 시험']);
    expect(r.code, r.stdout).toBe(0);
    expect(mock.sessionsOf(U.vw.id).length).toBe(0);
    r = await pt('adm', ['admin', 'user', 'status', 'c_vw', 'active', '--yes', '--reason', '복귀']);
    expect(r.code, r.stdout).toBe(0);
    await login('vw', 'vw');
    r = await pt('vw', ['chat', 'status']);
    expect(r.code, r.stdout).toBe(0);
  }, 90_000);

  it('서버에서 세션이 끝나면 한 번 다시 로그인한다', async () => {
    mock.dropSessions(U.ed.id);
    const before = mock.state.counts.login;
    const r = await pt('ed', ['chat', 'channel', 'list']);
    expect(r.code, r.stdout).toBe(0);
    expect(mock.state.counts.login).toBe(before + 1);
  }, 60_000);

  it('파일: 올려서 붙이고 내려받는다, 실행 파일은 올리기 전에 거부', async () => {
    const src = file('보고서.txt', '전투 밸런스 메모\n');
    let r = await pt('ed', ['chat', 'send', '전투-기획', '--body', '첨부', '--attach', src]);
    expect(r.code, r.stdout).toBe(0);
    const f = r.out.data.message.files[0];
    expect(f).toMatchObject({ name: '보고서.txt', content_type: 'text/plain', size: Buffer.byteLength('전투 밸런스 메모\n') });
    const out = join(home.dir, 'down.txt');
    r = await pt('vw', ['chat', 'file', 'get', f.id, '--out', out]);
    expect(r.code, r.stdout).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe('전투 밸런스 메모\n');
    r = await pt('vw', ['chat', 'file', 'get', f.id, '--out', out]);
    expect(r.code).toBe(6);                                    // 덮어쓰기는 --force
    r = await pt('ed', ['chat', 'file', 'upload', file('setup.exe', 'MZ')]);
    expect(r.code).toBe(8);
    expect(r.out.error.reason).toBe('file_type_blocked');
    r = await pt('ed', ['chat', 'file', 'upload', file('note.md', '# 메모')]);
    expect(r.code, r.stdout).toBe(0);
    r = await pt('ed', ['chat', 'send', '전투-기획', '--file-id', r.out.data.file.id]);
    expect(r.code, r.stdout).toBe(0);
  }, 90_000);

  it('dry-run과 read-only는 서버에 쓰지 않는다', async () => {
    const before = mock.state.counts.send;
    let r = await pt('ed', ['--dry-run', 'chat', 'send', '전투-기획', '--body', '계획만']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.plan[0]).toMatchObject({ messenger: 'messages.send', method: 'POST' });
    r = await pt('ed', ['--read-only', 'chat', 'send', '전투-기획', '--body', '읽기 전용']);
    expect(r.code).toBe(4);
    expect(mock.state.counts.send).toBe(before);
    r = await pt('ed', ['chat', 'channel', 'archive', '전투-기획']);
    expect(r.code).toBe(9);                                    // D 등급은 --yes
  }, 60_000);

  it('관리자 운영 상태는 사람 admin만', async () => {
    let r = await pt('adm', ['chat', 'admin', 'stats']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.files_usage_level).toBe('ok');
    r = await pt('ed', ['chat', 'admin', 'stats']);
    expect(r.code).toBe(4);
  }, 60_000);

  it('Origin 헤더를 보내지 않는다, 출력에 세션 토큰이 없다, 로그아웃은 메신저 세션도 끝낸다', async () => {
    expect(mock.state.counts.originRejected).toBe(0);
    expect(outputs.join('\n')).not.toMatch(/fm_sess_/);
    expect(mock.sessionsOf(U.ed.id).length).toBeGreaterThan(0);
    const r = await pt('ed', ['auth', 'logout']);
    expect(r.code, r.stdout).toBe(0);
    expect(r.out.data.messenger_logged_out).toBe(true);
    expect(mock.sessionsOf(U.ed.id).length).toBe(0);
  }, 60_000);
});
