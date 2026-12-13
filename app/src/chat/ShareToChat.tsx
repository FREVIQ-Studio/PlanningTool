// 기획서·이슈를 메신저로 공유. 채널·DM·사람 하나를 고르고 한마디를 붙여 보낸다.
// 보내는 글은 제목과 공유 코드뿐이다. 받는 쪽 카드는 보는 사람의 권한으로 그린다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Hash, LayoutList, Lock, Send, UserRound } from 'lucide-react';
import { useToast } from '../components/ui';
import { Button, Dialog } from '../components/ui/index';
import { shareCode, type ShareTarget } from '../lib/shareCode';
import { useChatController, useChatData } from './ChatProvider';
import { LIMITS } from './protocol';
import type { ChatController } from './controller';
import { chatTargets, findTargets, type ChatTarget } from './targets';
import { errorText } from './transport';
import '../styles/chat/connect.css';

export function shareBody(title: string, target: ShareTarget, comment: string): string {
  const line = `${title.replace(/\s+/g, ' ').trim()} ${shareCode(target)}`.trim();
  return comment.trim() ? `${comment.trim()}\n${line}` : line;
}

/** 메신저에 붙어 있을 때만 보인다. plain: 옆 단추가 기본 모양인 화면(기획서) */
export function ShareToChatButton({ title, target, plain = false }: { title: string; target: ShareTarget; plain?: boolean }) {
  const ctl = useChatController();
  const [open, setOpen] = useState(false);
  if (!ctl) return null;
  return <>
    {plain ? <button type="button" title="메신저 채널이나 DM으로 보내기" onClick={() => setOpen(true)}>메신저로 공유</button>
      : <Button title="메신저 채널이나 DM으로 보내기" onClick={() => setOpen(true)}><Send size={14} /> 메신저로 공유</Button>}
    {open && <ShareDialog ctl={ctl} title={title} target={target} onClose={() => setOpen(false)} />}
  </>;
}

export function TargetIcon({ t }: { t: ChatTarget }) {
  if (t.type !== 'channel') return <UserRound size={14} aria-hidden="true" />;
  if (t.channel?.mode === 'forum') return <LayoutList size={14} aria-hidden="true" />;
  return t.channel?.kind === 'private' ? <Lock size={14} aria-hidden="true" /> : <Hash size={14} aria-hidden="true" />;
}

export function ShareDialog({ ctl, title, target, onClose }: { ctl: ChatController; title: string; target: ShareTarget; onClose: () => void }) {
  const toast = useToast();
  const data = useChatData();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ChatTarget | null>(null);
  const [at, setAt] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 실패한 전송: 다시 누르면 같은 요청 ID로 보내 두 번 올라가지 않는다
  const failed = useRef<string | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const all = useMemo(() => chatTargets(data).filter((t) => t.channel?.mode !== 'voice'), [data]);
  const hits = useMemo(() => findTargets(all, q, 12), [all, q]);
  useEffect(() => { if (picked) noteRef.current?.focus(); }, [picked]);

  const choose = (t: ChatTarget | undefined) => { if (t) { setPicked(t); setError(null); } };
  const send = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      let requestId = failed.current;
      if (requestId && ctl.pendingOf(requestId)) await ctl.retry(requestId);
      else if (!requestId) {
        const channel = picked.channel ?? await ctl.openDm([picked.userId!]);
        const post = channel.mode === 'forum' ? [...title.trim()].slice(0, LIMITS.postTitleMax).join('') : null;
        requestId = await ctl.send(channel.id, shareBody(title, target, comment), null, [], post);
      }
      const left = ctl.pendingOf(requestId!);
      if (left) { failed.current = requestId; setError(left.error ?? '보내지 못했습니다.'); return; }
      toast(`${picked.type === 'channel' ? '#' : ''}${picked.title}에 공유했습니다.`);
      onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const cancel = () => {
    // 닫으면 실패한 전송을 거둔다. 그대로 두면 연결이 돌아왔을 때 저절로 올라간다
    if (failed.current) ctl.discard(failed.current);
    onClose();
  };
  const locked = busy || !!error && !!failed.current;

  return <Dialog title="메신저로 공유" onClose={cancel} footer={<>
    <Button onClick={cancel}>취소</Button>
    <Button variant="primary" disabled={!picked || busy} onClick={() => void send()}>{busy ? '보내는 중…' : failed.current && error ? '다시 보내기' : '보내기'}</Button>
  </>}>
    <div className="chat-share">
      <div className="chat-share-what"><strong>{title}</strong><span className="muted small">{shareCode(target)}</span></div>
      {picked ? <div className="chat-share-picked"><TargetIcon t={picked} /><span>{picked.title}</span>
        <Button disabled={locked} onClick={() => setPicked(null)}>바꾸기</Button></div>
        : <>
          <input className="chat-input" autoFocus aria-label="보낼 곳 찾기" placeholder="채널·사람 이름 (초성도 됩니다, #채널 @사람)" value={q}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(n + 1, hits.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(n - 1, 0)); }
              if (e.key === 'Enter') { e.preventDefault(); choose(hits[at]); }
            }} />
          <ul className="chat-share-list" aria-label="보낼 곳">{hits.map((t, i) => <li key={t.key}>
            <button type="button" className={i === at ? 'sel' : ''} onMouseEnter={() => setAt(i)} onClick={() => choose(t)}><TargetIcon t={t} /><span>{t.title}</span>
              {t.type === 'person' && <span className="muted small">새 DM</span>}</button></li>)}
            {!hits.length && <li className="muted small">맞는 채널이나 사람이 없습니다.</li>}
          </ul>
        </>}
      <label className="chat-field">한마디 (선택)
        <textarea ref={noteRef} className="chat-input" rows={2} maxLength={1000} value={comment} disabled={locked} onChange={(e) => setComment(e.target.value)} placeholder="함께 보낼 말" /></label>
      {error && <p className="chat-error" role="alert">{error}</p>}
    </div>
  </Dialog>;
}
