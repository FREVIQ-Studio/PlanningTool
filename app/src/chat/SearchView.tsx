// 메시지 검색. /chat/search?q=<검색어>&in=<채널>&dm=1
// - in이 있으면 그 채널 안에서만 찾고, 한 번 눌러 전체로 넓힌다.
// - DM은 고른 때만 함께 찾는다(화면을 공유하다 DM이 뜨지 않게). 고른 값은 이 PC에 기억한다.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { NavLink, useSearchParams } from 'react-router';
import { X } from 'lucide-react';
import { Button } from '../components/ui/index';
import type { ChatController } from './controller';
import { HitRow, nameOf } from './HitRow';
import type { Message } from './protocol';
import type { ChatData } from './store';
import { errorText } from './transport';
import '../styles/chat/find.css';

const DM_KEY = 'folio.chat.search-dm';
const readDm = () => { try { return localStorage.getItem(DM_KEY) === '1'; } catch { return false; } };

export const searchPath = (channelId: number): string => `/chat/search?in=${channelId}`;

export function SearchView({ ctl, data }: { ctl: ChatController; data: ChatData }) {
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '';
  const channelId = Number(sp.get('in')) || null;
  const [dm, setDm] = useState(readDm);
  const [text, setText] = useState(q);
  const [hits, setHits] = useState<{ message: Message; channel_name: string | null }[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 검색어나 범위를 바꾼 뒤 늦게 온 앞 결과는 버린다
  const job = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const scopeKind = channelId ? data.channels[channelId]?.kind : undefined;
  const scopeDm = scopeKind === 'dm' || scopeKind === 'group_dm';
  const includeDm = scopeDm || (!channelId && dm);

  const run = async (c?: string) => {
    const mine = ++job.current;
    setErr(null);
    setBusy(true);
    try {
      const r = await ctl.search(q, channelId ?? undefined, c, includeDm);
      if (job.current !== mine) return;
      setHits((prev) => [...(c ? prev ?? [] : []), ...r.hits]);
      setCursor(r.next_cursor);
    } catch (e) { if (job.current === mine) setErr(errorText(e)); } finally { if (job.current === mine) setBusy(false); }
  };
  useEffect(() => {
    setText(q);
    setHits(null);
    setCursor(null);
    if (q.trim()) void run(); else { job.current++; setErr(null); setBusy(false); }
    return () => { job.current++; };
  }, [ctl, q, channelId, includeDm]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (next: { q?: string; in?: number | null }) => {
    const p = new URLSearchParams();
    const nq = next.q ?? q;
    const nin = next.in === undefined ? channelId : next.in;
    if (nq) p.set('q', nq);
    if (nin) p.set('in', String(nin));
    setSp(p);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = text.trim().slice(0, 200);
    if (v && v === q) void run(); else if (v) go({ q: v });
  };
  // 범위를 넓히면 입력칸에 적어 둔 말로 바로 다시 찾는다
  const widen = () => { go({ q: text.trim().slice(0, 200), in: null }); input.current?.focus(); };
  const scope = channelId ? nameOf(data, channelId, null) : null;

  return <section className="chat-list-view" aria-label="메시지 검색">
    <header className="chat-head"><h2>검색</h2>
      <form className="chat-search-form" onSubmit={submit} role="search">
        <input ref={input} type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={scope ? `${scope}에서 검색` : '메시지 검색'} aria-label="검색어" maxLength={200} autoFocus />
        <Button type="submit" variant="primary">찾기</Button>
      </form>
      <div className="chat-find-scope" role="group" aria-label="검색 범위">
        {scope && channelId ? <>
          <span className="chat-find-chip"><NavLink to={`/chat/c/${channelId}`} title="채널로 돌아가기">{scope}</NavLink>
            <button type="button" aria-label={`${scope} 범위 빼기`} title="범위 빼기" onClick={widen}><X size={13} /></button></span>
          <Button onClick={widen}>전체에서 찾기</Button>
        </> : <label><input type="checkbox" checked={dm} onChange={(e) => {
          setDm(e.target.checked);
          try { localStorage.setItem(DM_KEY, e.target.checked ? '1' : '0'); } catch { /* 이번만 */ }
        }} /> DM 포함</label>}
      </div>
    </header>
    <div className="chat-list-body">
      {err && <div className="banner err" role="alert">{err}</div>}
      {!q ? <div className="chat-empty">{scope ? `${scope} 안의 메시지를 찾습니다.` : dm ? '들어간 채널과 DM의 메시지를 찾습니다.' : '들어간 채널의 메시지를 찾습니다.'}</div>
        : !hits ? !err && <div className="chat-loading">찾는 중…</div>
        : !hits.length ? <div className="chat-empty">{scope ? `${scope}에는 ` : ''}"{q}"에 맞는 메시지가 없습니다.{scope && <Button onClick={widen}>전체에서 찾기</Button>}</div>
        : hits.map((h) => <HitRow key={h.message.id} m={h.message} data={data} channelName={nameOf(data, h.message.channel_id, h.channel_name)} />)}
      {cursor && <Button disabled={busy} onClick={() => void run(cursor)}>더 보기</Button>}
    </div>
  </section>;
}
