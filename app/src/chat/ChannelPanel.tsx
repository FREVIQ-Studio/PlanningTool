// 왼쪽 채널 패널 (설계 9.1): 스레드·검색, 즐겨찾기, 채널, DM. 안 읽은 채널은 굵게, 멘션 수는 배지.
import { useState } from 'react';
import { NavLink } from 'react-router';
import { Hash, Lock, MessageSquareText, Plus, Search, Star } from 'lucide-react';
import type { ChannelView } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, type ChatData } from './store';
import { BrowseDialog, CreateChannelDialog, DmDialog } from './ChatDialogs';
import type { ConnStatus } from './transport';

const STATUS_TEXT: Record<string, string> = {
  idle: '연결 전', connecting: '연결 중…', syncing: '맞추는 중…', live: '연결됨', reconnecting: '다시 연결하는 중…',
  auth_required: '다시 로그인하는 중…', forbidden: '접근이 막혔습니다', too_old: '앱 업데이트가 필요합니다', stopped: '연결 안 됨',
};

export function statusText(s: ConnStatus): string {
  const base = STATUS_TEXT[s.state] ?? s.state;
  if (s.state === 'reconnecting' && s.retry_in_ms) return `${base} (${Math.ceil(s.retry_in_ms / 1000)}초 뒤)`;
  return base;
}

function sortChannels(list: ChannelView[], title: (c: ChannelView) => string): ChannelView[] {
  return list.slice().sort((a, b) => title(a).localeCompare(title(b), 'ko'));
}

function Item({ c, title, online }: { c: ChannelView; title: string; online?: boolean }) {
  const unread = (c.me?.unread_count ?? 0) > 0 && !c.me?.muted;
  const isDm = c.kind === 'dm' || c.kind === 'group_dm';
  const badge = isDm ? c.me?.unread_count ?? 0 : c.me?.mention_count ?? 0;
  return <NavLink to={`/chat/c/${c.id}`} className={`chat-ch${unread ? ' chat-ch-unread' : ''}${c.me?.muted ? ' chat-ch-muted' : ''}`}>
    <span className="chat-ch-icon" aria-hidden="true">
      {isDm ? <span className={`chat-presence${online ? ' on' : ''}`} /> : c.kind === 'private' ? <Lock size={14} /> : <Hash size={14} />}
    </span>
    <span className="chat-ch-name">{title}</span>
    {badge > 0 && <span className="chat-ch-badge" aria-label={`${isDm ? '안 읽은 메시지' : '멘션'} ${badge}개`}>{badge > 99 ? '99+' : badge}</span>}
  </NavLink>;
}

export function ChannelPanel({ ctl, data, canCreate }: { ctl: ChatController; data: ChatData; canCreate: boolean }) {
  const [dialog, setDialog] = useState<'browse' | 'create' | 'dm' | null>(null);
  const me = data.me?.id;
  const title = (c: ChannelView) => channelTitle(c, data.users, me);
  const all = Object.values(data.channels).filter((c) => !c.archived_at || c.me?.unread_count);
  const starred = sortChannels(all.filter((c) => c.me?.starred), title);
  const chans = sortChannels(all.filter((c) => !c.me?.starred && (c.kind === 'public' || c.kind === 'private')), title);
  const dms = all.filter((c) => !c.me?.starred && (c.kind === 'dm' || c.kind === 'group_dm')).sort((a, b) => b.last_seq - a.last_seq || a.id - b.id);
  const dmOnline = (c: ChannelView) => c.dm_user_ids.some((u) => u !== me && data.online[u]);

  return <nav className="chat-panel" aria-label="메신저 채널">
    <div className="chat-panel-top">
      <NavLink to="/chat/threads" className="chat-ch"><span className="chat-ch-icon"><MessageSquareText size={14} /></span><span className="chat-ch-name">스레드</span></NavLink>
      <NavLink to="/chat/search" className="chat-ch"><span className="chat-ch-icon"><Search size={14} /></span><span className="chat-ch-name">검색</span></NavLink>
    </div>
    {starred.length > 0 && <section>
      <h3 className="chat-panel-h"><Star size={13} /> 즐겨찾기</h3>
      {starred.map((c) => <Item key={c.id} c={c} title={title(c)} online={dmOnline(c)} />)}
    </section>}
    <section>
      <h3 className="chat-panel-h">채널
        {canCreate && <button type="button" className="v055-tool" aria-label="채널 만들기" title="채널 만들기" onClick={() => setDialog('create')}><Plus size={14} /></button>}
      </h3>
      {chans.map((c) => <Item key={c.id} c={c} title={title(c)} />)}
      <button type="button" className="chat-ch chat-ch-more" onClick={() => setDialog('browse')}>채널 찾아보기</button>
    </section>
    <section>
      <h3 className="chat-panel-h">DM
        <button type="button" className="v055-tool" aria-label="새 DM" title="새 DM" onClick={() => setDialog('dm')}><Plus size={14} /></button>
      </h3>
      {dms.map((c) => <Item key={c.id} c={c} title={title(c)} online={dmOnline(c)} />)}
    </section>
    <div className={`chat-conn chat-conn-${data.status.state}`} role="status" title={data.status.detail ?? ''}>
      <span className="chat-conn-dot" />{statusText(data.status)}
    </div>
    {dialog === 'browse' && <BrowseDialog ctl={ctl} onClose={() => setDialog(null)} onCreate={canCreate ? () => setDialog('create') : undefined} />}
    {dialog === 'create' && <CreateChannelDialog ctl={ctl} data={data} onClose={() => setDialog(null)} />}
    {dialog === 'dm' && <DmDialog ctl={ctl} data={data} onClose={() => setDialog(null)} />}
  </nav>;
}
