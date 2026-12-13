// 음성 채널 채팅과 옛 앱 (selfhost-voice-design 5.4).
// 0.8.0까지의 앱은 음성 채널의 글을 열 화면이 없다. 글 이벤트와 안 읽은 수를 그대로 보내면 지울 수 없는 배지가 남으므로,
// 'voice_chat'을 안다고 알리지 않은 앱에는 음성 채널의 글 이벤트를 보내지 않고 안 읽은 수를 0으로 준다.
// 나를 부른 알림(notification)은 그대로 보낸다. 내용을 알림 창에서 읽을 수 있다. CLI·MCP는 늘 모두 받는다.
import { CLIENT_FEATURES, type ChannelView } from '@folio/messenger-protocol';
import type { Actor } from '../context';
import type { Db } from '../db/db';
import type { EventRow } from './events';

export interface ClientCaps {
  kind: 'app' | 'cli' | 'mcp' | null;
  features: ReadonlySet<string>;
}

/** x-folio-client-features 헤더("a,b")나 hello.client.features를 읽는다 */
export function parseFeatures(v: unknown): Set<string> {
  const list = typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v : [];
  return new Set(list.slice(0, 32).map((s) => String(s).trim()).filter(Boolean));
}

export const seesVoiceChat = (c: ClientCaps): boolean => c.kind !== 'app' || c.features.has(CLIENT_FEATURES.voiceChat);
export const actorSeesVoiceChat = (a: Actor): boolean => seesVoiceChat({ kind: a.session.kind, features: a.clientFeatures });

const CHAT_EVENTS = new Set(['message.created', 'message.updated', 'message.deleted', 'reaction.added', 'reaction.removed', 'thread.updated', 'read.updated']);

/** 음성 채널의 글 이벤트인가(옛 앱에 보내지 않을 것) */
export function isVoiceChatEvent(db: Db, e: EventRow): boolean {
  if (e.channel_id == null || !CHAT_EVENTS.has(e.type)) return false;
  return db.get<{ mode: string }>('select mode from channels where id = ?', e.channel_id)?.mode === 'voice';
}

/** 옛 앱에 주는 채널: 음성 채널의 안 읽은 수를 0으로 */
export function channelForClient(actor: Actor, c: ChannelView): ChannelView {
  if (c.mode !== 'voice' || !c.me || actorSeesVoiceChat(actor)) return c;
  return { ...c, me: { ...c.me, unread_count: 0, mention_count: 0 } };
}
