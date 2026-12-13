// 포스트형 채널 (selfhost-voice-design 5.2): 디스코드 포럼처럼 글 카드 목록과 "새 글".
// - 글 = 제목 있는 최상위 메시지, 댓글 = 그 스레드 답글. 글을 누르면 오른쪽 스레드 패널에서 댓글을 단다.
// - 카드는 최근 활동순(마지막 댓글 시각, 없으면 쓴 시각).
// - 입력 규칙은 메신저와 같다(Enter=보내기, Shift+Enter=줄바꿈). 제목 칸의 Enter는 본문으로 넘어간다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { LayoutList, MessageSquare, Plus, Search, X } from 'lucide-react';
import { useToast } from '../components/ui';
import { Button, IconButton } from '../components/ui/index';
import type { ChannelView, FileMeta, Message } from './protocol';
import { LIMITS } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, type ChatData } from './store';
import { ChatComposer } from './ChatComposer';
import { isInlineImage } from './MessageParts';
import { useMembers } from './Conversation';
import { PinsButton } from './PinSave';
import { chat, errorText } from './transport';
import { fmtDateTime } from '../lib/format';
import { searchPath } from './SearchView';

/** 본문 첫 줄(멘션 저장 형식 @[이름](id)은 @이름으로) */
export function excerpt(body: string, max = 120): string {
  const line = body.replace(/@\[([^\]]+)\]\([^)]*\)/g, '@$1').replace(/#\[([^\]]+)\]\([^)]*\)/g, '#$1').split('\n').find((l) => l.trim()) ?? '';
  const t = line.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 최근 활동순: 마지막 댓글 시각, 없으면 쓴 시각. 같으면 나중 글이 위 */
export function sortPosts(items: Message[]): Message[] {
  const at = (m: Message) => Date.parse(m.last_reply_at ?? m.created_at);
  return items.filter((m) => m.thread_root_id == null && !m.deleted_at && m.kind === 'user').sort((a, b) => at(b) - at(a) || b.id - a.id);
}

function Thumb({ f }: { f: FileMeta }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    chat.image(f.id, f.sha256).then((bytes) => {
      if (!live) return;
      made = URL.createObjectURL(new Blob([bytes as BlobPart], { type: f.content_type }));
      setUrl(made);
    }).catch(() => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [f.id, f.sha256, f.content_type]);
  return <span className="chat-post-thumb">{url ? <img src={url} alt="" /> : null}</span>;
}

function PostCard({ m, data, active, onOpen }: { m: Message; data: ChatData; active: boolean; onOpen: () => void }) {
  const img = m.files.find(isInlineImage);
  const author = m.user_id ? data.users[m.user_id]?.display_name ?? '알 수 없음' : '시스템';
  return <li>
    <button type="button" className={`chat-post${active ? ' active' : ''}`} onClick={onOpen} aria-label={`${m.title ?? '제목 없음'} 글 열기`}>
      <span className="chat-post-main">
        <strong className="chat-post-title">{m.title ?? excerpt(m.body, 60) ?? '제목 없음'}</strong>
        {m.body && <span className="chat-post-excerpt">{excerpt(m.body)}</span>}
        <span className="chat-post-meta">
          <span>{author}</span>
          <span aria-label={`댓글 ${m.reply_count}개`}><MessageSquare size={12} /> {m.reply_count}</span>
          <time dateTime={m.last_reply_at ?? m.created_at}>{fmtDateTime(m.last_reply_at ?? m.created_at)}</time>
        </span>
      </span>
      {img && <Thumb f={img} />}
    </button>
  </li>;
}

export function ForumView({ ctl, data, channel, threadId, onOpenThread, readOnly }: {
  ctl: ChatController;
  data: ChatData;
  channel: ChannelView;
  threadId: number | null;
  onOpenThread: (m: Message) => void;
  readOnly: boolean;
}) {
  const toast = useToast();
  const nav = useNavigate();
  const list = data.messages[channel.id];
  const members = useMembers(data);
  const [writing, setWriting] = useState(false);
  const [title, setTitle] = useState('');
  const form = useRef<HTMLDivElement>(null);
  const name = channelTitle(channel, data.users, data.me?.id);

  useEffect(() => {
    ctl.setOpen(channel.id, threadId);
    return () => ctl.setOpen(null, null);
  }, [ctl, channel.id, threadId]);
  useEffect(() => {
    if (!list) void ctl.loadLatest(channel.id).catch((e) => toast(errorText(e), 'err'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id]);

  // 목록을 열어 두면 새 글까지 읽은 것으로
  const lastSeq = list?.items[list.items.length - 1]?.seq ?? 0;
  useEffect(() => {
    if (!list || list.hasMoreAfter || !channel.me || document.hidden) return;
    if (lastSeq <= channel.me.last_read_seq && channel.me.unread_count === 0) return;
    const t = setTimeout(() => { void ctl.markRead(channel.id, lastSeq || undefined).catch(() => {}); }, 400);
    return () => clearTimeout(t);
  }, [lastSeq, list, channel.id, channel.me, ctl]);

  const posts = useMemo(() => sortPosts(list?.items ?? []), [list]);
  const pending = data.pending.filter((p) => p.channelId === channel.id && p.threadRootId === null);
  const archived = !!channel.archived_at;
  const disabled = archived ? '보관된 채널입니다. 읽기만 할 수 있습니다.' : readOnly ? '앱 버전이 낮아 읽기만 할 수 있습니다. 앱을 업데이트하세요.' : null;

  const focusBody = () => form.current?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus();

  return <section className="chat-conv chat-forum" aria-label={`${name} 글 목록`}>
    <header className="chat-conv-head">
      <h2><LayoutList size={16} /><span>{name}</span></h2>
      {channel.topic && <span className="chat-topic" title={channel.topic}>{channel.topic}</span>}
      <div className="chat-conv-tools">
        <PinsButton ctl={ctl} data={data} channel={channel} />
        <IconButton label="이 채널에서 검색" onClick={() => nav(searchPath(channel.id))}><Search size={16} /></IconButton>
        {!disabled && !writing && <Button variant="primary" onClick={() => setWriting(true)}><Plus size={14} /> 새 글</Button>}
      </div>
    </header>
    {writing && !disabled && <div className="chat-forum-new" ref={form}>
      <div className="chat-forum-new-head">
        <input className="chat-input chat-forum-title" placeholder="제목" aria-label="글 제목" maxLength={LIMITS.postTitleMax} autoFocus value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); focusBody(); } }} />
        <IconButton label="새 글 닫기" onClick={() => setWriting(false)}><X size={16} /></IconButton>
      </div>
      <ChatComposer ctl={ctl} channelId={channel.id} threadRootId={null} members={members} label={`${name}에 새 글 본문`}
        placeholder="본문 (Enter: 올리기, Shift+Enter: 줄바꿈)" postTitle={title} onSent={() => { setTitle(''); setWriting(false); }} />
    </div>}
    {disabled && <div className="chat-composer-off" role="status">{disabled}</div>}
    <div className="chat-forum-list">
      {pending.length > 0 && <ul className="chat-posts" aria-label="올리는 중인 글">
        {pending.map((p) => <li key={p.requestId} className={`chat-post chat-pending-${p.state}`}>
          <span className="chat-post-main"><strong className="chat-post-title">{p.title}</strong>
            <span className="chat-post-meta">{p.state === 'sending' ? '올리는 중…' : <>
              <span>{p.error ?? '올리지 못했습니다.'}</span>
              <button type="button" className="v055-text-btn" onClick={() => void ctl.retry(p.requestId)}>다시 올리기</button>
              <button type="button" className="v055-text-btn" onClick={() => ctl.discard(p.requestId)}>지우기</button>
            </>}</span></span>
        </li>)}
      </ul>}
      {!list ? <div className="chat-loading">불러오는 중…</div>
        : !posts.length && !pending.length ? <p className="chat-forum-empty muted">아직 글이 없습니다.{!disabled && ' 위의 "새 글"로 첫 글을 올려 보세요.'}</p>
        : <ul className="chat-posts">{posts.map((m) => <PostCard key={m.id} m={m} data={data} active={m.id === threadId} onOpen={() => onOpenThread(m)} />)}</ul>}
      {list?.hasMoreBefore && <button type="button" className="v055-text-btn chat-forum-more" onClick={() => void ctl.loadBefore(channel.id).catch((e) => toast(errorText(e), 'err'))}>이전 글 더 보기</button>}
    </div>
  </section>;
}
