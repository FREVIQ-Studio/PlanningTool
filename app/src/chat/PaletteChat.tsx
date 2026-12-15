// Ctrl+K에서 채널·DM으로 바로 가기. 이미 받아 둔 목록에서 찾으므로 서버를 부르지 않는다(사람을 골라 새 DM을 여는 때만 부른다).
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useChatController, useChatData } from './ChatProvider';
import { chatTargets, findTargets, type ChatTarget } from './targets';
import { TargetIcon } from './ShareToChat';
import { errorText } from './transport';

/** 기획서·이슈 결과와 함께 나올 때의 줄 수. "#"·"@"나 메신저만 볼 때는 더 보여 준다 */
const MIXED = 4;
const ONLY = 30;

export interface PaletteChat {
  /** 메신저를 쓰는 팀인가(아니면 Ctrl+K는 예전과 같다) */
  available: boolean;
  /** 채널·DM만 찾는 중: "#"·"@"로 시작했거나 종류를 메신저로 골랐다 */
  only: boolean;
  rows: ChatTarget[];
  err: string | null;
  open: (t: ChatTarget) => void;
}

/** mixed: 전체 검색에 섞어 보일 때인가(종류·빌드·직군을 고르지 않았다) */
export function usePaletteChat(q: string, kind: 'chat' | 'mixed' | 'none', onClose: () => void): PaletteChat {
  const ctl = useChatController();
  const data = useChatData();
  const nav = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const opening = useRef(false);
  const text = q.trim();
  const available = !!ctl && data.synced;
  const only = available && (kind === 'chat' || /^[#@]/.test(text));
  const { channels, users, me } = data;
  const all = useMemo(() => (available ? chatTargets(data) : []), [available, channels, users, me]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => (only ? findTargets(all, text, ONLY) : kind === 'mixed' && text ? findTargets(all, text, MIXED) : []), [all, only, kind, text]);
  const open = (t: ChatTarget) => {
    if (t.channel) { onClose(); nav(`/chat/c/${t.channel.id}`); return; }
    if (!ctl || !t.userId || opening.current) return;
    opening.current = true;
    setErr(null);
    ctl.openDm([t.userId]).then((c) => { onClose(); nav(`/chat/c/${c.id}`); })
      .catch((e) => setErr(errorText(e))).finally(() => { opening.current = false; });
  };
  return { available, only, rows, err, open };
}

export function PaletteChatRow({ t, sel, onHover, onOpen }: { t: ChatTarget; sel: boolean; onHover: () => void; onOpen: () => void }) {
  return <button type="button" className={`palette-row${sel ? ' sel' : ''}`} onMouseEnter={onHover} onClick={onOpen}>
    <span className="kind">{t.type === 'channel' ? '채널' : 'DM'}</span>
    <span className="pr-title chat-palette-title"><TargetIcon t={t} />{t.title}</span>
    <span className="pr-sub">{t.unread ? `안 읽음 ${t.unread}` : t.type === 'person' ? '새 DM' : ''}</span>
  </button>;
}
