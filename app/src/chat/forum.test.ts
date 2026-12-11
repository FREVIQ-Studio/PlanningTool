import { describe, expect, it } from 'vitest';
import type { Message } from './protocol';
import { excerpt, sortPosts } from './ForumView';

const TS = '2026-12-11T05:00:00.000Z';
const msg = (id: number, o: Partial<Message> = {}): Message => ({
  id, channel_id: 1, seq: id, thread_root_id: null, user_id: null, kind: 'user', body: `m${id}`, client_msg_id: null, via: null, is_ai: false,
  created_at: TS, edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null, mentions: [], files: [], reactions: [], title: `t${id}`, ...o,
});

describe('forum helpers', () => {
  it('sorts posts by latest activity and drops replies, deleted and system rows', () => {
    const items = [
      msg(1, { last_reply_at: '2026-12-11T09:00:00.000Z' }),
      msg(2, { created_at: '2026-12-11T08:00:00.000Z' }),
      msg(3),
      msg(4, { thread_root_id: 1 }),
      msg(5, { deleted_at: TS }),
      msg(6, { kind: 'system' }),
    ];
    expect(sortPosts(items).map((m) => m.id)).toEqual([1, 2, 3]);
  });
  it('keeps same-time posts newest first', () => {
    expect(sortPosts([msg(1), msg(2)]).map((m) => m.id)).toEqual([2, 1]);
  });
  it('excerpts the first non-empty line and shows mentions as names', () => {
    expect(excerpt('\n\n@[민수](11111111-1111-4111-8111-111111111111) 확인 부탁\n둘째 줄')).toBe('@민수 확인 부탁');
    expect(excerpt('가'.repeat(130), 120)).toBe(`${'가'.repeat(120)}…`);
    expect(excerpt('')).toBe('');
  });
});
