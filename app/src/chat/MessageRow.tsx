// 메시지 한 줄 (설계 9.1): 아바타·이름·시간, 본문, 첨부, 공유 코드 카드, 반응, 답글 수, 마우스를 올리면 동작 도구.
// 같은 사람이 5분 안에 이어 쓴 메시지는 이름 줄 없이 묶는다(0.5.5 댓글과 같은 기준).
import { useRef, useState } from 'react';
import { MessageSquareText, Pencil, SmilePlus, Trash2 } from 'lucide-react';
import { fmtDay, fmtTime, MsgAvatar } from '../v055/MessageList';
import { EmojiPicker } from '../v055/EmojiPicker';
import { decodeMentions, encodeMentions, type Mentionable } from '../v3/Mention';
import { Composer } from '../v055/Composer';
import { fmtDateTime } from '../lib/format';
import { useAsk, useToast } from '../components/ui';
import type { Message, User } from './protocol';
import { ChatText } from './ChatText';
import { Attachments, Reactions, ShareCards } from './MessageParts';
import { PinSaveMarks, PinSaveTools } from './PinSave';
import type { ChatController } from './controller';
import { MessageMenu } from './MessageMenu';
import { errorText } from './transport';
import { UserAvatar } from './StatusView';

const GROUP_MS = 5 * 60 * 1000;
const day = (iso: string) => new Date(iso).toDateString();

export function continuesFrom(prev: Message | undefined, cur: Message): boolean {
  if (!prev || prev.user_id !== cur.user_id || prev.kind !== 'user' || cur.kind !== 'user') return false;
  if (prev.deleted_at || cur.deleted_at || prev.reply_count > 0) return false;
  if (day(prev.created_at) !== day(cur.created_at)) return false;
  const gap = Date.parse(cur.created_at) - Date.parse(prev.created_at);
  return gap >= 0 && gap < GROUP_MS;
}

export function needsDayDivider(prev: Message | undefined, cur: Message): boolean {
  return !prev || day(prev.created_at) !== day(cur.created_at);
}

export function DayDivider({ iso }: { iso: string }) {
  return <div className="v055-day" role="separator"><span>{fmtDay(iso)}</span></div>;
}

/** 보이는 이름. 삭제된 사용자·AI 표시 */
export function authorName(m: Message, users: Record<string, User>): string {
  if (m.kind === 'system' || !m.user_id) return '시스템';
  const u = users[m.user_id];
  if (!u) return '알 수 없는 사용자';
  return u.deleted ? '삭제된 사용자' : u.display_name;
}

export interface RowProps {
  m: Message;
  prev?: Message;
  ctl: ChatController;
  users: Record<string, User>;
  me: string | undefined;
  members: Mentionable[];
  online: Record<string, true>;
  inThread?: boolean;
  highlight?: boolean;
  unreadMark?: boolean;
  onOpenThread?: (m: Message) => void;
}

export function MessageRow({ m, prev, ctl, users, me, members, online, inThread, highlight, unreadMark, onOpenThread }: RowProps) {
  const toast = useToast();
  const ask = useAsk();
  const [editing, setEditing] = useState<{ text: string; picked: Record<string, string> } | null>(null);
  const [saving, setSaving] = useState(false);
  const [pick, setPick] = useState(false);
  const pickAnchor = useRef<HTMLButtonElement>(null);
  const cont = continuesFrom(prev, m);
  const name = authorName(m, users);
  const mine = !!me && m.user_id === me;
  const deleted = !!m.deleted_at;
  const via = m.is_ai && m.via ? `${m.via.route === 'mcp' ? 'MCP' : 'CLI'}${m.via.agent ? ` · ${m.via.agent}` : ''}` : null;

  const react = (emoji: string) => { void ctl.react(m, emoji).catch((e) => toast(errorText(e), 'err')); };
  const startEdit = () => setEditing(decodeMentions(m.body));
  const save = async () => {
    if (!editing) return;
    const body = encodeBroadcast(encodeMentions(editing.text.trim(), members, editing.picked));
    if (!body || body === m.body) { setEditing(null); return; }
    setSaving(true);
    try { await ctl.edit(m.id, body); setEditing(null); } catch (e) { toast(errorText(e), 'err'); } finally { setSaving(false); }
  };
  const remove = async () => {
    if (!await ask({ title: '메시지 삭제', message: '이 메시지를 삭제할까요? 본문과 첨부가 바로 지워집니다.', confirm: '삭제', danger: true })) return;
    try { await ctl.remove(m); } catch (e) { toast(errorText(e), 'err'); }
  };

  return <div className={`chat-msg${cont ? ' chat-msg-cont' : ''}${highlight ? ' chat-msg-hl' : ''}${unreadMark ? ' chat-msg-unread' : ''}`} data-message-id={m.id}>
    {unreadMark && <div className="chat-unread-line" role="separator"><span>새 메시지</span></div>}
    <div className="chat-msg-gutter">
      {cont ? <span className="chat-msg-time-hover">{fmtTime(m.created_at)}</span>
        : m.user_id ? <UserAvatar ctl={ctl} userId={m.user_id} name={name} online={!!online[m.user_id]} /> : <span className="chat-avatar-wrap"><MsgAvatar name={name} /></span>}
    </div>
    <div className="chat-msg-main">
      <PinSaveMarks m={m} ctl={ctl} />
      {!cont && <div className="chat-msg-head">
        <strong className="chat-msg-author">{name}</strong>
        {m.is_ai && <span className="chat-ai-badge">AI</span>}
        <time dateTime={m.created_at} title={fmtDateTime(m.created_at)}>{fmtTime(m.created_at)}</time>
        {via && <span className="chat-via">{via}</span>}
      </div>}
      {deleted ? <div className="chat-msg-deleted">삭제된 메시지입니다.</div>
        : editing ? <Composer value={editing.text} onChange={(text) => setEditing({ ...editing, text })} picked={editing.picked}
          onPick={(picked) => setEditing({ ...editing, picked })} members={members} label="메시지 수정" placeholder="메시지 수정"
          maxLength={8000} onSubmit={() => void save()} onCancel={() => setEditing(null)} submitLabel="저장" pending={saving} autoFocus compact imeEnterSends />
        : <>
          {m.body && <div className="chat-msg-body"><ChatText body={m.body} />{m.edited_at && <span className="chat-edited" title={fmtDateTime(m.edited_at)}> (수정됨)</span>}</div>}
          <Attachments files={m.files} />
          <ShareCards body={m.body} />
          <Reactions m={m} me={me} users={users} onToggle={react} />
          {!inThread && m.reply_count > 0 && <button type="button" className="chat-replies" onClick={() => onOpenThread?.(m)}>
            답글 {m.reply_count}개{m.last_reply_at ? <span className="muted"> · 마지막 {fmtTime(m.last_reply_at)}</span> : null}
          </button>}
        </>}
    </div>
    {!deleted && !editing && m.kind === 'user' && <div className="chat-msg-tools" role="toolbar" aria-label="메시지 도구">
      <span className="v055-emoji-wrap">
        <button ref={pickAnchor} type="button" className="v055-tool" aria-label="반응" title="반응" data-emoji-toggle onClick={() => setPick((v) => !v)}><SmilePlus size={15} /></button>
        {pick && <EmojiPicker anchor={pickAnchor} onPick={(e) => { setPick(false); react(e); }} onClose={() => setPick(false)} />}
      </span>
      {!inThread && m.thread_root_id === null && <button type="button" className="v055-tool" aria-label="스레드에서 답글" title="스레드에서 답글" onClick={() => onOpenThread?.(m)}><MessageSquareText size={15} /></button>}
      <PinSaveTools m={m} ctl={ctl} />
      {mine && <button type="button" className="v055-tool" aria-label="수정" title="수정" onClick={startEdit}><Pencil size={15} /></button>}
      {mine && <button type="button" className="v055-tool" aria-label="삭제" title="삭제" onClick={() => void remove()}><Trash2 size={15} /></button>}
      <MessageMenu m={m} ctl={ctl} />
    </div>}
  </div>;
}

/** 입력의 "@채널"·"@여기"를 저장 형식으로(설계 6.2). 사람 멘션은 encodeMentions가 맡는다 */
export function encodeBroadcast(text: string): string {
  return text.replace(/(^|[\s(（,.:;!?'"“‘])@(채널|여기)(?![\p{L}\p{N}\]])/gu, (_m, pre: string, w: string) => `${pre}@[${w}](${w === '채널' ? 'channel' : 'here'})`);
}

export { fmtDay };
