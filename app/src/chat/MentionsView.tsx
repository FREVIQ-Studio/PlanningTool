// 멘션함: 나를 부른 메시지를 최신순으로 모아 본다(서버 GET /v1/inbox).
// 기본은 채널의 멘션(@나·@채널·@여기). 스레드 답글과 DM은 고르면 함께 보인다.
// 서버는 종류로 거르지 않으므로, 고른 종류가 한 화면쯤 모일 때까지 몇 쪽 이어 읽는다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink } from 'react-router';
import { Button } from '../components/ui/index';
import { fmtDateTime } from '../lib/format';
import type { ChatController } from './controller';
import { nameOf } from './HitRow';
import type { NotificationItem } from './protocol';
import type { ChatData } from './store';
import { errorText } from './transport';
import '../styles/chat/find.css';

const ROWS = 20;
const PAGES = 5;
const KIND: Record<NotificationItem['kind'], string> = { mention: '멘션', thread_reply: '스레드 답글', dm: 'DM', channel_all: '' };

const pathOf = (i: NotificationItem) => `/chat/c/${i.channel_id}?m=${i.thread_root_id ?? i.message_id}${i.thread_root_id ? `&t=${i.thread_root_id}` : ''}`;

/** 새로 온 알림을 읽어 둔 목록과 합친다. 같은 메시지는 한 번, 최신이 위 */
export function mergeInbox(loaded: NotificationItem[], live: NotificationItem[], want: (i: NotificationItem) => boolean): NotificationItem[] {
  const byId = new Map<number, NotificationItem>();
  for (const i of [...loaded, ...live]) if (want(i)) byId.set(i.message_id, i);
  return [...byId.values()].sort((a, b) => b.message_id - a.message_id);
}

export function MentionsView({ ctl, data }: { ctl: ChatController; data: ChatData }) {
  const [replies, setReplies] = useState(false);
  const [dm, setDm] = useState(false);
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const job = useRef(0);
  const want = (i: NotificationItem) => i.kind === 'mention' || (replies && i.kind === 'thread_reply') || (dm && i.kind === 'dm');

  const load = async (from: string | null) => {
    const mine = ++job.current;
    setErr(null);
    setBusy(true);
    let c = from;
    const got: NotificationItem[] = [];
    try {
      for (let n = 0; n < PAGES; n++) {
        const r = await ctl.inbox(c ?? undefined, dm);
        if (job.current !== mine) return;
        got.push(...r.items);
        c = r.next_cursor;
        if (!c || got.filter(want).length >= ROWS) break;
      }
      setItems((prev) => [...(from ? prev ?? [] : []), ...got]);
      setCursor(c);
    } catch (e) { if (job.current === mine) setErr(errorText(e)); } finally { if (job.current === mine) setBusy(false); }
  };
  useEffect(() => {
    setItems(null);
    setCursor(null);
    void load(null);
    return () => { job.current++; };
  }, [ctl, dm, replies]); // eslint-disable-line react-hooks/exhaustive-deps

  // 보는 동안 온 것. 읽어 둔 가장 오래된 것보다 앞의 빈틈은 만들지 않는다
  const rows = useMemo(() => {
    if (!items) return null;
    const oldest = cursor ? items[items.length - 1]?.message_id ?? 0 : 0;
    return mergeInbox(items, data.inbox.filter((i) => i.message_id >= oldest && data.channels[i.channel_id]?.me), want);
  }, [items, cursor, data.inbox, data.channels, replies, dm]); // eslint-disable-line react-hooks/exhaustive-deps

  return <section className="chat-list-view" aria-label="멘션함">
    <header className="chat-head"><h2>멘션함</h2><span className="muted small">나를 부른 메시지</span>
      <div className="chat-find-scope" role="group" aria-label="함께 볼 것">
        <label><input type="checkbox" checked={replies} onChange={(e) => setReplies(e.target.checked)} /> 스레드 답글</label>
        <label><input type="checkbox" checked={dm} onChange={(e) => setDm(e.target.checked)} /> DM</label>
      </div>
    </header>
    <div className="chat-list-body">
      {err && <div className="banner err" role="alert">{err}<Button onClick={() => void load(items ? cursor : null)}>다시 시도</Button></div>}
      {!rows ? !err && <div className="chat-loading">불러오는 중…</div>
        : !rows.length ? <div className="chat-empty">{cursor ? '최근 알림에는 나를 부른 메시지가 없습니다.' : '나를 부른 메시지가 없습니다.'}</div>
        : rows.map((i) => <NavLink key={i.message_id} to={pathOf(i)} className="chat-hit">
          <div className="chat-hit-head"><strong>{i.author_name || '알 수 없는 사용자'}</strong>{i.author_is_ai && <span className="chat-ai-badge">AI</span>}
            <span className="muted">{nameOf(data, i.channel_id, i.channel_name)}</span>
            <span className="muted small">{fmtDateTime(i.created_at)}</span><span className="muted small">{KIND[i.kind]}</span></div>
          <div className="chat-hit-body">{i.preview || '(첨부)'}</div>
        </NavLink>)}
      {cursor && rows && <Button disabled={busy} onClick={() => void load(cursor)}>더 보기</Button>}
    </div>
  </section>;
}
