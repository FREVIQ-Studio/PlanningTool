// 기획서·이슈의 "언급된 대화": 그 코드를 인용한 메시지를 모아 보이고, 누르면 원문으로 간다.
// 세는 범위는 서버가 정한다(내가 참여한 채널만). DM은 켤 때만 넣는다.
// 메신저가 꺼져 있거나 서버가 이 기능을 모르면(404) 아무것도 보이지 않는다.
import { useState } from 'react';
import { Link } from 'react-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { MessagesSquare } from 'lucide-react';
import { Button, Card } from '../components/ui/index';
import { fmtDateTime } from '../lib/format';
import { useChatController, useChatData } from './ChatProvider';
import { authorName } from './MessageRow';
import { channelTitle, type ChatData } from './store';
import { chat, errorText, isChatError } from './transport';
import { messagePath, quotedLine, refCode, type RefTarget } from './mentioned';
import '../styles/chat/mentioned.css';

const PAGE = 5;

function where(data: ChatData, channelId: number, name: string | null): string {
  const c = data.channels[channelId];
  if (!c) return name ? `#${name}` : 'DM';
  const title = channelTitle(c, data.users, data.me?.id);
  return c.kind === 'dm' || c.kind === 'group_dm' ? `DM · ${title}` : `#${title}`;
}

export function MentionedChats({ target, frame = 'card' }: { target: RefTarget; frame?: 'card' | 'section' }) {
  const ctl = useChatController();
  const data = useChatData();
  const [dm, setDm] = useState(false);
  const [onlyVersion, setOnlyVersion] = useState(false);
  const version = onlyVersion ? target.version : undefined;
  const code = refCode(target);
  const q = useInfiniteQuery({
    queryKey: ['chat-refs', data.me?.id, code, version ?? 0, dm],
    enabled: !!ctl && data.synced,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => chat.request('refMessages', {
      query: { kind: target.kind, target: String(target.id), version, include_dm: String(dm), cursor: pageParam, limit: PAGE } as never,
    }),
    getNextPageParam: (p) => p.next_cursor ?? undefined,
    retry: false,
    staleTime: 10_000,
  });
  if (!ctl || !data.synced) return null;
  if (isChatError(q.error) && q.error.code === 'PT404') return null;

  const hits = q.data?.pages.flatMap((p) => p.hits) ?? [];
  const total = q.data?.pages[0]?.total ?? 0;
  const body = <>
    <div className="chat-refs-head">
      {frame === 'card' ? <h2>언급된 대화</h2> : <h3 className="row gap"><MessagesSquare size={15} /> 언급된 대화</h3>}
      {q.data && <span className="muted small" aria-label={`${total}개`}>{total}</span>}
      <span className="chat-refs-filters">
        {target.version !== undefined && <button type="button" className="chat-refs-toggle" aria-pressed={onlyVersion} onClick={() => setOnlyVersion((v) => !v)}
          title={`v${target.version}을 짚어 인용한 메시지만 봅니다`}>v{target.version}만</button>}
        <button type="button" className="chat-refs-toggle" aria-pressed={dm} onClick={() => setDm((v) => !v)}
          title="내 DM에서 인용한 메시지도 봅니다(나에게만 보입니다)">DM 포함</button>
      </span>
    </div>
    {q.error ? <p className="muted small" role="status">대화를 불러오지 못했습니다. {errorText(q.error)} <button type="button" className="v055-text-btn" onClick={() => void q.refetch()}>다시 시도</button></p>
      : !q.data ? <p className="muted small">불러오는 중…</p>
      : !hits.length ? <p className="muted small">내가 참여한 채널에서 {onlyVersion ? `${code}@v${target.version}` : code}을(를) 인용한 메시지가 없습니다.</p>
      : <ul className="chat-refs">{hits.map((h) => <li key={h.message.id}>
        <Link to={messagePath(h.message, data.channels[h.message.channel_id]?.mode === 'forum')} title="메신저에서 원문 보기">
          <span className="chat-refs-meta">
            <strong>{authorName(h.message, data.users)}</strong>
            <span>{where(data, h.message.channel_id, h.channel_name)}{h.message.thread_root_id ? ' · 스레드' : ''}</span>
            {h.versions.length > 0 && <span>{h.versions.map((v) => `v${v}`).join(', ')}</span>}
            <time dateTime={h.message.created_at}>{fmtDateTime(h.message.created_at)}</time>
          </span>
          <span className="chat-refs-text">{h.message.title && <b>{h.message.title} </b>}{quotedLine(h.message.body, code)}</span>
        </Link>
      </li>)}</ul>}
    {q.hasNextPage && <Button disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>더 보기 ({total - hits.length})</Button>}
  </>;
  return frame === 'card' ? <Card className="chat-refs-box">{body}</Card> : <div className="b-issue-section chat-refs-box">{body}</div>;
}
