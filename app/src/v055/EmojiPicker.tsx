// v0.5.5 가벼운 이모지 선택기: 자주 쓰는 이모지 격자. 고르면 입력란 커서 자리에 넣는다.
import { useEffect, useRef, type KeyboardEvent } from 'react';

export const EMOJIS = [
  '😀', '😄', '😂', '🙂', '😉', '😊', '😍', '🤔',
  '😅', '😢', '😭', '😮', '😎', '🙏', '👏', '🙌',
  '👍', '👎', '👌', '✌️', '💪', '👀', '🫡', '🤝',
  '🎉', '🔥', '✨', '💡', '✅', '❌', '⚠️', '❓',
  '❗', '📌', '📎', '📝', '🚀', '🐛', '⏰', '❤️',
];

export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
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
  return <div className="v055-emoji-pop" role="dialog" aria-label="이모지" ref={ref} onKeyDown={move}>
    {EMOJIS.map((emoji) => <button key={emoji} type="button" aria-label={emoji} onClick={() => onPick(emoji)}>{emoji}</button>)}
  </div>;
}
