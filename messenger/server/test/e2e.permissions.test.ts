// 권한 기대표 (설계 11.2-6): 역할(admin·editor·viewer·AI·능력 없는 AI) × 관계(구성원·비구성원·작성자) × 동작.
// 표는 손으로 적었다. 서버 코드에서 만들지 않는다. 실제 서버에 전부 던져 상태 코드와 reason을 맞춘다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RouteName } from '@folio/messenger-protocol';
import { TestServer, U, defaultMembers, member } from './helpers';

const AI2 = 'c0000000-0000-4000-8000-0000000000a2';
let s: TestServer;
const T: Record<string, string> = {};
const ids: Record<string, number | string> = {};

type Who = 'admin' | 'editor' | 'viewer' | 'editor2' | 'ai' | 'ai2';
interface Row {
  who: Who;
  name: RouteName;
  params?: Record<string, string | number | (() => string | number)>;
  body?: unknown | (() => unknown);
  query?: Record<string, string>;
  status: number;
  reason?: string;
  note: string;
}

beforeAll(async () => {
  s = await TestServer.start({
    members: [
      ...defaultMembers(),
      member(AI2, { display_name: '능력없는AI', role: 'ai_drafter', is_ai: true, delegate_id: U.editor, effective_role: 'editor', chat_caps: [] }),
    ],
  });
  for (const k of ['admin', 'editor', 'viewer', 'editor2'] as const) T[k] = (await s.login(U[k])).token;
  T.ai = (await s.login(U.ai, { kind: 'cli', version: '0.6.0', agent: 'claude-code' })).token;
  T.ai2 = (await s.login(AI2, { kind: 'mcp', version: '0.6.0', agent: 'x' })).token;
  const mk = async (who: string, body: unknown) => (await s.call('channelCreate', { token: T[who], body })).body.channel.id as number;
  ids.pub = await mk('editor', { kind: 'public', name: '공개', member_ids: [U.viewer, U.ai, AI2] });
  ids.priv = await mk('editor', { kind: 'private', name: '비공개', member_ids: [U.viewer] });
  ids.privArchive = await mk('editor', { kind: 'private', name: '보관용' });
  ids.pubOut = await mk('editor2', { kind: 'public', name: '남의공개' });
  ids.dmEV = (await s.call('dmOpen', { token: T.editor, body: { user_ids: [U.viewer] } })).body.channel.id;
  ids.dmEAi = (await s.call('dmOpen', { token: T.editor, body: { user_ids: [U.ai] } })).body.channel.id;
  const send = async (who: string, ch: number, body: unknown) => (await s.call('messageSend', { token: T[who], params: { channel_id: ch }, body })).body.message.id as number;
  ids.mPub = await send('editor', ids.pub as number, { body: '공개 글' });
  ids.mPriv = await send('editor', ids.priv as number, { body: '비공개 글' });
  ids.mPubOut = await send('editor2', ids.pubOut as number, { body: '남의 공개 글' });
  ids.reply = await send('viewer', ids.pub as number, { body: '답글', thread_root_id: ids.mPub });
  ids.mDel = await send('editor', ids.pub as number, { body: '지울 뿌리' });
  await s.call('messageDelete', { token: T.editor, params: { message_id: ids.mDel } });
  const up = await s.upload(T.viewer, Buffer.from('hello'), 'a.txt', 'text/plain');
  ids.fileViewer = up.body.file.id;
  const up2 = await s.upload(T.editor, Buffer.from('secret'), 'b.txt', 'text/plain');
  ids.fileEditor = up2.body.file.id;
  await s.call('messageSend', { token: T.editor, params: { channel_id: ids.priv }, body: { body: '첨부', file_ids: [ids.fileEditor] } });
});
afterAll(async () => {
  await s.stop();
});

const ch = (k: string) => () => ids[k] as number;
const mid = (k: string) => () => ids[k] as number;

// 상태가 바뀌는 줄은 뒤에 둔다. 표 순서대로 실행한다.
const TABLE: Row[] = [
  // ── 메시지 읽기 ──
  { who: 'editor', name: 'messageList', params: { channel_id: ch('pub') }, status: 200, note: '구성원은 공개 채널을 읽는다' },
  { who: 'viewer', name: 'messageList', params: { channel_id: ch('pub') }, status: 200, note: '열람자도 구성원이면 읽는다' },
  { who: 'ai', name: 'messageList', params: { channel_id: ch('pub') }, status: 200, note: 'AI 구성원은 읽기 능력이 필요 없다' },
  { who: 'admin', name: 'messageList', params: { channel_id: ch('pub') }, status: 403, reason: 'not_member', note: '공개 채널 비구성원은 403' },
  { who: 'admin', name: 'messageList', params: { channel_id: ch('priv') }, status: 404, reason: 'not_found', note: '관리자도 비공개 채널 본문을 못 본다(존재를 숨김)' },
  { who: 'ai', name: 'messageList', params: { channel_id: ch('priv') }, status: 404, reason: 'not_found', note: '초대받지 않은 AI는 비공개 채널을 못 본다' },
  { who: 'admin', name: 'messageList', params: { channel_id: ch('dmEV') }, status: 404, reason: 'not_found', note: '관리자는 남의 DM을 못 본다' },
  { who: 'viewer', name: 'messageList', params: { channel_id: ch('dmEV') }, status: 200, note: 'DM 구성원' },
  { who: 'admin', name: 'messageGet', params: { message_id: mid('mPriv') }, status: 404, reason: 'not_found', note: '메시지 ID로도 비공개 본문에 닿지 않는다' },
  { who: 'editor2', name: 'replies', params: { message_id: mid('mPub') }, status: 404, reason: 'not_found', note: '비구성원은 스레드를 못 읽는다' },
  { who: 'admin', name: 'channelGet', params: { channel_id: ch('pub') }, status: 200, note: '공개 채널 머리 정보는 누구나' },
  { who: 'editor2', name: 'channelGet', params: { channel_id: ch('priv') }, status: 404, reason: 'not_found', note: '비공개 채널의 존재를 숨긴다' },
  { who: 'editor2', name: 'channelMembers', params: { channel_id: ch('pub') }, status: 200, note: '공개 채널 구성원 목록' },
  { who: 'editor2', name: 'channelMembers', params: { channel_id: ch('priv') }, status: 404, reason: 'not_found', note: '비공개 채널 구성원 목록 숨김' },
  { who: 'admin', name: 'fileMeta', params: { file_id: () => ids.fileEditor as string }, status: 404, reason: 'not_found', note: '비공개 채널 첨부는 비구성원이 못 받는다' },
  { who: 'viewer', name: 'fileMeta', params: { file_id: () => ids.fileEditor as string }, status: 200, note: '첨부가 붙은 채널 구성원' },
  { who: 'editor', name: 'fileMeta', params: { file_id: () => ids.fileViewer as string }, status: 404, reason: 'not_found', note: '붙기 전 파일은 올린 사람만' },

  // ── 메시지 쓰기 ──
  { who: 'viewer', name: 'messageSend', params: { channel_id: ch('pub') }, body: { body: '열람자 글' }, status: 200, note: '열람자도 쓴다(O-8)' },
  { who: 'ai', name: 'messageSend', params: { channel_id: ch('pub') }, body: { body: 'AI 글' }, status: 200, note: 'chat.write AI' },
  { who: 'ai2', name: 'messageSend', params: { channel_id: ch('pub') }, body: { body: '능력 없음' }, status: 403, reason: 'capability_missing', note: '능력 없는 AI는 못 쓴다' },
  { who: 'admin', name: 'messageSend', params: { channel_id: ch('pub') }, body: { body: '비구성원' }, status: 403, reason: 'not_member', note: '조건 1: 비구성원' },
  { who: 'admin', name: 'messageSend', params: { channel_id: ch('priv') }, body: { body: '비구성원' }, status: 404, reason: 'not_found', note: '조건 1: 비공개 비구성원은 404' },
  { who: 'editor', name: 'messageSend', params: { channel_id: ch('pub') }, body: () => ({ body: '다른 채널 뿌리', thread_root_id: ids.mPriv }), status: 422, reason: 'thread_root_invalid', note: '조건 2: 다른 채널의 스레드' },
  { who: 'editor', name: 'messageSend', params: { channel_id: ch('pub') }, body: () => ({ body: '답글의 답글', thread_root_id: ids.reply }), status: 422, reason: 'thread_root_invalid', note: '조건 2: 답글의 답글' },
  { who: 'editor', name: 'messageSend', params: { channel_id: ch('pub') }, body: () => ({ body: '지운 뿌리', thread_root_id: ids.mDel }), status: 422, reason: 'thread_root_invalid', note: '조건 2: 삭제된 뿌리' },
  { who: 'editor', name: 'messageSend', params: { channel_id: ch('pub') }, body: () => ({ body: '남의 파일', file_ids: [ids.fileViewer] }), status: 422, reason: 'file_not_attachable', note: '조건 3: 남의 파일' },
  { who: 'viewer', name: 'messageSend', params: { channel_id: ch('pub') }, body: () => ({ body: '이미 붙은 파일', file_ids: [ids.fileEditor] }), status: 422, reason: 'file_not_attachable', note: '조건 3: 이미 붙은 파일(다른 채널에서 끌어오기)' },
  { who: 'ai', name: 'messageSend', params: { channel_id: ch('pub') }, body: { body: '@[채널](channel) 공지' }, status: 403, reason: 'ai_broadcast_forbidden', note: '조건 5: AI의 @채널' },
  { who: 'ai', name: 'messageSend', params: { channel_id: ch('pub') }, body: { body: '@[여기](here) 공지' }, status: 403, reason: 'ai_broadcast_forbidden', note: '조건 5: AI의 @여기' },
  { who: 'editor', name: 'messageSend', params: { channel_id: ch('pub') }, body: { body: '@[채널](channel) 공지' }, status: 200, note: '사람은 @채널을 쓴다' },
  { who: 'viewer', name: 'messageEdit', params: { message_id: mid('mPub') }, body: { body: '남의 글 고치기' }, status: 403, reason: 'not_author', note: '작성자만 고친다' },
  { who: 'ai', name: 'messageDelete', params: { message_id: mid('mPub') }, status: 403, reason: 'not_author', note: 'AI도 남의 글은 못 지운다' },
  { who: 'admin', name: 'messageDelete', params: { message_id: mid('mPriv') }, status: 404, reason: 'not_found', note: '관리자도 비공개 글을 지우지 못한다(1단계)' },
  { who: 'editor', name: 'messageEdit', params: { message_id: mid('mPub') }, body: { body: '내 글 고침' }, status: 200, note: '작성자' },
  { who: 'viewer', name: 'reactionAdd', params: { message_id: mid('mPub') }, body: { emoji: '👍' }, status: 200, note: '구성원 반응' },
  { who: 'editor2', name: 'reactionAdd', params: { message_id: mid('mPub') }, body: { emoji: '👍' }, status: 404, reason: 'not_found', note: '비구성원 반응' },
  { who: 'ai2', name: 'reactionAdd', params: { message_id: mid('mPub') }, body: { emoji: '👍' }, status: 403, reason: 'capability_missing', note: '능력 없는 AI 반응' },

  // ── 채널 ──
  { who: 'viewer', name: 'channelCreate', body: { kind: 'public', name: '열람자채널' }, status: 403, reason: 'role_required', note: '열람자는 채널을 못 만든다(O-8)' },
  { who: 'ai', name: 'channelCreate', body: { kind: 'public', name: 'AI채널' }, status: 403, reason: 'capability_missing', note: 'AI는 chat.manage가 필요(1단계 미부여)' },
  { who: 'editor', name: 'channelCreate', body: { kind: 'public', name: '공개' }, status: 409, reason: 'name_taken', note: '이름 충돌' },
  { who: 'editor2', name: 'channelCreate', body: { kind: 'public', name: '비공개' }, status: 409, reason: 'name_taken', note: '비공개 채널 이름과 충돌(의도된 예외)' },
  { who: 'admin', name: 'channelCreate', body: { kind: 'private', name: '관리자채널' }, status: 200, note: '관리자는 만든다' },
  { who: 'editor', name: 'channelUpdate', params: { channel_id: ch('pub') }, body: { topic: '주제' }, status: 200, note: '소유자는 고친다' },
  { who: 'viewer', name: 'channelUpdate', params: { channel_id: ch('pub') }, body: { topic: '주제' }, status: 403, reason: 'forbidden', note: '일반 구성원은 못 고친다' },
  { who: 'admin', name: 'channelUpdate', params: { channel_id: ch('pub') }, body: { topic: '관리자 주제' }, status: 200, note: '관리자는 본문 없이 고친다' },
  { who: 'admin', name: 'channelUpdate', params: { channel_id: ch('dmEV') }, body: { topic: 'x' }, status: 404, reason: 'not_found', note: '관리자도 남의 DM은 못 본다' },
  { who: 'editor', name: 'channelUpdate', params: { channel_id: ch('dmEV') }, body: { topic: 'x' }, status: 403, reason: 'forbidden', note: 'DM은 이름·주제가 없다' },
  { who: 'admin', name: 'channelInvite', params: { channel_id: ch('priv') }, body: { user_ids: [U.admin] }, status: 404, reason: 'not_found', note: '관리자가 스스로 비공개 채널에 들어가지 못한다' },
  { who: 'viewer', name: 'channelInvite', params: { channel_id: ch('priv') }, body: { user_ids: [U.editor2] }, status: 200, note: '비공개 채널은 구성원 누구나 초대' },
  { who: 'ai', name: 'channelInvite', params: { channel_id: ch('pub') }, body: { user_ids: [U.editor2] }, status: 403, reason: 'capability_missing', note: 'AI 초대는 chat.manage' },
  { who: 'admin', name: 'channelJoin', params: { channel_id: ch('priv') }, status: 404, reason: 'not_found', note: '비공개 채널은 스스로 못 들어간다' },
  { who: 'ai', name: 'channelJoin', params: { channel_id: ch('pubOut') }, status: 200, note: 'AI는 공개 채널에 참여한다(chat.write)' },
  { who: 'ai2', name: 'channelJoin', params: { channel_id: ch('pubOut') }, status: 403, reason: 'capability_missing', note: '능력 없는 AI는 참여 못 함' },
  { who: 'viewer', name: 'channelKick', params: { channel_id: ch('priv'), user_id: U.editor2 }, status: 403, reason: 'forbidden', note: '구성원은 못 내보낸다' },
  { who: 'editor', name: 'channelKick', params: { channel_id: ch('priv'), user_id: U.editor2 }, status: 200, note: '소유자는 내보낸다' },
  { who: 'admin', name: 'channelArchive', params: { channel_id: ch('privArchive') }, status: 200, note: '관리자는 비공개 채널도 본문 없이 보관' },
  { who: 'editor', name: 'messageSend', params: { channel_id: ch('privArchive') }, body: { body: '보관 뒤' }, status: 422, reason: 'channel_archived', note: '보관된 채널에는 못 쓴다' },

  // ── DM ──
  { who: 'ai', name: 'dmOpen', body: { user_ids: [U.viewer] }, status: 403, reason: 'ai_cannot_open_dm', note: 'AI는 새 DM을 못 연다' },
  { who: 'ai', name: 'dmOpen', body: { user_ids: [U.editor] }, status: 200, note: '사람이 먼저 연 DM은 쓴다' },
  { who: 'ai', name: 'messageSend', params: { channel_id: ch('dmEAi') }, body: { body: '네' }, status: 200, note: '기존 DM에서 답한다' },
  { who: 'editor', name: 'dmOpen', body: { user_ids: [U.disabled] }, status: 422, reason: 'dm_target_invalid', note: '비활성 사용자와는 DM을 못 연다' },

  // ── 운영 ──
  { who: 'admin', name: 'adminStats', status: 200, note: '사람 관리자(재확인 30분 안)' },
  { who: 'editor', name: 'adminStats', status: 403, reason: 'role_required', note: '편집자는 운영 상태를 못 본다' },
  { who: 'ai', name: 'adminStats', status: 403, reason: 'capability_missing', note: 'AI는 chat.admin이 없다' },
];

describe('permission expectation table', () => {
  it.each(TABLE.map((r, i) => [i, r] as const))('#%i', async (_i, r) => {
    const resolve = <V>(v: V | (() => V)): V => (typeof v === 'function' ? (v as () => V)() : v);
    const params = r.params ? Object.fromEntries(Object.entries(r.params).map(([k, v]) => [k, resolve(v)])) : undefined;
    const res = await s.call(r.name, { token: T[r.who], params, body: r.body === undefined ? undefined : resolve(r.body), query: r.query });
    const got = `${res.status} ${res.body?.details?.reason ?? ''}`.trim();
    const want = `${r.status} ${r.reason ?? ''}`.trim();
    expect(got, `${r.who} ${r.name}: ${r.note}`).toBe(want);
  });
});

describe('non-member mentions', () => {
  it('a mention of a non-member creates no mention row and no inbox item', async () => {
    const r = await s.call('messageSend', { token: T.editor, params: { channel_id: ids.priv }, body: { body: `@[관리자](${U.admin}) 보세요` } });
    expect(r.body.message.mentions).toEqual([]);
    const inbox = await s.call('inbox', { token: T.admin, query: { include_dm: 'true' } });
    expect(inbox.body.items.find((i: { message_id: number }) => i.message_id === r.body.message.id)).toBeUndefined();
  });
});
