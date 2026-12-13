// 메신저 화면 (설계 9.1): 왼쪽 채널 패널, 가운데 대화·스레드 목록·검색, 오른쪽 스레드.
// 경로: /chat, /chat/c/<채널>(?m=<메시지>&t=<스레드>), /chat/threads, /chat/saved, /chat/search?q=
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, NavLink, useNavigate, useParams, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { isTauri } from '../lib/native';
import { getAutostart, setAutostart } from '../v3/desktopNotify';
import { useToast } from '../components/ui';
import { Button } from '../components/ui/index';
import { fmtDateTime } from '../lib/format';
import { useChatController, useChatData, useMessengerEnabled } from './ChatProvider';
import { ChannelPanel } from './ChannelPanel';
import { Conversation, ThreadPanel } from './Conversation';
import { ForumView } from './ForumView';
import { VoiceChannel } from './VoiceChat';
import { SavedView } from './PinSave';
import { ChatText } from './ChatText';
import { authorName } from './MessageRow';
import type { ChatController } from './controller';
import type { ChannelView, Message } from './protocol';
import { channelTitle, type ChatData } from './store';
import { errorText } from './transport';

type Mode = 'home' | 'channel' | 'threads' | 'saved' | 'search';

const lastKey = (uid: string) => `folio.chat.last.${uid}`;
const AUTOSTART_ASKED = 'folio.chat.autostart-asked';

/** /chat로 들어오면 마지막으로 연 채널, 없으면 #일반, 그것도 없으면 첫 채널 */
export function defaultChannel(data: ChatData, last: number | null): number | null {
  // 참여 전 초대된 채널(me 없음)은 처음 화면으로 고르지 않는다
  const list = Object.values(data.channels).filter((c) => !c.archived_at && c.me);
  if (last && data.channels[last]?.me) return last;
  const general = list.find((c) => c.kind === 'public' && c.name === '일반');
  if (general) return general.id;
  const first = list.filter((c) => c.kind === 'public' || c.kind === 'private').sort((a, b) => a.id - b.id)[0] ?? list[0];
  return first?.id ?? null;
}

function readLast(uid: string | undefined): number | null {
  if (!uid) return null;
  try { return Number(localStorage.getItem(lastKey(uid))) || null; } catch { return null; }
}

/** 메신저를 처음 열 때 한 번 자동 실행 켜기를 권한다(설계 8.2) */
function AutostartHint() {
  const [show, setShow] = useState(false);
  const toast = useToast();
  useEffect(() => {
    let asked = true;
    try { asked = localStorage.getItem(AUTOSTART_ASKED) === '1'; } catch { /* 묻지 않는다 */ }
    if (asked) return;
    let gone = false;
    void getAutostart().then((on) => { if (!gone && on === false) setShow(true); });
    return () => { gone = true; };
  }, []);
  if (!show) return null;
  const done = () => {
    setShow(false);
    try { localStorage.setItem(AUTOSTART_ASKED, '1'); } catch { /* 이번 실행만 */ }
  };
  return <div className="banner info chat-autostart" role="status">
    앱을 완전히 끄면 메신저 알림이 오지 않습니다. Windows를 켤 때 Folio를 트레이로 시작할까요?
    <Button variant="primary" onClick={() => { void setAutostart(true).then(() => toast('Windows 시작 시 자동 실행을 켰습니다.')).catch((e) => toast(errorText(e), 'err')); done(); }}>켜기</Button>
    <Button onClick={done}>나중에</Button>
  </div>;
}

export function ChatPage({ mode }: { mode: Mode }) {
  const { profile, outdated, canEdit } = useAuth();
  const { enabled } = useMessengerEnabled();
  const ctl = useChatController();
  const data = useChatData();
  const params = useParams();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const uid = profile?.id;
  const channelId = mode === 'channel' ? Number(params.id) || null : null;
  const focusId = Number(sp.get('m')) || null;
  const threadId = Number(sp.get('t')) || null;

  useEffect(() => {
    if (uid && channelId && data.channels[channelId]?.me) {
      try { localStorage.setItem(lastKey(uid), String(channelId)); } catch { /* 기억하지 못해도 동작 */ }
    }
  }, [uid, channelId, data.channels]);

  if (!isTauri) return <div className="page"><h2>메신저</h2><p>메신저는 데스크톱 앱에서 씁니다.</p></div>;
  if (!enabled) return <div className="page"><h2>메신저</h2><p>이 워크스페이스에서는 메신저가 켜져 있지 않습니다. 관리자가 운영 화면에서 메신저 서버를 등록하면 쓸 수 있습니다.</p></div>;
  if (!ctl) return <div className="page"><p className="muted">메신저를 준비하는 중…</p></div>;

  const readOnly = outdated || data.status.state === 'too_old';
  // viewer는 채널을 만들지 못한다(설계 5.6). 서버가 최종 판단한다
  const canCreate = canEdit && !readOnly;
  const channel = channelId ? data.channels[channelId] : undefined;

  if (mode === 'home') {
    if (!data.synced) return <ChatShell ctl={ctl} data={data} uid={uid} canCreate={canCreate}><div className="chat-loading">연결하는 중…</div></ChatShell>;
    const id = defaultChannel(data, readLast(uid));
    if (id) return <Navigate to={`/chat/c/${id}`} replace />;
    return <ChatShell ctl={ctl} data={data} uid={uid} canCreate={canCreate}><div className="chat-empty">들어간 채널이 없습니다. 왼쪽 "채널 찾아보기"에서 참여하세요.</div></ChatShell>;
  }

  const openThread = (m: Message) => {
    const next = new URLSearchParams(sp);
    next.set('t', String(m.thread_root_id ?? m.id));
    setSp(next);
  };
  const closeThread = () => {
    const next = new URLSearchParams(sp);
    next.delete('t');
    setSp(next);
  };

  let center;
  if (mode === 'threads') center = <ThreadsView ctl={ctl} data={data} />;
  else if (mode === 'saved') center = <SavedView ctl={ctl} data={data} />;
  else if (mode === 'search') center = <SearchView ctl={ctl} data={data} />;
  else if (!channel) {
    center = <div className="chat-empty">{data.synced ? <>이 채널을 볼 수 없습니다. 들어가지 않은 채널이거나 없어진 채널입니다.
      <Button onClick={() => nav('/chat')}>메신저 처음으로</Button></> : '연결하는 중…'}</div>;
  } else if (!channel.me) {
    center = <InvitePrompt ctl={ctl} data={data} channel={channel} />;
  } else {
    center = channel.mode === 'forum'
      ? <ForumView key={channel.id} ctl={ctl} data={data} channel={channel} threadId={threadId} onOpenThread={openThread} readOnly={readOnly} />
      : channel.mode === 'voice'
        ? <VoiceChannel key={channel.id} ctl={ctl} data={data} channel={channel} uid={uid} focusId={focusId} threadId={threadId}
          onOpenThread={openThread} onCloseThread={closeThread} readOnly={readOnly} />
        : <Conversation key={channel.id} ctl={ctl} data={data} channel={channel} focusId={focusId} threadId={threadId}
          onOpenThread={openThread} readOnly={readOnly} />;
  }
  const side = threadId && mode === 'channel' && channel?.mode !== 'voice'
    ? <ThreadPanel key={threadId} ctl={ctl} data={data} rootId={threadId} channel={channel} onClose={closeThread} readOnly={readOnly} />
    : null;
  return <ChatShell ctl={ctl} data={data} uid={uid} canCreate={canCreate} side={side}>{center}</ChatShell>;
}

/** 참여 전 초대된 채널을 열었을 때: 참여해야 메시지가 보인다 */
function InvitePrompt({ ctl, data, channel }: { ctl: ChatController; data: ChatData; channel: ChannelView }) {
  const toast = useToast();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const name = channelTitle(channel, data.users, data.me?.id);
  const by = channel.invite?.invited_by ? data.users[channel.invite.invited_by]?.display_name : null;
  const act = async (f: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    try { await f(); after?.(); } catch (e) { toast(errorText(e), 'err'); } finally { setBusy(false); }
  };
  return <div className="chat-empty chat-invite-prompt">
    <p><strong>#{name}</strong>에 초대되었습니다{by ? ` (${by})` : ''}.</p>
    {channel.topic && <p className="muted">{channel.topic}</p>}
    <p className="muted small">참여하면 메시지를 보고 알림을 받습니다. 참여 전에는 알림이 오지 않습니다.</p>
    <div className="chat-invite-actions">
      <Button variant="primary" disabled={busy} onClick={() => void act(() => ctl.join(channel.id))}>참여</Button>
      <Button disabled={busy} onClick={() => void act(() => ctl.decline(channel.id), () => nav('/chat'))}>거절</Button>
    </div>
  </div>;
}

/** 메신저 안에서는 WebView 기본 메뉴(링크 열기·저장·복사, 기타 도구)를 띄우지 않는다(0.6.2).
 *  입력칸(붙여넣기)과 글자를 골라 둔 경우(복사)는 기본 메뉴를 그대로 둔다 */
export function suppressWebviewMenu(e: { target: EventTarget | null; preventDefault: () => void }): void {
  const el = e.target as Element | null;
  if (el?.closest?.('input, textarea, [contenteditable="true"], [contenteditable=""]')) return;
  const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
  if (sel && !sel.isCollapsed && sel.toString().trim()) return;
  e.preventDefault();
}

function ChatShell({ ctl, data, uid, canCreate, side, children }: { ctl: ChatController; data: ChatData; uid: string | undefined; canCreate: boolean; side?: React.ReactNode; children: React.ReactNode }) {
  return <div className={`chat-page${side ? ' chat-with-thread' : ''}`} onContextMenu={suppressWebviewMenu}>
    <ChannelPanel ctl={ctl} data={data} uid={uid} canCreate={canCreate} />
    <div className="chat-center">
      <AutostartHint />
      {data.notices.map((n, i) => <div key={i} className={`banner ${n.level === 'warn' ? 'warn' : 'info'}`} role="status">{n.text}</div>)}
      {children}
    </div>
    {side}
  </div>;
}

/** 검색 결과·스레드 목록 한 줄. 누르면 그 메시지(답글이면 스레드)로 간다 */
function HitRow({ m, data, channelName, extra }: { m: Message; data: ChatData; channelName: string; extra?: React.ReactNode }) {
  const to = m.thread_root_id ? `/chat/c/${m.channel_id}?m=${m.thread_root_id}&t=${m.thread_root_id}` : `/chat/c/${m.channel_id}?m=${m.id}`;
  return <NavLink to={to} className="chat-hit">
    <div className="chat-hit-head"><strong>{authorName(m, data.users)}</strong><span className="muted">{channelName}</span>
      <span className="muted small">{fmtDateTime(m.created_at)}</span>{extra}</div>
    <div className="chat-hit-body"><ChatText body={m.body} /></div>
  </NavLink>;
}

function nameOf(data: ChatData, channelId: number, fallback: string | null): string {
  const c = data.channels[channelId];
  if (c) return c.kind === 'dm' || c.kind === 'group_dm' ? channelTitle(c, data.users, data.me?.id) : `#${channelTitle(c, data.users, data.me?.id)}`;
  return fallback ? `#${fallback}` : 'DM';
}

type ThreadRow = { root: Message; unread_reply_count: number };

function ThreadsView({ ctl, data }: { ctl: ChatController; data: ChatData }) {
  const [rows, setRows] = useState<ThreadRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = (c?: string) => ctl.threads(c).then((r) => {
    setRows((prev) => [...(c ? prev ?? [] : []), ...r.threads]);
    setCursor(r.next_cursor);
  }).catch((e) => setErr(errorText(e)));
  useEffect(() => { void load(); }, [ctl]); // eslint-disable-line react-hooks/exhaustive-deps
  return <section className="chat-list-view" aria-label="스레드">
    <header className="chat-head"><h2>스레드</h2><span className="muted small">내가 쓰거나 답글을 달았거나 알림을 켠 스레드</span></header>
    <div className="chat-list-body">
      {err && <div className="banner err">{err}</div>}
      {!rows ? <div className="chat-loading">불러오는 중…</div> : !rows.length ? <div className="chat-empty">참여한 스레드가 없습니다.</div>
        : rows.map((t) => <HitRow key={t.root.id} m={{ ...t.root, thread_root_id: t.root.id }} data={data} channelName={nameOf(data, t.root.channel_id, null)}
          extra={<span className={t.unread_reply_count ? 'chat-ch-badge' : 'muted small'}>{t.unread_reply_count ? `새 답글 ${t.unread_reply_count}` : `답글 ${t.root.reply_count}`}</span>} />)}
      {cursor && <Button onClick={() => void load(cursor)}>더 보기</Button>}
    </div>
  </section>;
}

function SearchView({ ctl, data }: { ctl: ChatController; data: ChatData }) {
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '';
  const [text, setText] = useState(q);
  const [hits, setHits] = useState<{ message: Message; channel_name: string | null }[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = (c?: string) => {
    setErr(null);
    return ctl.search(q, undefined, c).then((r) => {
      setHits((prev) => [...(c ? prev ?? [] : []), ...r.hits]);
      setCursor(r.next_cursor);
    }).catch((e) => setErr(errorText(e)));
  };
  useEffect(() => { setText(q); if (q.trim()) { setHits(null); void run(); } else setHits(null); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = text.trim().slice(0, 200);
    if (v) setSp({ q: v });
  };
  return <section className="chat-list-view" aria-label="메시지 검색">
    <header className="chat-head"><h2>검색</h2>
      <form className="chat-search-form" onSubmit={submit} role="search">
        <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="메시지 검색" aria-label="검색어" maxLength={200} autoFocus />
        <Button type="submit" variant="primary">찾기</Button>
      </form>
    </header>
    <div className="chat-list-body">
      {err && <div className="banner err">{err}</div>}
      {!q ? <div className="chat-empty">들어간 채널의 메시지를 찾습니다.</div>
        : !hits ? <div className="chat-loading">찾는 중…</div>
        : !hits.length ? <div className="chat-empty">"{q}"에 맞는 메시지가 없습니다.</div>
        : hits.map((h) => <HitRow key={h.message.id} m={h.message} data={data} channelName={nameOf(data, h.message.channel_id, h.channel_name)} />)}
      {cursor && <Button onClick={() => void run(cursor)}>더 보기</Button>}
    </div>
  </section>;
}
