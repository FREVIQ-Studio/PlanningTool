// 왼쪽 채널 패널 (설계 9.1): 스레드·검색, 즐겨찾기, 채널, DM. 안 읽은 채널은 굵게, 멘션 수는 배지.
// 0.6.2: 위쪽 종 단추로 메신저 알림 전체 켜기·끄기, 채널·DM 오른쪽 클릭 메뉴(ChannelMenu).
import { useState, type MouseEvent } from 'react';
import { NavLink } from 'react-router';
import { Bell, BellOff, Hash, LayoutList, Lock, MessageSquareText, Music, Plus, Search, Star, Volume2 } from 'lucide-react';
import type { ChannelView } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, type ChatData } from './store';
import { BrowseDialog, CreateChannelDialog, DmDialog } from './ChatDialogs';
import type { ConnStatus } from './transport';
import { ChannelMenu, ChannelSettingsDialog } from './ChannelMenu';
import { setChatNotify, useChatNotify } from './notifyPrefs';
import { NotifySoundMenu } from './NotifySoundMenu';
import { VoiceBar, VoicePeople } from './VoiceRoom';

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

function Item({ c, title, online, onMenu }: { c: ChannelView; title: string; online?: boolean; onMenu: (c: ChannelView, e: MouseEvent) => void }) {
  const unread = (c.me?.unread_count ?? 0) > 0 && !c.me?.muted;
  const isDm = c.kind === 'dm' || c.kind === 'group_dm';
  const badge = isDm ? c.me?.unread_count ?? 0 : c.me?.mention_count ?? 0;
  return <NavLink to={`/chat/c/${c.id}`} className={`chat-ch${unread ? ' chat-ch-unread' : ''}${c.me?.muted ? ' chat-ch-muted' : ''}`}
    onContextMenu={(e) => onMenu(c, e)} aria-haspopup="menu">
    <span className="chat-ch-icon" aria-hidden="true">
      {isDm ? <span className={`chat-presence${online ? ' on' : ''}`} /> : c.mode === 'voice' ? <Volume2 size={14} /> : c.mode === 'forum' ? <LayoutList size={14} />
        : c.kind === 'private' ? <Lock size={14} /> : <Hash size={14} />}
    </span>
    <span className="chat-ch-name">{title}</span>
    {badge > 0 && <span className="chat-ch-badge" aria-label={`${isDm ? '안 읽은 메시지' : '멘션'} ${badge}개`}>{badge > 99 ? '99+' : badge}</span>}
  </NavLink>;
}

/** uid: 앱 사용자(Supabase) id. 알림 설정·음소거 기한을 이 PC에 이 사용자 몫으로 둔다. 없으면 메신저 id(같은 값) */
export function ChannelPanel({ ctl, data, canCreate, uid: appUid }: { ctl: ChatController; data: ChatData; canCreate: boolean; uid?: string }) {
  const [dialog, setDialog] = useState<'browse' | 'create' | 'dm' | null>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [settingsFor, setSettingsFor] = useState<number | null>(null);
  const [soundAt, setSoundAt] = useState<{ x: number; y: number } | null>(null);
  const uid = appUid ?? data.me?.id;
  const notifyOn = useChatNotify(uid);
  const openMenu = (c: ChannelView, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    // 키보드(메뉴 키·Shift+F10)로 열면 좌표가 0이다: 항목 아래에 연다
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const kb = e.clientX === 0 && e.clientY === 0;
    setMenu({ id: c.id, x: kb ? r.left + 12 : e.clientX, y: kb ? r.bottom : e.clientY });
  };
  const menuChannel = menu ? data.channels[menu.id] : undefined;
  const settingsChannel = settingsFor ? data.channels[settingsFor] : undefined;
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
      <div className="chat-notify-row">
        <button type="button" className={`chat-ch chat-notify-toggle${notifyOn ? '' : ' off'}`} aria-pressed={!notifyOn}
          title={notifyOn ? '메신저 알림 끄기 (알림 창·소리·트레이 배지)' : '메신저 알림 켜기'} onClick={() => uid && setChatNotify(uid, !notifyOn)}>
          <span className="chat-ch-icon">{notifyOn ? <Bell size={14} /> : <BellOff size={14} />}</span>
          <span className="chat-ch-name">{notifyOn ? '알림 켜짐' : '알림 꺼짐'}</span>
        </button>
        <button type="button" className="chat-notify-sound" aria-label="알림 소리" title="알림 소리" aria-expanded={!!soundAt}
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setSoundAt(soundAt ? null : { x: r.left, y: r.bottom + 4 }); }}>
          <Music size={13} />
        </button>
      </div>
      {soundAt && <NotifySoundMenu uid={uid} x={soundAt.x} y={soundAt.y} onClose={() => setSoundAt(null)} />}
    </div>
    {starred.length > 0 && <section>
      <h3 className="chat-panel-h"><Star size={13} /> 즐겨찾기</h3>
      {starred.map((c) => <Item key={c.id} c={c} title={title(c)} online={dmOnline(c)} onMenu={openMenu} />)}
    </section>}
    <section>
      <h3 className="chat-panel-h">채널
        {canCreate && <button type="button" className="v055-tool" aria-label="채널 만들기" title="채널 만들기" onClick={() => setDialog('create')}><Plus size={14} /></button>}
      </h3>
      {chans.map((c) => c.mode === 'voice'
        ? <div key={c.id}><Item c={c} title={title(c)} onMenu={openMenu} /><VoicePeople ctl={ctl} data={data} channel={c} /></div>
        : <Item key={c.id} c={c} title={title(c)} onMenu={openMenu} />)}
      <button type="button" className="chat-ch chat-ch-more" onClick={() => setDialog('browse')}>채널 찾아보기</button>
    </section>
    <section>
      <h3 className="chat-panel-h">DM
        <button type="button" className="v055-tool" aria-label="새 DM" title="새 DM" onClick={() => setDialog('dm')}><Plus size={14} /></button>
      </h3>
      {dms.map((c) => <Item key={c.id} c={c} title={title(c)} online={dmOnline(c)} onMenu={openMenu} />)}
    </section>
    <VoiceBar ctl={ctl} data={data} />
    <div className={`chat-conn chat-conn-${data.status.state}`} role="status" title={data.status.detail ?? ''}>
      <span className="chat-conn-dot" />{statusText(data.status)}
    </div>
    {dialog === 'browse' && <BrowseDialog ctl={ctl} onClose={() => setDialog(null)} onCreate={canCreate ? () => setDialog('create') : undefined} />}
    {dialog === 'create' && <CreateChannelDialog ctl={ctl} data={data} onClose={() => setDialog(null)} />}
    {dialog === 'dm' && <DmDialog ctl={ctl} data={data} onClose={() => setDialog(null)} />}
    {menu && menuChannel && <ChannelMenu ctl={ctl} data={data} uid={uid} channel={menuChannel} x={menu.x} y={menu.y}
      onClose={() => setMenu(null)} onSettings={() => setSettingsFor(menuChannel.id)} />}
    {settingsChannel && <ChannelSettingsDialog ctl={ctl} channel={settingsChannel} onClose={() => setSettingsFor(null)} />}
  </nav>;
}
