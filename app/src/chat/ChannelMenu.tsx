// 채널·DM 오른쪽 클릭 메뉴 (0.6.2). WebView 기본 메뉴(링크 열기·저장·복사) 대신 메신저 동작을 보인다.
// 음소거(기한), 알림 받기 수준, 읽음 표시, 즐겨찾기, 링크 복사, 채널 설정(이름·주제), 나가기, 보관.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Archive, ArrowDown, ArrowUp, Bell, BellOff, Check, CheckCheck, ChevronRight, Link2, LogOut, Settings2, Star } from 'lucide-react';
import { useAsk, useToast } from '../components/ui';
import { Button, Dialog } from '../components/ui/index';
import { shareText } from '../lib/shareCode';
import { fmtDateTime } from '../lib/format';
import { ChannelName, type ChannelView, type NotifyLevel } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, type ChatData } from './store';
import { errorReason, errorText } from './transport';
import { setMuteUntil, useMuteUntil } from './notifyPrefs';

const HOUR = 3_600_000;
export const MUTE_CHOICES: { label: string; ms: number | null }[] = [
  { label: '15분', ms: 15 * 60_000 },
  { label: '1시간', ms: HOUR },
  { label: '8시간', ms: 8 * HOUR },
  { label: '24시간', ms: 24 * HOUR },
  { label: '다시 켤 때까지', ms: null },
];
export const LEVELS: { value: NotifyLevel; label: string }[] = [
  { value: 'all', label: '모든 메시지' },
  { value: 'mentions', label: '멘션만' },
  { value: 'none', label: '받지 않음' },
];

export const isDmChannel = (c: ChannelView) => c.kind === 'dm' || c.kind === 'group_dm';

/** 이름·주제 바꾸기와 보관은 채널 소유자나 관리자(서버 authz channel.manage). DM은 없다 */
export function canManageChannel(c: ChannelView, data: ChatData): boolean {
  if (isDmChannel(c) || c.archived_at) return false;
  if (data.me?.is_ai) return false;
  return c.me?.role === 'owner' || data.me?.role === 'admin';
}

/** 메뉴가 창 밖으로 나가지 않게: 누른 자리에 두고 오른쪽·아래가 모자라면 안으로 당긴다 */
export function placeAtPoint(x: number, y: number, size: { width: number; height: number }, view: { width: number; height: number }) {
  const m = 8;
  return {
    left: Math.max(m, Math.min(x, view.width - m - size.width)),
    top: Math.max(m, Math.min(y, view.height - m - size.height)),
  };
}

type Sub = 'mute' | 'level' | null;

/** onMoveUp·onMoveDown: 목록에서 한 칸 옮기기(0.7.1). 맨 위·맨 아래면 없다 */
export function ChannelMenu({ ctl, data, uid, channel, x, y, onClose, onSettings, onMoveUp, onMoveDown }: {
  ctl: ChatController; data: ChatData; uid: string | undefined; channel: ChannelView; x: number; y: number; onClose: () => void; onSettings: () => void;
  onMoveUp?: () => void; onMoveDown?: () => void;
}) {
  const nav = useNavigate();
  const toast = useToast();
  const ask = useAsk();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [sub, setSub] = useState<Sub>(null);
  const [subLeft, setSubLeft] = useState(false);
  const until = useMuteUntil(uid, channel.id);
  const me = channel.me;
  const dm = isDmChannel(channel);
  const title = channelTitle(channel, data.users, data.me?.id);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const p = placeAtPoint(x, y, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
    setPos(p);
    setSubLeft(p.left + el.offsetWidth + 200 > window.innerWidth);
  }, [x, y]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus();
    const away = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close.current(); };
    const shut = () => close.current();
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('blur', shut);
    window.addEventListener('resize', shut);
    return () => { document.removeEventListener('pointerdown', away, true); window.removeEventListener('blur', shut); window.removeEventListener('resize', shut); };
  }, []);

  const run = (f: () => Promise<unknown> | void, done?: string) => {
    onClose();
    void (async () => {
      try { await f(); if (done) toast(done); } catch (e) { toast(errorText(e), 'err'); }
    })();
  };
  const mute = (ms: number | null) => run(async () => {
    if (!me?.muted) await ctl.setChannelPrefs(channel.id, { muted: true });
    if (uid) setMuteUntil(uid, channel.id, ms === null ? null : Date.now() + ms);
  }, ms === null ? `${title} 알림을 껐습니다.` : `${title} 알림을 ${fmtDateTime(new Date(Date.now() + ms).toISOString())}까지 껐습니다.`);
  const unmute = () => run(async () => {
    await ctl.setChannelPrefs(channel.id, { muted: false });
    if (uid) setMuteUntil(uid, channel.id, null);
  }, `${title} 알림을 켰습니다.`);
  const level = (v: NotifyLevel) => run(() => ctl.setChannelPrefs(channel.id, { notify_level: v }));
  const read = () => run(() => ctl.markRead(channel.id, channel.last_seq || undefined));
  const star = () => run(() => ctl.setChannelPrefs(channel.id, { starred: !me?.starred }));
  const copy = () => run(async () => { await navigator.clipboard.writeText(shareText(dm ? title : `#${title}`, { kind: 'chat', id: channel.id })); }, '링크를 복사했습니다. 붙여 넣으면 이 대화가 열립니다.');
  const leave = () => run(async () => {
    if (!await ask({ title: '채널 나가기', message: `#${title}에서 나갈까요? 공개 채널은 "채널 찾아보기"에서 다시 들어올 수 있습니다.`, confirm: '나가기' })) return;
    await ctl.leave(channel.id);
    nav('/chat');
  });
  const archive = () => run(async () => {
    if (!await ask({ title: '채널 보관', message: `#${title}을 보관할까요? 보관한 채널은 읽기만 할 수 있습니다.`, confirm: '보관' })) return;
    await ctl.archive(channel.id);
  }, '채널을 보관했습니다.');

  const move = (e: KeyboardEvent) => {
    // 지금 포커스가 있는 메뉴(본 메뉴나 하위 메뉴)의 항목 사이에서만 움직인다
    const menu = (document.activeElement as HTMLElement | null)?.closest('[role="menu"]') ?? ref.current?.querySelector('[role="menu"]');
    const items = [...(menu?.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"], :scope > .chat-cm-parent > [role^="menuitem"]') ?? [])].filter((b) => !(b as HTMLButtonElement).disabled);
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (sub) { setSub(null); ref.current?.querySelector<HTMLElement>(`[data-sub="${sub}"]`)?.focus(); return; }
      onClose(); return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
      items[next]?.focus();
    }
    if (e.key === 'ArrowRight') {
      const open = (document.activeElement as HTMLElement | null)?.dataset.sub as Sub | undefined;
      if (open) { e.preventDefault(); setSub(open); }
    }
    if (e.key === 'ArrowLeft' && sub) { e.preventDefault(); const back = sub; setSub(null); ref.current?.querySelector<HTMLElement>(`[data-sub="${back}"]`)?.focus(); }
  };
  useEffect(() => {
    if (sub) ref.current?.querySelector<HTMLElement>(`[data-in="${sub}"] [role^="menuitem"]`)?.focus();
  }, [sub]);

  const item = (label: ReactNode, onClick: () => void, icon?: ReactNode, opts: { danger?: boolean; disabled?: boolean } = {}) =>
    <button type="button" role="menuitem" className={`chat-cm-item${opts.danger ? ' chat-cm-danger' : ''}`} disabled={opts.disabled}
      onMouseEnter={() => setSub(null)} onClick={onClick}>{icon ?? <span className="chat-cm-icon" />}<span>{label}</span></button>;
  const parent = (key: Exclude<Sub, null>, label: ReactNode, icon: ReactNode, children: ReactNode) =>
    <div className="chat-cm-parent">
      <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={sub === key} data-sub={key} className="chat-cm-item"
        onMouseEnter={() => setSub(key)} onClick={() => setSub(sub === key ? null : key)}>{icon}<span>{label}</span><ChevronRight size={14} className="chat-cm-chev" /></button>
      {sub === key && <div role="menu" aria-label={typeof label === 'string' ? label : undefined} data-in={key} className={`chat-cm chat-cm-sub${subLeft ? ' chat-cm-sub-left' : ''}`}>{children}</div>}
    </div>;

  const unread = (me?.unread_count ?? 0) > 0;
  return <div ref={ref} className="chat-cm-root" style={{ left: pos?.left ?? x, top: pos?.top ?? y, visibility: pos ? undefined : 'hidden' }}
    onKeyDown={move} onContextMenu={(e) => e.preventDefault()}>
    <div role="menu" aria-label={`${dm ? '' : '#'}${title} 메뉴`} className="chat-cm">
      <div className="chat-cm-head">{dm ? title : `#${title}`}</div>
      {item('읽음으로 표시', read, <CheckCheck size={15} />, { disabled: !unread })}
      <hr />
      {me?.muted
        ? item(<>알림 켜기{until ? <small className="muted"> · {fmtDateTime(new Date(until).toISOString())}까지 꺼짐</small> : null}</>, unmute, <Bell size={15} />)
        : parent('mute', dm ? '대화 알림 끄기' : '채널 알림 끄기', <BellOff size={15} />,
          MUTE_CHOICES.map((c) => <button key={c.label} type="button" role="menuitem" className="chat-cm-item" onClick={() => mute(c.ms)}><span className="chat-cm-icon" /><span>{c.label}</span></button>))}
      {parent('level', '알림 받기', <Bell size={15} />,
        LEVELS.map((l) => <button key={l.value} type="button" role="menuitemradio" aria-checked={me?.notify_level === l.value} className="chat-cm-item" onClick={() => level(l.value)}>
          {me?.notify_level === l.value ? <Check size={15} /> : <span className="chat-cm-icon" />}<span>{l.label}</span></button>))}
      <hr />
      {item(me?.starred ? '즐겨찾기에서 빼기' : '즐겨찾기에 추가', star, <Star size={15} />)}
      {item(dm ? '대화 링크 복사' : '채널 링크 복사', copy, <Link2 size={15} />)}
      {(onMoveUp || onMoveDown) && <>
        {item('위로 이동', () => { onClose(); onMoveUp?.(); }, <ArrowUp size={15} />, { disabled: !onMoveUp })}
        {item('아래로 이동', () => { onClose(); onMoveDown?.(); }, <ArrowDown size={15} />, { disabled: !onMoveDown })}
      </>}
      {canManageChannel(channel, data) && item('채널 설정 (이름·주제)', () => { onClose(); onSettings(); }, <Settings2 size={15} />)}
      {!dm && !channel.is_default && <>
        <hr />
        {item('채널 나가기', leave, <LogOut size={15} />, { danger: true })}
      </>}
      {canManageChannel(channel, data) && item('채널 보관', archive, <Archive size={15} />, { danger: true })}
    </div>
  </div>;
}

/** 채널 이름·주제 바꾸기(소유자·관리자) */
export function ChannelSettingsDialog({ ctl, channel, onClose }: { ctl: ChatController; channel: ChannelView; onClose: () => void }) {
  const [name, setName] = useState(channel.name ?? '');
  const [topic, setTopic] = useState(channel.topic);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const save = async () => {
    const patch: { name?: string; topic?: string } = {};
    const n = name.normalize('NFC').trim();
    if (n !== (channel.name ?? '')) {
      const ok = ChannelName.safeParse(n);
      if (!ok.success) { setError(ok.error.issues[0]?.message ?? '이름을 확인하세요.'); return; }
      patch.name = ok.data;
    }
    if (topic.trim() !== channel.topic) patch.topic = topic.trim();
    if (!Object.keys(patch).length) { onClose(); return; }
    setBusy(true);
    try {
      await ctl.updateChannel(channel.id, patch);
      toast('채널 설정을 저장했습니다.');
      onClose();
    } catch (e) {
      setError(errorReason(e) === 'name_taken' ? '이미 쓰는 이름입니다.' : errorText(e));
    } finally { setBusy(false); }
  };
  return <Dialog title="채널 설정" onClose={onClose} footer={<>
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" disabled={busy || !name.trim()} onClick={() => void save()}>저장</Button>
  </>}>
    <label className="chat-field">이름<input className="chat-input" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); setError(null); }} autoFocus /></label>
    <label className="chat-field">주제<input className="chat-input" maxLength={250} value={topic} onChange={(e) => setTopic(e.target.value)} /></label>
    {error && <p className="chat-error" role="alert">{error}</p>}
  </Dialog>;
}
