// 가운데 대화와 오른쪽 스레드 패널 (설계 9.1).
// - 목록은 가상 스크롤. 위로 올리면 과거를 더 읽고, ?m=<메시지>면 그 자리로 이동한다.
// - 맨 아래를 보고 있고 창이 앞에 있으면 읽음 처리한다(설계 6.3). 처음 열 때 안 읽은 위치에 "새 메시지" 줄을 보인다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Archive, BellOff, Bell, Hash, Lock, LogOut, MessageSquareText, Search, Star, Users, X } from 'lucide-react';
import { useAsk, useToast } from '../components/ui';
import { IconButton } from '../components/ui/index';
import type { Mentionable } from '../v3/Mention';
import type { ChannelView, Message } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, typingUsers, type ChatData, type Pending } from './store';
import { DayDivider, MessageRow, needsDayDivider } from './MessageRow';
import { PinsButton } from './PinSave';
import { ChatComposer } from './ChatComposer';
import { canThreadNotify } from './threadNotify';
import { ThreadNotifyButton } from './ThreadNotifyButton';
import { ChatText } from './ChatText';
import { VirtualList } from './VirtualList';
import { CallBanner, CallButton, CallRecord, CallScreens, isCallRecord } from './CallParts';
import { DmHeadStatus } from './StatusView';
import { useFocusReply } from './mentioned';
import { errorText } from './transport';
import { searchPath } from './SearchView';

export function useMembers(data: ChatData): Mentionable[] {
  return useMemo(() => Object.values(data.users).filter((u) => !u.deleted && u.status === 'active' && u.id !== data.me?.id)
    .map((u) => ({ id: u.id, display_name: u.display_name, is_ai: u.is_ai })), [data.users, data.me?.id]);
}

function TypingLine({ data, channelId }: { data: ChatData; channelId: number }) {
  const [, tick] = useState(0);
  const who = typingUsers(data, channelId);
  useEffect(() => {
    if (!who.length) return;
    const t = setTimeout(() => tick((n) => n + 1), 2000);
    return () => clearTimeout(t);
  });
  if (!who.length) return <div className="chat-typing" aria-live="polite" />;
  const names = who.map((u) => data.users[u]?.display_name ?? '누군가');
  return <div className="chat-typing" aria-live="polite">{names.length > 2 ? `${names.length}명이` : `${names.join(', ')}님이`} 입력 중…</div>;
}

function PendingRow({ p, ctl }: { p: Pending; ctl: ChatController }) {
  return <div className={`chat-msg chat-msg-pending chat-pending-${p.state}`}>
    <div className="chat-msg-gutter" />
    <div className="chat-msg-main">
      <div className="chat-msg-body"><ChatText body={p.body} /></div>
      {p.files.length > 0 && <div className="muted small">첨부 {p.files.length}개</div>}
      <div className="chat-pending-state">
        {p.state === 'sending' ? '보내는 중…' : <>
          <span>{p.error ?? '보내지 못했습니다.'}</span>
          <button type="button" className="v055-text-btn" onClick={() => void ctl.retry(p.requestId)}>다시 보내기</button>
          <button type="button" className="v055-text-btn" onClick={() => ctl.discard(p.requestId)}>지우기</button>
        </>}
      </div>
    </div>
  </div>;
}

type Row = { kind: 'msg'; m: Message; prev?: Message } | { kind: 'pending'; p: Pending } | { kind: 'top'; more: boolean };

export function Conversation({ ctl, data, channel, focusId, threadId, onOpenThread, readOnly, onClosePanel }: {
  ctl: ChatController;
  data: ChatData;
  channel: ChannelView;
  focusId: number | null;
  threadId: number | null;
  onOpenThread: (m: Message) => void;
  readOnly: boolean;
  /** 음성 채널 옆 패널로 그릴 때: 머리를 줄이고 닫기 단추를 둔다 */
  onClosePanel?: () => void;
}) {
  const toast = useToast();
  const ask = useAsk();
  const nav = useNavigate();
  const list = data.messages[channel.id];
  const members = useMembers(data);
  const [atBottom, setAtBottom] = useState(true);
  // "최근 메시지로"를 누르면 목록을 새로 그려 맨 아래에서 시작한다
  const [jump, setJump] = useState(0);
  const loading = useRef(false);
  // 처음 열 때의 읽음 위치(새 메시지 줄)
  const [unreadFrom, setUnreadFrom] = useState<number | null>(null);
  const title = channelTitle(channel, data.users, data.me?.id);
  const isDm = channel.kind === 'dm' || channel.kind === 'group_dm';

  useEffect(() => {
    ctl.setOpen(channel.id, threadId);
    return () => ctl.setOpen(null, null);
  }, [ctl, channel.id, threadId]);

  useEffect(() => {
    setUnreadFrom(channel.me && channel.me.unread_count > 0 ? channel.me.last_read_seq : null);
    const go = focusId ? ctl.locate(focusId).then(() => {}) : list ? Promise.resolve() : ctl.loadLatest(channel.id);
    go.catch((e) => toast(errorText(e), 'err'));
    // 채널·이동 대상이 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id, focusId]);

  // 맨 아래이고 창이 앞에 있으면 읽음(서버가 수를 돌려준다)
  const lastSeq = list?.items[list.items.length - 1]?.seq ?? 0;
  useEffect(() => {
    if (!atBottom || !list || list.hasMoreAfter || !channel.me || document.hidden) return;
    if (lastSeq <= channel.me.last_read_seq && channel.me.unread_count === 0) return;
    const t = setTimeout(() => { void ctl.markRead(channel.id, lastSeq || undefined).catch(() => {}); }, 400);
    return () => clearTimeout(t);
  }, [atBottom, lastSeq, list, channel.id, channel.me, ctl]);

  const more = useCallback((dir: 'before' | 'after') => {
    if (loading.current || !list) return;
    if (dir === 'before' ? !list.hasMoreBefore : !list.hasMoreAfter) return;
    loading.current = true;
    (dir === 'before' ? ctl.loadBefore(channel.id) : ctl.loadAfter(channel.id))
      .catch((e) => toast(errorText(e), 'err')).finally(() => { loading.current = false; });
  }, [ctl, channel.id, list, toast]);

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [{ kind: 'top', more: !!list?.hasMoreBefore }];
    const items = list?.items ?? [];
    items.forEach((m, i) => out.push({ kind: 'msg', m, prev: items[i - 1] }));
    if (!list?.hasMoreAfter) for (const p of data.pending) if (p.channelId === channel.id && p.threadRootId === null) out.push({ kind: 'pending', p });
    return out;
  }, [list, data.pending, channel.id]);

  const firstUnreadId = useMemo(() => {
    if (unreadFrom === null) return null;
    return list?.items.find((m) => (m.seq ?? 0) > unreadFrom && m.user_id !== data.me?.id)?.id ?? null;
  }, [unreadFrom, list, data.me?.id]);

  const toggle = async (k: 'starred' | 'muted') => {
    if (!channel.me) return;
    try { await ctl.setChannelPrefs(channel.id, { [k]: !channel.me[k] }); } catch (e) { toast(errorText(e), 'err'); }
  };
  const leave = async () => {
    if (!await ask({ title: '채널 나가기', message: `#${title}에서 나갈까요?${channel.kind === 'private' ? ' 비공개 채널은 다시 초대받아야 들어올 수 있습니다.' : ''}`, confirm: '나가기' })) return;
    try { await ctl.leave(channel.id); } catch (e) { toast(errorText(e), 'err'); }
  };

  const archived = !!channel.archived_at;
  const disabled = archived ? '보관된 채널입니다. 읽기만 할 수 있습니다.' : readOnly ? '앱 버전이 낮아 읽기만 할 수 있습니다. 앱을 업데이트하세요.' : null;

  return <section className="chat-conv" aria-label={`${title} 대화`}>
    {onClosePanel ? <header className="chat-conv-head">
      <h2><MessageSquareText size={16} /><span>채팅</span></h2>
      <div className="chat-conv-tools">
        <PinsButton ctl={ctl} data={data} channel={channel} />
        <IconButton label="이 채널에서 검색" onClick={() => nav(searchPath(channel.id))}><Search size={16} /></IconButton>
        {channel.me && <IconButton label={channel.me.muted ? '알림 켜기' : '음소거'} aria-pressed={channel.me.muted} onClick={() => void toggle('muted')}>
          {channel.me.muted ? <BellOff size={16} /> : <Bell size={16} />}</IconButton>}
        <IconButton label="채팅 닫기" onClick={onClosePanel}><X size={16} /></IconButton>
      </div>
    </header> : <header className="chat-conv-head">
      <h2>{isDm ? <Users size={16} /> : channel.kind === 'private' ? <Lock size={16} /> : <Hash size={16} />}<span>{title}</span></h2>
      <DmHeadStatus data={data} channel={channel} />
      {channel.topic && <span className="chat-topic" title={channel.topic}>{channel.topic}</span>}
      <div className="chat-conv-tools">
        <CallButton ctl={ctl} channel={channel} />
        {archived && <span className="chat-pill"><Archive size={13} /> 보관됨</span>}
        <PinsButton ctl={ctl} data={data} channel={channel} />
        <span className="chat-pill" title="구성원 수"><Users size={13} /> {channel.member_count}</span>
        <IconButton label={isDm ? '이 대화에서 검색' : '이 채널에서 검색'} onClick={() => nav(searchPath(channel.id))}><Search size={16} /></IconButton>
        {channel.me && <IconButton label={channel.me.starred ? '즐겨찾기 빼기' : '즐겨찾기'} aria-pressed={channel.me.starred} onClick={() => void toggle('starred')}>
          <Star size={16} fill={channel.me.starred ? 'currentColor' : 'none'} /></IconButton>}
        {channel.me && <IconButton label={channel.me.muted ? '알림 켜기' : '음소거'} aria-pressed={channel.me.muted} onClick={() => void toggle('muted')}>
          {channel.me.muted ? <BellOff size={16} /> : <Bell size={16} />}</IconButton>}
        {!isDm && !channel.is_default && <IconButton label="채널 나가기" onClick={() => void leave()}><LogOut size={16} /></IconButton>}
      </div>
    </header>}
    <CallBanner ctl={ctl} channel={channel} users={data.users} />
    <CallScreens ctl={ctl} channel={channel} users={data.users} />
    {!list ? <div className="chat-loading">불러오는 중…</div>
      : <VirtualList key={`${channel.id}:${focusId ?? ''}:${jump}`} items={rows} startAtBottom={!focusId || jump > 0} label={`${title} 메시지`}
        itemKey={(r) => (r.kind === 'msg' ? `m${r.m.id}` : r.kind === 'pending' ? `p${r.p.requestId}` : 'top')}
        scrollToKey={jump > 0 ? null : focusId ? `m${focusId}` : firstUnreadId ? `m${firstUnreadId}` : null}
        onNearTop={() => more('before')} onNearBottom={() => more('after')} onAtBottomChange={setAtBottom}
        render={(r) => {
          if (r.kind === 'top') return <div className="chat-list-top">{r.more ? '이전 메시지를 불러오는 중…' : <><strong>{isDm ? title : `#${title}`}</strong>의 처음입니다.</>}</div>;
          if (r.kind === 'pending') return <PendingRow p={r.p} ctl={ctl} />;
          return <>
            {needsDayDivider(r.prev, r.m) && <DayDivider iso={r.m.created_at} />}
            {isCallRecord(r.m) ? <CallRecord m={r.m} me={data.me?.id} />
              : <MessageRow m={r.m} prev={needsDayDivider(r.prev, r.m) || (r.prev && isCallRecord(r.prev)) ? undefined : r.prev} ctl={ctl} users={data.users} me={data.me?.id}
                members={members} online={data.online} highlight={r.m.id === focusId} unreadMark={r.m.id === firstUnreadId} onOpenThread={onOpenThread} />}
          </>;
        }} />}
    {!atBottom && list && <button type="button" className="chat-jump" onClick={() => { void ctl.loadLatest(channel.id).then(() => { setJump((n) => n + 1); setAtBottom(true); }); }}>최근 메시지로</button>}
    <TypingLine data={data} channelId={channel.id} />
    <ChatComposer ctl={ctl} channelId={channel.id} threadRootId={null} members={members} disabled={disabled}
      label={`${title}에 메시지`} placeholder={isDm ? `${title}님에게 메시지` : `#${title}에 메시지 보내기`} />
  </section>;
}

export function ThreadPanel({ ctl, data, rootId, channel, onClose, readOnly }: {
  ctl: ChatController; data: ChatData; rootId: number; channel: ChannelView | undefined; onClose: () => void; readOnly: boolean;
}) {
  const toast = useToast();
  const t = data.threads[rootId];
  const members = useMembers(data);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { void ctl.loadReplies(rootId).catch((e) => toast(errorText(e), 'err')); }, [ctl, rootId, toast]);
  const last = t?.replies[t.replies.length - 1]?.id;
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
    if (last) void ctl.markThreadRead(rootId, last).catch(() => {});
  }, [last, ctl, rootId]);
  const focusReply = useFocusReply(ctl, rootId, t);
  const pending = data.pending.filter((p) => p.threadRootId === rootId);
  const isPost = channel?.mode === 'forum';
  const noun = isPost ? '댓글' : '답글';
  const disabled = channel?.archived_at ? '보관된 채널입니다.' : readOnly ? '앱 버전이 낮아 읽기만 할 수 있습니다.' : t?.root?.deleted_at ? '삭제된 메시지에는 답글을 달 수 없습니다.' : null;
  return <aside className="chat-thread" aria-label="스레드">
    <header className="chat-thread-head"><strong className="chat-thread-title">{t?.root?.title ?? '스레드'}</strong>{channel && <span className="muted">#{channelTitle(channel, data.users, data.me?.id)}</span>}
      {canThreadNotify(ctl, t?.root ?? undefined) && <ThreadNotifyButton ctl={ctl} root={t!.root!} />}
      <IconButton label="스레드 닫기" onClick={onClose}><X size={16} /></IconButton></header>
    <div className="chat-thread-body">
      {!t?.root ? <div className="chat-loading">불러오는 중…</div> : <>
        <MessageRow m={t.root} ctl={ctl} users={data.users} me={data.me?.id} members={members} online={data.online} inThread />
        <div className="chat-thread-count">{t.replies.length ? `${noun} ${t.root.reply_count}개` : `아직 ${noun}이 없습니다.`}</div>
        {t.replies.map((m, i) => <MessageRow key={m.id} m={m} prev={t.replies[i - 1]} ctl={ctl} users={data.users} me={data.me?.id} members={members} online={data.online} inThread highlight={m.id === focusReply} />)}
        {t.hasMore && <button type="button" className="v055-text-btn" onClick={() => void ctl.loadReplies(rootId, true)}>답글 더 보기</button>}
        {pending.map((p) => <PendingRow key={p.requestId} p={p} ctl={ctl} />)}
      </>}
      <div ref={end} />
    </div>
    {channel && <ChatComposer ctl={ctl} channelId={channel.id} threadRootId={rootId} members={members} disabled={disabled} label={isPost ? '댓글' : '스레드 답글'} placeholder={isPost ? '댓글 달기' : '답글 달기'} />}
  </aside>;
}
