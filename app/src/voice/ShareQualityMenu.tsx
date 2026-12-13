// 화면 공유 시작 메뉴: 화질을 고르면 바로 Windows 화면 고르기가 뜬다. 지난번에 고른 것에 초점이 가 있어 Enter만 눌러도 된다.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { presetSpec, SHARE_PRESETS, type ShareQuality } from './shareQuality';
import './voice.css';

export function ShareQualityMenu({ anchor, value, onPick, onClose }: {
  anchor: HTMLElement; value: ShareQuality; onPick: (q: ShareQuality) => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = anchor.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const top = a.top - r.height - 6 >= 8 ? a.top - r.height - 6 : a.bottom + 6;
    setPos({ left: Math.max(8, Math.min(a.left, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(top, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [anchor]);
  useEffect(() => {
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !anchor.contains(t)) onClose(); };
    window.addEventListener('mousedown', away, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', away, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);
  const move = (d: number) => {
    const all = [...(ref.current?.querySelectorAll('button') ?? [])];
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + d + all.length) % all.length]?.focus();
  };
  return createPortal(<div ref={ref} className="voice-menu voice-quality-menu" role="menu" aria-label="화면 공유 화질" style={pos} onKeyDown={(e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); anchor.focus(); }
    else if (e.key === 'Tab') onClose();
  }}>
    <strong>무엇을 보여 줄까요?</strong>
    {SHARE_PRESETS.map((p) => <button key={p.id} type="button" role="menuitemradio" aria-checked={p.id === value} title={presetSpec(p)} onClick={() => { onClose(); onPick(p.id); }}>
      <Check size={14} aria-hidden="true" />
      <span><span>{p.label}</span><small>{p.hint}</small></span>
      <small className="voice-quality-spec">{p.height}p · {p.fps}fps</small>
    </button>)}
  </div>, document.body);
}
