// 검색·스레드·멘션함이 함께 쓰는 결과 한 줄과 채널 표시 이름
import type { ReactNode } from 'react';
import { NavLink } from 'react-router';
import { fmtDateTime } from '../lib/format';
import { ChatText } from './ChatText';
import { authorName } from './MessageRow';
import type { Message } from './protocol';
import { channelTitle, type ChatData } from './store';

/** 검색 결과·스레드 목록 한 줄. 누르면 그 메시지(답글이면 스레드)로 간다 */
export function HitRow({ m, data, channelName, extra }: { m: Message; data: ChatData; channelName: string; extra?: ReactNode }) {
  const to = m.thread_root_id ? `/chat/c/${m.channel_id}?m=${m.thread_root_id}&t=${m.thread_root_id}` : `/chat/c/${m.channel_id}?m=${m.id}`;
  return <NavLink to={to} className="chat-hit">
    <div className="chat-hit-head"><strong>{authorName(m, data.users)}</strong><span className="muted">{channelName}</span>
      <span className="muted small">{fmtDateTime(m.created_at)}</span>{extra}</div>
    <div className="chat-hit-body"><ChatText body={m.body} /></div>
  </NavLink>;
}

export function nameOf(data: ChatData, channelId: number, fallback: string | null): string {
  const c = data.channels[channelId];
  if (c) return c.kind === 'dm' || c.kind === 'group_dm' ? channelTitle(c, data.users, data.me?.id) : `#${channelTitle(c, data.users, data.me?.id)}`;
  return fallback ? `#${fallback}` : 'DM';
}
