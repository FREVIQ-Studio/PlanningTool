// 메시지 고정과 개인 저장함 (messenger-design 6.7)
// - MessageRow: 도구 막대의 고정·저장 단추(PinSaveTools)와 글 위의 작은 표시(PinSaveMarks)
// - 채널 머리: 고정한 글 목록(PinsButton). 누가 고정하거나 풀면 열린 채로 바로 바뀐다(store.pinRev)
// - /chat/saved: 내 저장함(SavedView). 나만 보인다
// 서버가 기능을 알리지 않으면(옛 서버) 모두 숨기고, 저장함 주소로 들어오면 안내만 한다.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NavLink } from 'react-router';
import { Bookmark, BookmarkX, Pin, PinOff, X } from 'lucide-react';
import { useToast } from '../components/ui';
import { Button, IconButton } from '../components/ui/index';
import { fmtDateTime } from '../lib/format';
import { SERVER_FEATURES, type ChannelView, type Message, type RouteResponse } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, hasFeature, type ChatData } from './store';
import { ChatText } from './ChatText';
import { errorText } from './transport';

type PinItem = RouteResponse<'pinList'>['pins'][number];
type SavedItem = RouteResponse<'savedList'>['items'][number];

const noop = () => () => {};
/** 줄마다 필요한 값 하나만 듣는다(원시값만 돌려준다) */
function useChat<T extends string | number | boolean>(ctl: ChatController, pick: (d: ChatData) => T, fallback: T): T {
  const s = ctl.store;
  const get = () => (s ? pick(s.get()) : fallback);
  return useSyncExternalStore(s ? s.subscribe : noop, get, get);
}

const isDm = (c: ChannelView | undefined) => c?.kind === 'dm' || c?.kind === 'group_dm';

/** 고정을 풀 수 있는가(단추를 보일지만 정한다. 판정은 서버가 한다) */
export function canUnpin(d: ChatData, c: ChannelView | undefined, p: Pick<PinItem, 'message' | 'pinned_by'>): boolean {
  const me = d.me;
  if (!me || !c?.me || c.archived_at) return false;
  return p.pinned_by === me.id || p.message.user_id === me.id || c.me.role === 'owner' || isDm(c) || me.role === 'admin';
}

/** 그 글이 있는 자리. 답글은 스레드로, 포스트형 채널의 글은 그 글로 */
export function messagePath(m: Message, c: ChannelView | undefined): string {
  if (c?.mode === 'forum') return `/chat/c/${m.channel_id}?t=${m.thread_root_id ?? m.id}`;
  return m.thread_root_id ? `/chat/c/${m.channel_id}?m=${m.thread_root_id}&t=${m.thread_root_id}` : `/chat/c/${m.channel_id}?m=${m.id}`;
}

// ── 메시지 줄 ────────────────────────────────────────
export function PinSaveTools({ m, ctl }: { m: Message; ctl: ChatController }) {
  const toast = useToast();
  const pins = useChat(ctl, (d) => hasFeature(d, SERVER_FEATURES.pins) && !d.channels[m.channel_id]?.archived_at, false);
  const saves = useChat(ctl, (d) => hasFeature(d, SERVER_FEATURES.saved), false);
  const saved = useChat(ctl, (d) => !!d.savedIds[m.id], false);
  const run = (p: Promise<void>, done: string) => void p.then(() => toast(done)).catch((e) => toast(errorText(e), 'err'));
  const pinned = !!m.pinned_at;
  const pinLabel = pinned ? '고정 풀기' : '채널에 고정';
  const saveLabel = saved ? '저장함에서 빼기' : '저장함에 담기';
  return <>
    {saves && <button type="button" className="v055-tool" aria-label={saveLabel} title={`${saveLabel} (나만 보입니다)`} aria-pressed={saved}
      onClick={() => run(ctl.setSaved(m.id, !saved), saved ? '저장함에서 뺐습니다.' : '저장함에 담았습니다.')}><Bookmark size={15} fill={saved ? 'currentColor' : 'none'} /></button>}
    {pins && <button type="button" className="v055-tool" aria-label={pinLabel} title={pinLabel} aria-pressed={pinned}
      onClick={() => run(ctl.setPinned(m, !pinned), pinned ? '고정을 풀었습니다.' : '채널에 고정했습니다.')}>{pinned ? <PinOff size={15} /> : <Pin size={15} />}</button>}
  </>;
}

/** 글 위에 붙는 작은 표시: 고정됨, 저장함 */
export function PinSaveMarks({ m, ctl }: { m: Message; ctl: ChatController }) {
  const saved = useChat(ctl, (d) => !!d.savedIds[m.id], false);
  if (m.deleted_at || (!m.pinned_at && !saved)) return null;
  return <div className="chat-msg-marks">
    {m.pinned_at && <span title={`${fmtDateTime(m.pinned_at)}에 고정`}><Pin size={11} aria-hidden="true" /> 고정됨</span>}
    {saved && <span title="내 저장함에 있습니다(나만 보입니다)"><Bookmark size={11} aria-hidden="true" /> 저장함</span>}
  </div>;
}

// ── 목록 한 줄(고정·저장함이 같이 쓴다) ─────────────────────
/** 이동 링크는 이름에만 걸고 카드 전체로 넓힌다(본문 안의 링크와 겹쳐 넣지 않는다) */
function Item({ m, data, where, note, action, onGo }: { m: Message; data: ChatData; where?: string; note: string; action?: ReactNode; onGo?: () => void }) {
  const u = m.user_id ? data.users[m.user_id] : undefined;
  const name = u?.deleted ? '삭제된 사용자' : u?.display_name ?? '알 수 없는 사용자';
  return <li className="chat-keep">
    <div className="chat-hit">
      <div className="chat-hit-head"><NavLink to={messagePath(m, data.channels[m.channel_id])} className="chat-keep-go" aria-label={`${name}님의 메시지로 이동`} onClick={onGo}>{name}</NavLink>
        {where && <span className="muted">{where}</span>}
        {m.thread_root_id && <span className="muted small">스레드 답글</span>}
        <span className="muted small">{fmtDateTime(m.created_at)}</span></div>
      {m.title && <strong className="chat-keep-title">{m.title}</strong>}
      {m.body && <div className="chat-hit-body"><ChatText body={m.body} /></div>}
      {m.files.length > 0 && <div className="chat-keep-files">첨부: {m.files.map((f) => f.name).join(', ')}</div>}
      <div className="chat-keep-note">{note}</div>
    </div>
    {action}
  </li>;
}

// ── 채널의 고정한 글 ────────────────────────────────────
export function PinsButton({ ctl, data, channel }: { ctl: ChatController; data: ChatData; channel: ChannelView }) {
  const btn = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ right: number; top: number } | null>(null);
  if (!hasFeature(data, SERVER_FEATURES.pins) || !channel.me) return null;
  const n = channel.pin_count ?? 0;
  const toggle = () => {
    const r = btn.current?.getBoundingClientRect();
    setAt(at || !r ? null : { right: Math.max(8, window.innerWidth - r.right), top: r.bottom + 6 });
  };
  return <span ref={btn} className="chat-pins-button">
    <IconButton label={n ? `고정한 메시지 ${n}개` : '고정한 메시지'} aria-expanded={!!at} aria-haspopup="dialog" onClick={toggle}>
      <Pin size={16} />{n > 0 && <span className="chat-pins-count" aria-hidden="true">{n}</span>}</IconButton>
    {/* 머리의 overflow·폭에 잘리지 않게 body에 그린다 */}
    {at && createPortal(<PinsPopover ctl={ctl} data={data} channel={channel} at={at} anchor={btn} onClose={() => setAt(null)} />, document.body)}
  </span>;
}

function PinsPopover({ ctl, data, channel, at, anchor, onClose }: {
  ctl: ChatController; data: ChatData; channel: ChannelView; at: { right: number; top: number }; anchor: React.RefObject<HTMLElement | null>; onClose: () => void;
}) {
  const toast = useToast();
  const ref = useRef<HTMLDivElement>(null);
  const [pins, setPins] = useState<PinItem[] | null>(null);
  const [max, setMax] = useState(50);
  const [err, setErr] = useState<string | null>(null);
  const rev = data.pinRev[channel.id] ?? 0;
  useEffect(() => {
    let live = true;
    ctl.pins(channel.id).then((r) => { if (live) { setPins(r.pins); setMax(r.max); setErr(null); } }).catch((e) => { if (live) setErr(errorText(e)); });
    return () => { live = false; };
  }, [ctl, channel.id, rev]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) close.current(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close.current(); anchor.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    ref.current?.focus();
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [anchor]);
  const name = (id: string) => data.users[id]?.display_name ?? '알 수 없는 사용자';
  return <div ref={ref} className="chat-pins-pop" role="dialog" aria-label="고정한 메시지" tabIndex={-1} style={{ right: at.right, top: at.top, maxHeight: `calc(100vh - ${at.top + 12}px)` }}>
    <header><strong>고정한 메시지</strong><span className="muted small">{pins ? `${pins.length} / ${max}` : ''}</span>
      <IconButton label="고정 목록 닫기" onClick={onClose}><X size={15} /></IconButton></header>
    {err && <div className="banner err">{err}</div>}
    {!pins ? !err && <div className="chat-loading">불러오는 중…</div>
      : !pins.length ? <p className="chat-pins-empty muted">아직 고정한 메시지가 없습니다. 메시지에 마우스를 올리고 <Pin size={12} aria-label="고정" /> 단추를 누르면 채널 사람들이 여기서 바로 찾을 수 있습니다.</p>
      : <ul>{pins.map((p) => <Item key={p.message.id} m={p.message} data={data} note={`${name(p.pinned_by)}님이 ${fmtDateTime(p.pinned_at)}에 고정`} onGo={onClose}
        action={canUnpin(data, channel, p) && <IconButton label="고정 풀기" onClick={() => void ctl.setPinned(p.message, false).catch((e) => toast(errorText(e), 'err'))}><PinOff size={15} /></IconButton>} />)}</ul>}
  </div>;
}

// ── 내 저장함 ───────────────────────────────────────
export function SavedView({ ctl, data }: { ctl: ChatController; data: ChatData }) {
  const toast = useToast();
  const [rows, setRows] = useState<SavedItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const known = data.features !== null;
  const supported = hasFeature(data, SERVER_FEATURES.saved);
  const load = (c?: string) => ctl.saved(c).then((r) => {
    setRows((prev) => [...(c ? prev ?? [] : []), ...r.items]);
    setCursor(r.next_cursor);
    setErr(null);
  }).catch((e) => setErr(errorText(e)));
  // 내 다른 기기에서 바꾼 것도 savedIds로 온다
  useEffect(() => { if (supported) void load(); }, [ctl, supported, data.savedIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const where = (i: SavedItem) => {
    const c = data.channels[i.message.channel_id];
    return c ? `${isDm(c) ? '' : '#'}${channelTitle(c, data.users, data.me?.id)}` : i.channel_name ? `#${i.channel_name}` : 'DM';
  };
  return <section className="chat-list-view" aria-label="저장함">
    <header className="chat-head"><h2>저장함</h2><span className="muted small">나만 보는 목록입니다.</span></header>
    <div className="chat-list-body">
      {err && <div className="banner err">{err}</div>}
      {known && !supported ? <div className="chat-empty">메신저 서버가 아직 저장함을 지원하지 않습니다. 서버를 업데이트하면 쓸 수 있습니다.</div>
        : !rows ? !err && <div className="chat-loading">불러오는 중…</div>
        : !rows.length ? <div className="chat-empty">저장한 메시지가 없습니다. 메시지에 마우스를 올리고 책갈피 단추를 누르면 여기에 모입니다.</div>
        : <ul className="chat-saved-list">{rows.map((i) => <Item key={i.message.id} m={i.message} data={data} where={where(i)} note={`${fmtDateTime(i.saved_at)}에 저장`}
          action={<IconButton label="저장함에서 빼기" onClick={() => void ctl.setSaved(i.message.id, false).catch((e) => toast(errorText(e), 'err'))}><BookmarkX size={15} /></IconButton>} />)}</ul>}
      {cursor && <Button onClick={() => void load(cursor)}>더 보기</Button>}
    </div>
  </section>;
}
