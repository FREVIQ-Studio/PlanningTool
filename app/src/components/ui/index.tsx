import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Moon, Sun, X } from 'lucide-react';

type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`ui-card ${className}`}>{children}</section>;
}
export function AccentCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <Card className={`ui-accent-card ${className}`}>{children}</Card>;
}
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'dark' | 'ghost' | 'danger' };
export function Button({ variant = 'ghost', className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`ui-button ui-button-${variant} ${className}`} {...props} />;
}
export function IconButton({ label, ...props }: ButtonProps & { label: string }) {
  return <Button className="ui-icon-button" aria-label={label} title={label} {...props} />;
}
export function PillTabs({ label, children }: { label: string; children: ReactNode }) {
  return <nav className="ui-pill-tabs" aria-label={label}>{children}</nav>;
}
export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: { value: T; label: string }[]; value: T; onChange: (value: T) => void;
}) {
  return <div className="ui-segmented" role="group" aria-label={label}>{options.map((item) =>
    <Button key={item.value} aria-pressed={item.value === value} onClick={() => onChange(item.value)}>{item.label}</Button>
  )}</div>;
}
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: Tone }) {
  return <span className={`ui-badge ui-tone-${tone}`}>{children}</span>;
}
export function Chip({ children }: { children: ReactNode }) {
  return <span className="ui-chip">{children}</span>;
}
export function Avatar({ name }: { name: string }) {
  return <span className="ui-avatar" aria-hidden="true">{name.trim().slice(0, 1) || '·'}</span>;
}
export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  return <progress className="ui-progress" value={value} max={Math.max(1, max)} aria-label={label} />;
}
export function StatNumber({ children }: { children: ReactNode }) { return <strong className="ui-stat">{children}</strong>; }
export function DataTable({ columns, children, caption }: { columns: ReactNode[]; children: ReactNode; caption?: string }) {
  return <div className="ui-table-wrap"><table className="table">
    {caption && <caption>{caption}</caption>}
    <thead><tr>{columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>;
}
export function EmptyState({ children }: { children: ReactNode }) { return <p className="ui-empty">{children}</p>; }

export function Dialog({ title, onClose, children, footer, wide, drawer }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; drawer?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.showModal) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={titleId}
    className={`ui-dialog modal${wide ? ' wide' : ''}${drawer ? ' ui-drawer' : ''}`}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    } }}>
    <div className="modal-head"><h3 id={titleId}>{title}</h3><IconButton label="닫기" onClick={onClose}><X size={16} /></IconButton></div>
    <div className="modal-body">{children}</div>
    {footer && <div className="modal-foot">{footer}</div>}
  </dialog>;
}
export function Drawer(props: Omit<Parameters<typeof Dialog>[0], 'drawer'>) { return <Dialog {...props} drawer />; }

export function Menu({ label, trigger, children }: { label: string; trigger?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  // Esc는 포커스가 메뉴 밖에 있어도 열린 메뉴를 닫는다.
  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      const menu = ref.current;
      if (event.key !== 'Escape' || !menu?.open || document.querySelector('dialog[open]')) return;
      menu.removeAttribute('open');
      if (menu.contains(document.activeElement)) menu.querySelector('summary')?.focus();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);
  return <details className="ui-menu" ref={ref}>
    <summary aria-label={label}>{trigger ?? label}</summary>
    <div className="ui-menu-pop" onClick={(event) => {
      if ((event.target as HTMLElement).closest('a,button')) ref.current?.removeAttribute('open');
    }}>{children}</div>
  </details>;
}
export function Tooltip({ text, children }: { text: string; children: ReactNode }) { return <span title={text}>{children}</span>; }

const themePreference = () => matchMedia('(prefers-color-scheme: dark)');
function readTheme(): 'light' | 'dark' {
  let saved: string | null = null;
  try { saved = localStorage.getItem('ui-theme'); } catch { /* 저장소 없이도 동작한다 */ }
  return saved === 'light' || saved === 'dark' ? saved : themePreference().matches ? 'dark' : 'light';
}
export function initTheme() {
  document.documentElement.dataset.theme = readTheme();
}

export function ThemeToggle() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const media = themePreference();
    const changed = () => setTheme(readTheme());
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return <IconButton label={theme === 'dark' ? '밝은 테마' : '어두운 테마'} onClick={() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('ui-theme', next); } catch { /* 현재 창에서 계속 적용한다 */ }
    setTheme(next);
  }}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</IconButton>;
}
export function ToastSurface({ children, kind }: { children: ReactNode; kind: 'ok' | 'err' }) {
  return <div className={`ui-toast ui-tone-${kind === 'ok' ? 'ok' : 'danger'}`} role={kind === 'err' ? 'alert' : 'status'}>{children}</div>;
}
