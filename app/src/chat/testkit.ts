// 메신저 시험 공용: 가짜 전송을 낀 진짜 ChatController와 작은 자료
import { vi } from 'vitest';
import { ChatController } from './controller';
import type { Message } from './protocol';
import { applySync } from './store';

export const ME = '11111111-1111-4111-8111-111111111111';
export const BOB = '22222222-2222-4222-8222-222222222222';
export const KIM = '33333333-3333-4333-8333-333333333333';
export const TS = '2026-12-11T05:00:00.000Z';

export const message = (id: number, o: Partial<Message> = {}): Message => ({
  id, channel_id: 1, seq: id, thread_root_id: null, user_id: BOB, kind: 'user', body: `메시지 ${id}`, client_msg_id: null, via: null, is_ai: false,
  created_at: TS, edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null, mentions: [], files: [], reactions: [], title: null, ...o,
});
const user = (id: string, display_name: string) => ({ id, display_name, role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false });
const membership = (o: Record<string, unknown> = {}) => ({ role: 'member', joined_at: TS, last_read_seq: 1, notify_level: 'all', muted: false, starred: false, unread_count: 0, mention_count: 0, ...o });
export const channel = (id: number, o: Record<string, unknown> = {}) => ({
  id, kind: 'public', name: `채널${id}`, topic: '', created_by: ME, created_at: TS, archived_at: null, is_default: false, last_seq: 5, member_count: 2,
  dm_user_ids: [], mode: 'chat', voice_user_ids: [], invite: null, me: membership(), ...o,
});
/** 1 #일반(공개), 2 밥 DM, 3 전투-기획(비공개), 4 음성 */
export const CHANNELS = [
  channel(1, { name: '일반' }), channel(2, { kind: 'dm', name: null, dm_user_ids: [ME, BOB] }),
  channel(3, { name: '전투-기획', kind: 'private', me: membership({ unread_count: 2 }) }), channel(4, { name: '회의', mode: 'voice' }),
];

type Handler = (route: string, o: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: any; requestId?: string }) => unknown;
export function makeController(handler: Handler, channels: unknown[] = CHANNELS) {
  const request = vi.fn(async (route: string, o: any = {}) => handler(route, o));
  const ctl = new ChatController({ userId: ME, getTicket: async () => ({ ticket: {}, directory: {} }), transport: { request, focus: async () => {} } as never });
  ctl.store.update((d) => applySync(d, {
    epoch: 'ep1', sync_event_id: 1, me: user(ME, '나'), users: [user(ME, '나'), user(BOB, '밥'), user(KIM, '김철수')], channels,
    prefs: { enabled: true, dm: true, mention: true, thread_reply: true }, online_user_ids: [],
  } as never));
  return { ctl, request };
}
