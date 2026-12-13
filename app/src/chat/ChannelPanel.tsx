// 왼쪽 채널 패널 (설계 9.1): 스레드·검색, 즐겨찾기, 채널, DM. 안 읽은 채널은 굵게, 멘션 수는 배지.
// 0.6.2: 위쪽 종 단추로 메신저 알림 전체 켜기·끄기, 채널·DM 오른쪽 클릭 메뉴(ChannelMenu).
// 0.7.1: 참여 전 초대된 채널은 흐리게 보이고 '참여'·'거절' 단추가 있다. 채널·DM 순서는 끌어 옮기거나 메뉴의 위로·아래로로 바꾼다(서버에 사용자마다 저장).
import { useState, type DragEvent, type MouseEvent } from 'react';
import { NavLink } from 'react-router';
import { AtSign, Bell, BellOff, Bookmark, Hash, LayoutList, Lock, MessageSquareText, Music, Plus, Search, Star, Volume2, X } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useToast } from '../components/ui';
import { SERVER_FEATURES, type ChannelView } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, hasFeature, isInvited, moveInOrder, orderChannels, type ChatData } from './store';
import { errorText } from './transport';
import { BrowseDialog, CreateChannelDialog, DmDialog } from './ChatDialogs';
import type { ConnStatus } from './transport';
import { ChannelMenu, ChannelSettingsDialog } from './ChannelMenu';
import { setChatNotify, useChatNotify } from './notifyPrefs';
import { NotifySoundMenu } from './NotifySoundMenu';
import { VoiceBar, VoicePeople } from './VoiceRoom';
import { MyStatusRow, PresenceDot } from './StatusView';
import { dmPresence, type DmPresence } from './presence';

const STATUS_TEXT: Record<string, string> = {
  idle: '연결 전', connecting: '연결 중…', syncing: '맞추는 중…', live: '연결됨', reconnecting: '다시 연결하는 중…',
  auth_required: '다시 로그인하는 중…', forbidden: '접근이 막혔습니다', too_old: '앱 업데이트가 필요합니다', stopped: '연결 안 됨',
};

export function statusText(s: ConnStatus): string {
  const base = STATUS_TEXT[s.state] ?? s.state;
  if (s.state === 'reconnecting' && s.retry_in_ms) return `${base} (${Math.ceil(s.retry_in_ms / 1000)}초 뒤)`;
  return base;
}

/** 끌어 옮기기: 어느 묶음의 어느 채널을 끌고 있는가 */
interface Drag { group: string; id: number }
export interface DragProps {
  group: string;
  drag: Drag | null;
  over: { id: number; after: boolean } | null;
  onStart: (group: string, id: number) => void;
  onOver: (id: number, after: boolean) => void;
  onDrop: (group: string, id: number, after: boolean) => void;
  onEnd: () => void;
}

function Item({ c, title, status, onMenu, dnd }: { c: ChannelView; title: string; status?: DmPresence; onMenu: (c: ChannelView, e: MouseEvent) => void; dnd?: DragProps }) {
  const unread = (c.me?.unread_count ?? 0) > 0 && !c.me?.muted;
  const isDm = c.kind === 'dm' || c.kind === 'group_dm';
  const badge = isDm ? c.me?.unread_count ?? 0 : c.me?.mention_count ?? 0;
  const sameGroup = !!dnd?.drag && dnd.drag.group === dnd.group;
  const isOver = sameGroup && dnd!.over?.id === c.id && dnd!.drag!.id !== c.id;
  const after = (e: DragEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  const drop = dnd ? {
    draggable: true,
    onDragStart: (e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(c.id)); dnd.onStart(dnd.group, c.id); },
    onDragOver: (e: DragEvent) => { if (!sameGroup) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; dnd.onOver(c.id, after(e)); },
    onDrop: (e: DragEvent) => { if (!sameGroup) return; e.preventDefault(); dnd.onDrop(dnd.group, c.id, after(e)); },
    onDragEnd: () => dnd.onEnd(),
  } : {};
  return <NavLink to={`/chat/c/${c.id}`} className={`chat-ch${unread ? ' chat-ch-unread' : ''}${c.me?.muted ? ' chat-ch-muted' : ''}${dnd?.drag?.id === c.id ? ' chat-ch-dragging' : ''}${isOver ? (dnd!.over!.after ? ' chat-ch-drop-after' : ' chat-ch-drop-before') : ''}`}
    onContextMenu={(e) => onMenu(c, e)} aria-haspopup="menu" {...drop}>
    <span className="chat-ch-icon" aria-hidden="true">
      {isDm ? <PresenceDot presence={status?.presence ?? 'offline'} /> : c.mode === 'voice' ? <Volume2 size={14} /> : c.mode === 'forum' ? <LayoutList size={14} />
        : c.kind === 'private' ? <Lock size={14} /> : <Hash size={14} />}
    </span>
    <span className="chat-ch-name">{title}{isDm && status?.text && <span className="chat-ch-status" title={status.text}>{status.text}</span>}</span>
    {badge > 0 && <span className="chat-ch-badge" aria-label={`${isDm ? '안 읽은 메시지' : '멘션'} ${badge}개`}>{badge > 99 ? '99+' : badge}</span>}
  </NavLink>;
}

/** 참여 전 초대: 흐리게, 누르면 참여. 알림·안 읽은 수는 없다 */
function InvitedItem({ c, title, ctl }: { c: ChannelView; title: string; ctl: ChatController }) {
  const nav = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true);
    try { await ctl.join(c.id); nav(`/chat/c/${c.id}`); } catch (e) { toast(errorText(e), 'err'); } finally { setBusy(false); }
  };
  const decline = async () => {
    setBusy(true);
    try { await ctl.decline(c.id); toast(`#${title} 초대를 거절했습니다. "채널 찾아보기"에서 나중에 참여할 수 있습니다.`); }
    catch (e) { toast(errorText(e), 'err'); setBusy(false); }
  };
  return <div className="chat-ch chat-ch-invited" title={`#${title}: 초대됨. 참여하면 메시지와 알림을 받습니다.`}>
    <span className="chat-ch-icon" aria-hidden="true">{c.mode === 'voice' ? <Volume2 size={14} /> : c.mode === 'forum' ? <LayoutList size={14} /> : <Hash size={14} />}</span>
    <span className="chat-ch-name">{title}<small className="chat-ch-invited-tag">초대됨</small></span>
    <button type="button" className="chat-ch-join" disabled={busy} onClick={() => void join()} aria-label={`#${title} 참여`}>참여</button>
    <button type="button" className="chat-ch-decline" disabled={busy} onClick={() => void decline()} aria-label={`#${title} 초대 거절`} title="거절(목록에서 숨기기)"><X size={13} /></button>
  </div>;
}

/** uid: 앱 사용자(Supabase) id. 알림 설정·음소거 기한을 이 PC에 이 사용자 몫으로 둔다. 없으면 메신저 id(같은 값) */
export function ChannelPanel({ ctl, data, canCreate, uid: appUid }: { ctl: ChatController; data: ChatData; canCreate: boolean; uid?: string }) {
  const [dialog, setDialog] = useState<'browse' | 'create' | 'dm' | null>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [settingsFor, setSettingsFor] = useState<number | null>(null);
  const [soundAt, setSoundAt] = useState<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<{ id: number; after: boolean } | null>(null);
  const toast = useToast();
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
  const joined = Object.values(data.channels).filter((c) => c.me && (!c.archived_at || c.me.unread_count));
  const mentions = joined.reduce((n, c) => (c.kind === 'dm' || c.kind === 'group_dm' || c.me?.muted ? n : n + (c.me?.mention_count ?? 0)), 0);
  const invited = Object.values(data.channels).filter((c) => isInvited(c) && !c.archived_at).sort((a, b) => title(a).localeCompare(title(b), 'ko'));
  const byTitle = (a: ChannelView, b: ChannelView) => title(a).localeCompare(title(b), 'ko');
  const byRecent = (a: ChannelView, b: ChannelView) => b.last_seq - a.last_seq || a.id - b.id;
  const order = data.channelOrder;
  const starred = orderChannels(joined.filter((c) => c.me?.starred), order, byTitle);
  const chans = orderChannels(joined.filter((c) => !c.me?.starred && (c.kind === 'public' || c.kind === 'private')), order, byTitle);
  const dms = orderChannels(joined.filter((c) => !c.me?.starred && (c.kind === 'dm' || c.kind === 'group_dm')), order, byRecent);
  const groups: Record<string, ChannelView[]> = { starred, chans, dms };
  const dmStatus = (c: ChannelView) => dmPresence(data, c);
  const groupOf = (id: number) => Object.keys(groups).find((g) => groups[g].some((c) => c.id === id));
  /** 묶음 안에서 id를 to 자리로 옮기고 서버에 저장한다 */
  const moveTo = (group: string, id: number, to: number) => {
    const shown = groups[group]?.map((c) => c.id) ?? [];
    // 보이는 순서를 모두 적어 두어야 순서에 없던 채널이 기본 순서로 끼어들지 않는다
    const full = [...starred, ...chans, ...dms].map((c) => c.id);
    const base = [...full, ...order.filter((x) => !full.includes(x))];
    const next = moveInOrder(base, shown, id, to);
    if (next === base) return;
    void ctl.setOrder(next).catch((e) => toast(errorText(e), 'err'));
  };
  const moveBy = (id: number, delta: -1 | 1) => {
    const g = groupOf(id);
    if (!g) return;
    const at = groups[g].findIndex((c) => c.id === id);
    moveTo(g, id, at + delta);
  };
  const endDrag = () => { setDrag(null); setOver(null); };
  const dnd = (group: string): DragProps => ({
    group, drag, over,
    onStart: (g, id) => setDrag({ group: g, id }),
    onOver: (id, after) => { if (over?.id !== id || over.after !== after) setOver({ id, after }); },
    onDrop: (g, target, after) => {
      const d = drag;
      endDrag();
      if (!d || d.group !== g || d.id === target) return;
      const shown = groups[g].map((c) => c.id).filter((x) => x !== d.id);
      const at = shown.indexOf(target);
      moveTo(g, d.id, after ? at + 1 : at);
    },
    onEnd: endDrag,
  });
  const menuGroup = menuChannel ? groupOf(menuChannel.id) : undefined;
  const menuAt = menuGroup && menuChannel ? groups[menuGroup].findIndex((c) => c.id === menuChannel.id) : -1;

  return <nav className="chat-panel" aria-label="메신저 채널">
    <div className="chat-panel-top">
      <NavLink to="/chat/threads" className="chat-ch"><span className="chat-ch-icon"><MessageSquareText size={14} /></span><span className="chat-ch-name">스레드</span></NavLink>
      <NavLink to="/chat/mentions" className="chat-ch"><span className="chat-ch-icon"><AtSign size={14} /></span><span className="chat-ch-name">멘션함</span>
        {mentions > 0 && <span className="chat-ch-badge" aria-label={`안 읽은 멘션 ${mentions}개`}>{mentions > 99 ? '99+' : mentions}</span>}</NavLink>
      {hasFeature(data, SERVER_FEATURES.saved) && <NavLink to="/chat/saved" className="chat-ch"><span className="chat-ch-icon"><Bookmark size={14} /></span><span className="chat-ch-name">저장함</span></NavLink>}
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
      {data.statuses && <MyStatusRow ctl={ctl} />}
      {soundAt && <NotifySoundMenu uid={uid} x={soundAt.x} y={soundAt.y} onClose={() => setSoundAt(null)} />}
    </div>
    {starred.length > 0 && <section>
      <h3 className="chat-panel-h"><Star size={13} /> 즐겨찾기</h3>
      {starred.map((c) => <Item key={c.id} c={c} title={title(c)} status={dmStatus(c)} onMenu={openMenu} dnd={dnd('starred')} />)}
    </section>}
    <section>
      <h3 className="chat-panel-h">채널
        {canCreate && <button type="button" className="v055-tool" aria-label="채널 만들기" title="채널 만들기" onClick={() => setDialog('create')}><Plus size={14} /></button>}
      </h3>
      {chans.map((c) => c.mode === 'voice'
        ? <div key={c.id}><Item c={c} title={title(c)} onMenu={openMenu} dnd={dnd('chans')} /><VoicePeople ctl={ctl} data={data} channel={c} /></div>
        : <Item key={c.id} c={c} title={title(c)} onMenu={openMenu} dnd={dnd('chans')} />)}
      {invited.map((c) => <InvitedItem key={c.id} c={c} title={title(c)} ctl={ctl} />)}
      <button type="button" className="chat-ch chat-ch-more" onClick={() => setDialog('browse')}>채널 찾아보기</button>
    </section>
    <section>
      <h3 className="chat-panel-h">DM
        <button type="button" className="v055-tool" aria-label="새 DM" title="새 DM" onClick={() => setDialog('dm')}><Plus size={14} /></button>
      </h3>
      {dms.map((c) => <Item key={c.id} c={c} title={title(c)} status={dmStatus(c)} onMenu={openMenu} dnd={dnd('dms')} />)}
    </section>
    <VoiceBar ctl={ctl} data={data} />
    {/* 잘 붙어 있을 때(연결됨)는 보이지 않는다(0.7.2). 연결 중·끊김·오류만 알린다 */}
    {data.status.state !== 'live' && <div className={`chat-conn chat-conn-${data.status.state}`} role="status" title={data.status.detail ?? ''}>
      <span className="chat-conn-dot" />{statusText(data.status)}
    </div>}
    {dialog === 'browse' && <BrowseDialog ctl={ctl} onClose={() => setDialog(null)} onCreate={canCreate ? () => setDialog('create') : undefined} />}
    {dialog === 'create' && <CreateChannelDialog ctl={ctl} data={data} onClose={() => setDialog(null)} />}
    {dialog === 'dm' && <DmDialog ctl={ctl} data={data} onClose={() => setDialog(null)} />}
    {menu && menuChannel && <ChannelMenu ctl={ctl} data={data} uid={uid} channel={menuChannel} x={menu.x} y={menu.y}
      onClose={() => setMenu(null)} onSettings={() => setSettingsFor(menuChannel.id)}
      onMoveUp={menuAt > 0 ? () => moveBy(menuChannel.id, -1) : undefined}
      onMoveDown={menuGroup && menuAt >= 0 && menuAt < groups[menuGroup].length - 1 ? () => moveBy(menuChannel.id, 1) : undefined} />}
    {settingsChannel && <ChannelSettingsDialog ctl={ctl} channel={settingsChannel} onClose={() => setSettingsFor(null)} />}
  </nav>;
}
