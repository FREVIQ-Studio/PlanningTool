// v0.5.5 가벼운 이모지 선택기: 자주 쓰는 이모지 격자. 고르면 입력란 커서 자리에 넣는다.
// 메시지 목록처럼 넘침을 자르는 스크롤 영역 안에서는 anchor를 주어 body에 띄운다(0.6.1: 맨 위 메시지에서 잘리던 문제).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export const EMOJIS = [
  '😀', '😄', '😂', '🙂', '😉', '😊', '😍', '🤔',
  '😅', '😢', '😭', '😮', '😎', '🙏', '👏', '🙌',
  '👍', '👎', '👌', '✌️', '💪', '👀', '🫡', '🤝',
  '🎉', '🔥', '✨', '💡', '✅', '❌', '⚠️', '❓',
  '❗', '📌', '📎', '📝', '🚀', '🐛', '⏰', '❤️',
];

type Box = { top: number; left: number; bottom: number; right: number };
const GAP = 6;
const MARGIN = 8;

/** 띄운 선택기의 자리: 버튼 위에 오른쪽을 맞춰 두고, 위가 모자라면 아래로, 창 밖으로는 나가지 않는다. */
export function placePopover(anchor: Box, size: { width: number; height: number }, view: { width: number; height: number }) {
  const above = anchor.top - GAP - size.height;
  const below = anchor.bottom + GAP;
  let top = above >= MARGIN ? above : below;
  if (top + size.height > view.height - MARGIN) top = Math.max(MARGIN, Math.max(above, view.height - MARGIN - size.height));
  const left = Math.min(Math.max(MARGIN, anchor.right - size.width), Math.max(MARGIN, view.width - MARGIN - size.width));
  return { top: Math.round(top), left: Math.round(left) };
}

export function EmojiPicker({ onPick, onClose, anchor }: { onPick: (emoji: string) => void; onClose: () => void; anchor?: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const a = anchor.current;
      const el = ref.current;
      if (!a || !el) return;
      setPos(placePopover(a.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const away = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (ref.current && !ref.current.contains(el) && !el?.closest?.('[data-emoji-toggle]')) close.current();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  const move = (e: KeyboardEvent) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 } as Record<string, number>)[e.key];
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    if (step && at >= 0) { e.preventDefault(); buttons[Math.min(buttons.length - 1, Math.max(0, at + step))]?.focus(); }
  };
  const pop = <div className={anchor ? 'v055-emoji-pop v055-emoji-pop-floating' : 'v055-emoji-pop'} role="dialog" aria-label="이모지" ref={ref} onKeyDown={move}
    style={anchor ? { top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? undefined : 'hidden' } : undefined}>
    {EMOJIS.map((emoji) => <button key={emoji} type="button" aria-label={emoji} onClick={() => onPick(emoji)}>{emoji}</button>)}
  </div>;
  return anchor ? createPortal(pop, document.body) : pop;
}
