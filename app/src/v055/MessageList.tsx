// v0.5.5 슬랙 방식 댓글 목록: 아바타 + 이름 + 옅은 시간 한 줄, 아래 본문.
// 같은 사람이 5분 안에 이어 쓴 댓글은 묶고(이름 줄 없이 본문만, 마우스를 올리면 왼쪽에 시간),
// 마우스를 올리면 오른쪽 위에 작은 동작 도구(답글·수정·삭제·해결)가 뜬다. 답글은 "답글 N개" 스레드로 접고 편다.
import type { ReactNode } from 'react';
import { fmtDateTime } from '../lib/format';
import { RichText } from './richText';
import './slack.css';

export interface Message {
  id: number;
  authorId: string;
  authorName: string;
  createdAt: string;
  editedAt?: string | null;
  body: string;
  deleted?: boolean;
  badge?: ReactNode;
  question?: boolean;
  lead?: ReactNode; // 본문 위(예: 댓글을 단 구절)
}
export interface Thread { root: Message; replies: Message[] }
export interface MessageAction { key: string; label: string; icon: ReactNode; onClick: () => void; danger?: boolean }

const GROUP_MS = 5 * 60 * 1000;
const timeFmt = new Intl.DateTimeFormat('ko-KR', { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
const yearDayFmt = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });

const dayKey = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
export const fmtTime = (iso: string) => timeFmt.format(new Date(iso));
export function fmtDay(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (dayKey(iso) === dayKey(now.toISOString())) return '오늘';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (dayKey(iso) === dayKey(y.toISOString())) return '어제';
  return d.getFullYear() === now.getFullYear() ? dayFmt.format(d) : yearDayFmt.format(d);
}

// 앞 메시지와 묶을지: 같은 사람, 같은 날, 5분 안, 둘 다 일반 댓글(질문·삭제 아님), 앞 메시지에 답글 없음
export function continues(prev: Thread | Message | undefined, cur: Thread | Message): boolean {
  if (!prev) return false;
  const p = 'root' in prev ? prev.root : prev;
  const c = 'root' in cur ? cur.root : cur;
  if ('root' in prev && prev.replies.length) return false;
  if (p.authorId !== c.authorId || p.deleted || c.deleted || p.question || c.question) return false;
  if (dayKey(p.createdAt) !== dayKey(c.createdAt)) return false;
  const gap = Date.parse(c.createdAt) - Date.parse(p.createdAt);
  return gap >= 0 && gap < GROUP_MS;
}

const AVATAR_TONES = ['var(--accent)', 'var(--info)', 'var(--planning)', 'var(--dev)', 'var(--art3d)', 'var(--ok)'];
export function avatarTone(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}
export function MsgAvatar({ name, small }: { name: string; small?: boolean }) {
  return <span className={`v055-avatar${small ? ' v055-avatar-sm' : ''}`} aria-hidden="true" style={{ ['--av' as string]: avatarTone(name) }}>
    {name.trim().slice(0, 1) || '·'}
  </span>;
}

function MessageRow({ msg, grouped, actions, renderBody, editor }: {
  msg: Message; grouped: boolean; actions: MessageAction[]; renderBody?: (m: Message) => ReactNode; editor?: ReactNode;
}) {
  return <article className={`v055-msg${grouped ? ' v055-grouped' : ''}${editor ? ' v055-editing' : ''}`} id={`comment-${msg.id}`}>
    <div className="v055-gutter">
      {grouped
        ? <time className="v055-hover-time" dateTime={msg.createdAt} title={fmtDateTime(msg.createdAt)}>{fmtTime(msg.createdAt)}</time>
        : <MsgAvatar name={msg.authorName} />}
    </div>
    <div className="v055-main">
      {!grouped && <header className="v055-head">
        <strong className="v055-name">{msg.authorName}</strong>
        <time className="v055-time" dateTime={msg.createdAt} title={fmtDateTime(msg.createdAt)}>{fmtTime(msg.createdAt)}</time>
        {msg.badge}
      </header>}
      {!msg.deleted && msg.lead}
      {editor ?? <div className={`v055-body${msg.deleted ? ' v055-deleted' : ''}`}>
        {msg.deleted ? '삭제된 댓글입니다.' : <RichText body={msg.body} />}
        {msg.editedAt && !msg.deleted && <span className="v055-edited" title={fmtDateTime(msg.editedAt)}> (수정됨)</span>}
        {grouped && msg.badge}
      </div>}
      {!editor && !msg.deleted && renderBody?.(msg)}
    </div>
    {!editor && actions.length > 0 && <div className="v055-actions" role="toolbar" aria-label="댓글 동작">
      {actions.map((a) => <button key={a.key} type="button" className={`v055-act${a.danger ? ' v055-act-danger' : ''}`}
        aria-label={a.label} title={a.label} onClick={a.onClick}>{a.icon}</button>)}
    </div>}
  </article>;
}

export function MessageList({ threads, actions, renderBody, openThreads, onToggleThread, threadFooter, editingId, renderEditor, empty }: {
  threads: Thread[];
  actions: (msg: Message, isRoot: boolean) => MessageAction[];
  renderBody?: (m: Message) => ReactNode;
  openThreads?: Set<number>;
  onToggleThread?: (rootId: number) => void;
  threadFooter?: (rootId: number) => ReactNode;
  editingId?: number | null;
  renderEditor?: (m: Message) => ReactNode;
  empty?: ReactNode;
}) {
  if (!threads.length) return <>{empty}</>;
  const out: ReactNode[] = [];
  threads.forEach((th, i) => {
    const prev = threads[i - 1];
    if (!prev || dayKey(prev.root.createdAt) !== dayKey(th.root.createdAt)) {
      out.push(<div key={`d${th.root.id}`} className="v055-day" role="separator"><span>{fmtDay(th.root.createdAt)}</span></div>);
    }
    const open = openThreads?.has(th.root.id) ?? true;
    const last = th.replies[th.replies.length - 1];
    const people = [...new Map(th.replies.map((r) => [r.authorId, r.authorName])).values()].slice(0, 4);
    const edit = (m: Message) => (editingId === m.id && renderEditor ? renderEditor(m) : undefined);
    out.push(<div key={th.root.id} className="v055-thread">
      <MessageRow msg={th.root} grouped={continues(prev, th)} actions={actions(th.root, true)} renderBody={renderBody} editor={edit(th.root)} />
      {th.replies.length > 0 && <button type="button" className="v055-thread-sum" aria-expanded={open} onClick={() => onToggleThread?.(th.root.id)}>
        <span className="v055-thread-faces">{people.map((n) => <MsgAvatar key={n} name={n} small />)}</span>
        <span className="v055-thread-count">답글 {th.replies.length}개</span>
        <span className="v055-thread-last">{open ? '스레드 접기' : `마지막 답글 ${fmtDay(last.createdAt)} ${fmtTime(last.createdAt)}`}</span>
      </button>}
      {(open && th.replies.length > 0 || threadFooter?.(th.root.id)) && <div className="v055-replies">
        {open && th.replies.map((r, k) => <MessageRow key={r.id} msg={r} grouped={continues(th.replies[k - 1], r)} actions={actions(r, false)}
          renderBody={renderBody} editor={edit(r)} />)}
        {threadFooter?.(th.root.id)}
      </div>}
    </div>);
  });
  return <div className="v055-list">{out}</div>;
}
