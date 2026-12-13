// 상태 표시와 고르기: 접속 점, DM 목록·머리의 상태, 내 상태 줄, 상태 창, 사람 카드(프로필).
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { MessageSquare, Pencil, SmilePlus } from 'lucide-react';
import { useToast } from '../components/ui';
import { Button, Dialog } from '../components/ui/index';
import { MsgAvatar } from '../v055/MessageList';
import { placeAtPoint } from './ChannelMenu';
import type { ChatController } from './controller';
import {
  dmPresence, EXPIRY_CHOICES, expiryAt, mergeStatuses, MODE_CHOICES, PRESENCE_LABEL, presenceOf, statusOf, untilText,
  type ExpiryChoice, type Presence,
} from './presence';
import type { ChannelView, PresenceMode } from './protocol';
import type { ChatData } from './store';
import { chat, errorText, isChatError, newRequestId } from './transport';
import '../styles/chat/presence.css';

/** 색만으로 나누지 않는다: 온라인은 채운 원, 자리 비움은 초승달, 방해 금지는 가로줄, 오프라인은 빈 원 */
export function PresenceDot({ presence, className = '', silent }: { presence: Presence; className?: string; silent?: boolean }) {
  const a11y = silent ? { 'aria-hidden': true as const } : { role: 'img', 'aria-label': PRESENCE_LABEL[presence], title: PRESENCE_LABEL[presence] };
  return <span className={`chat-pr chat-pr-${presence} ${className}`} {...a11y} />;
}

const useData = (ctl: ChatController) => useSyncExternalStore(ctl.store.subscribe, ctl.store.get, ctl.store.get);

/** DM 머리: 상대의 상태와 한 줄 글 */
export function DmHeadStatus({ data, channel }: { data: ChatData; channel: ChannelView }) {
  if (!data.statuses || channel.kind !== 'dm') return null;
  const p = dmPresence(data, channel);
  const other = channel.dm_user_ids.find((u) => u !== data.me?.id);
  if (!other) return null;
  const until = untilText(statusOf(data, other)?.expires_at ?? null);
  return <span className="chat-dm-status" title={[PRESENCE_LABEL[p.presence], p.text, until].filter(Boolean).join(' · ')}>
    <PresenceDot presence={p.presence} silent />{PRESENCE_LABEL[p.presence]}{p.text && <span className="chat-dm-status-text">{p.text}</span>}
  </span>;
}

/** 메시지의 아바타. 누르면 사람 카드가 열린다 */
export function UserAvatar({ ctl, userId, name, online }: { ctl: ChatController; userId: string; name: string; online: boolean }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  // 그릴 값(글자)만 고르므로 다른 변화로는 다시 그리지 않는다
  const presence = useSyncExternalStore(ctl.store.subscribe, () => presenceOf(ctl.store.get(), userId));
  const ref = useRef<HTMLButtonElement>(null);
  return <span className="chat-avatar-wrap">
    <button ref={ref} type="button" className="chat-avatar-btn" aria-label={`${name} 프로필 보기`} title={`${name} 프로필 보기`} aria-expanded={!!at}
      onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(at ? null : { x: r.right + 8, y: r.top }); }}><MsgAvatar name={name} /></button>
    {online && <PresenceDot presence={presence} className="chat-pr-on-avatar" />}
    {at && <UserCard ctl={ctl} userId={userId} name={name} at={at} anchor={ref.current} onClose={() => setAt(null)} />}
  </span>;
}

/** 사람 카드: 이름, 상태, 한 줄 글, DM 보내기(나면 상태 바꾸기) */
function UserCard({ ctl, userId, name, at, anchor, onClose }: {
  ctl: ChatController; userId: string; name: string; at: { x: number; y: number }; anchor: HTMLElement | null; onClose: () => void;
}) {
  const data = useData(ctl);
  const nav = useNavigate();
  const toast = useToast();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);
  const u = data.users[userId];
  const mine = userId === data.me?.id;
  const presence = presenceOf(data, userId);
  const s = statusOf(data, userId);
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos(placeAtPoint(at.x, at.y, r, { width: window.innerWidth, height: window.innerHeight }));
  }, [at.x, at.y]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const down = (e: PointerEvent) => { const t = e.target as Element; if (!ref.current?.contains(t) && !anchor?.contains(t) && !t.closest?.('dialog')) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) { onClose(); anchor?.focus(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [anchor, onClose]);
  const dm = async () => {
    setBusy(true);
    try { const c = await ctl.openDm([userId]); onClose(); nav(`/chat/c/${c.id}`); } catch (e) { toast(errorText(e), 'err'); setBusy(false); }
  };
  const active = !!u && !u.deleted && u.status === 'active';
  return createPortal(<div ref={ref} className="chat-user-card" role="dialog" aria-label={`${name} 프로필`} style={pos ?? { left: at.x, top: at.y, visibility: 'hidden' }}>
    <div className="chat-user-card-head"><MsgAvatar name={name} /><div><strong>{name}</strong>{u?.is_ai && <span className="chat-ai-badge">AI</span>}
      <div className="chat-user-card-pr"><PresenceDot presence={presence} silent />{PRESENCE_LABEL[presence]}{s && s.mode !== 'auto' && s.expires_at && !s.text ? ` · ${untilText(s.expires_at)}` : ''}</div></div></div>
    {s?.text && <p className="chat-user-card-text">{s.text}{s.expires_at && <small>{untilText(s.expires_at)}</small>}</p>}
    {mine ? data.statuses && <Button onClick={() => setEdit(true)}><Pencil size={14} /> 상태 바꾸기</Button>
      : active && <Button disabled={busy} onClick={() => void dm()}><MessageSquare size={14} /> DM 보내기</Button>}
    {edit && <StatusDialog ctl={ctl} onClose={() => { setEdit(false); onClose(); }} />}
  </div>, document.body);
}

/** 채널 패널 위쪽과 프로필 메뉴의 내 상태. 누르면 상태 창이 열린다 */
export function MyStatusRow({ ctl, className = 'chat-ch' }: { ctl: ChatController; className?: string }) {
  const data = useData(ctl);
  const [open, setOpen] = useState(false);
  if (!data.statuses || !data.me || data.me.is_ai) return null;
  const s = statusOf(data, data.me.id);
  const presence = presenceOf(data, data.me.id);
  const until = s && (s.text || s.mode !== 'auto') ? untilText(s.expires_at) : '';
  return <>
    <button type="button" className={`${className} chat-my-status`} aria-haspopup="dialog" onClick={() => setOpen(true)}
      title={['내 상태 바꾸기', PRESENCE_LABEL[presence], s?.text, until].filter(Boolean).join(' · ')}>
      <span className="chat-ch-icon"><PresenceDot presence={presence} silent /></span>
      <span className="chat-ch-name">{PRESENCE_LABEL[presence]}{s?.text ? <span className="chat-ch-status">{s.text}</span> : null}</span>
      {until && <small className="chat-my-status-until">{until}</small>}
    </button>
    {open && createPortal(<StatusDialog ctl={ctl} onClose={() => setOpen(false)} />, document.body)}
  </>;
}

const QUICK = ['회의 중', '집중 작업 중', '식사 중', '외근 중'];

export function StatusDialog({ ctl, onClose }: { ctl: ChatController; onClose: () => void }) {
  const data = useData(ctl);
  const toast = useToast();
  const cur = data.me ? statusOf(data, data.me.id) : null;
  const had = !!cur && (cur.mode !== 'auto' || !!cur.text);
  const [mode, setMode] = useState<PresenceMode>(cur?.mode ?? 'auto');
  const [text, setText] = useState(cur?.text ?? '');
  const [expiry, setExpiry] = useState<ExpiryChoice>(had ? (cur!.expires_at ? 'keep' : 'none') : '1h');
  const [busy, setBusy] = useState(false);
  const blank = mode === 'auto' && !text.trim();
  const save = async (clear: boolean) => {
    setBusy(true);
    try {
      const body = clear || blank ? { mode: 'auto' as const, text: '', expires_at: null } : { mode, text: text.trim(), expires_at: expiryAt(expiry, cur?.expires_at ?? null) };
      const r = await chat.request('statusSet', { body, requestId: newRequestId() });
      ctl.store.update((d) => ({ ...d, statuses: mergeStatuses(d.statuses, { full: false, statuses: [r.status] }) }));
      onClose();
    } catch (e) {
      toast(isChatError(e) && e.status === 404 ? '메신저 서버를 업데이트해야 상태를 쓸 수 있습니다.' : errorText(e), 'err');
      setBusy(false);
    }
  };
  const row = (c: (typeof MODE_CHOICES)[number]): ReactNode => <label key={c.value} className={`chat-st-mode${mode === c.value ? ' on' : ''}`}>
    <input type="radio" name="chat-status-mode" checked={mode === c.value} onChange={() => setMode(c.value)} />
    <PresenceDot presence={c.presence} silent /><span><strong>{c.label}</strong><small>{c.hint}</small></span>
  </label>;
  return <Dialog title="내 상태" onClose={onClose} footer={<>
    {had && <Button className="chat-st-clear" disabled={busy} onClick={() => void save(true)}>상태 지우기</Button>}
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" disabled={busy} onClick={() => void save(false)}>저장</Button>
  </>}>
    <form className="chat-st" onSubmit={(e) => { e.preventDefault(); if (!busy) void save(false); }}>
      <div role="radiogroup" aria-label="상태" className="chat-st-modes">{MODE_CHOICES.map(row)}</div>
      <label className="chat-field">한 줄 상태(선택)
        <input className="chat-input" value={text} maxLength={80} placeholder="예: 14시까지 회의" onChange={(e) => setText(e.target.value)} /></label>
      <div className="chat-st-quick" aria-label="자주 쓰는 상태"><SmilePlus size={14} aria-hidden="true" />
        {QUICK.map((q) => <button key={q} type="button" className="chat-pill" onClick={() => setText(q)}>{q}</button>)}</div>
      <label className="chat-field">지울 때
        <select className="chat-input" value={expiry} disabled={blank} onChange={(e) => setExpiry(e.target.value as ExpiryChoice)}>
          {cur?.expires_at && had && <option value="keep">그대로 ({untilText(cur.expires_at)})</option>}
          {EXPIRY_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select></label>
      {!blank && <p className="muted small">시간이 되면 상태와 글이 함께 지워지고 온라인으로 돌아갑니다.</p>}
    </form>
  </Dialog>;
}
