// e2e: 채널 종류(chat·forum·voice)와 포스트형 글 제목 (selfhost-voice-design 5장)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U } from './helpers';

let s: TestServer;
const tok: Record<string, string> = {};

beforeAll(async () => {
  s = await TestServer.start();
  for (const k of ['admin', 'editor', 'viewer'] as const) tok[k] = (await s.login(U[k])).token;
});
afterAll(async () => {
  await s.stop();
});

async function create(name: string, mode?: 'chat' | 'forum' | 'voice') {
  const r = await s.call('channelCreate', { token: tok.editor, body: { kind: 'public', name, ...(mode ? { mode } : {}) } });
  expect(r.status).toBe(200);
  return P.ChannelResponse.parse(r.body).channel;
}

describe('channel modes', () => {
  it('defaults to chat and keeps the chosen mode', async () => {
    expect((await create('모드-기본')).mode).toBe('chat');
    const f = await create('모드-포스트', 'forum');
    expect(f.mode).toBe('forum');
    const got = await s.call('channelGet', { token: tok.viewer, params: { channel_id: f.id } });
    expect(got.body.channel.mode).toBe('forum');
    expect(got.body.channel.voice_user_ids).toEqual([]);
  });

  it('forum posts need a title; comments take none', async () => {
    const f = await create('포스트-규칙', 'forum');
    const noTitle = await s.call('messageSend', { token: tok.editor, params: { channel_id: f.id }, body: { body: '제목 없음' } });
    expect(noTitle.status).toBe(422);
    expect(noTitle.body.details.reason).toBe('post_title_required');
    const post = await s.call('messageSend', { token: tok.editor, params: { channel_id: f.id }, body: { body: '본문', title: '  첫 글  ' } });
    expect(post.status).toBe(200);
    const m = P.MessageResponse.parse(post.body).message;
    expect(m.title).toBe('첫 글');
    expect((await s.call('channelJoin', { token: tok.viewer, params: { channel_id: f.id } })).status).toBe(200);
    expect(m.seq).toBeGreaterThan(0);
    const bad = await s.call('messageSend', { token: tok.viewer, params: { channel_id: f.id }, body: { body: '댓글', title: '댓글 제목', thread_root_id: m.id } });
    expect(bad.status).toBe(422);
    expect(bad.body.details.reason).toBe('title_not_allowed');
    const c = await s.call('messageSend', { token: tok.viewer, params: { channel_id: f.id }, body: { body: '댓글', thread_root_id: m.id } });
    expect(c.status).toBe(200);
    expect(c.body.message.title).toBeNull();
    const edited = await s.call('messageEdit', { token: tok.editor, params: { message_id: m.id }, body: { body: '본문', title: '고친 제목' } });
    expect(edited.status).toBe(200);
    expect(edited.body.message.title).toBe('고친 제목');
    const found = await s.call('search', { token: tok.viewer, query: { q: '고친 제목' } });
    expect(found.status).toBe(200);
    expect(found.body.hits.some((h: { message: { id: number } }) => h.message.id === m.id)).toBe(true);
  });

  it('chat channels refuse titles', async () => {
    const c = await create('채팅-제목', 'chat');
    const r = await s.call('messageSend', { token: tok.editor, params: { channel_id: c.id }, body: { body: 'x', title: '제목' } });
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('title_not_allowed');
  });

  it('voice channels take no messages', async () => {
    const v = await create('음성-방', 'voice');
    const r = await s.call('messageSend', { token: tok.editor, params: { channel_id: v.id }, body: { body: '안녕' } });
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('channel_is_voice');
  });
});
