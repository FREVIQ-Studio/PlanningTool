// 디스코드의 "새로운 기능"처럼 버전별 패치 내역을 보여 주는 창. 업데이트 뒤·설정의 지난 내역·설치 전 미리보기가 함께 쓴다.
import { useRef } from 'react';
import { Sparkles, TrendingUp, Wrench } from 'lucide-react';
import { Badge, Button, Dialog } from '../components/ui/index';
import { NOTE_GROUPS, type NoteGroup, type ReleaseNote } from './notes';
import './whatsnew.css';

const ICON: Record<NoteGroup, typeof Sparkles> = { new: Sparkles, improved: TrendingUp, fixed: Wrench };
const images = import.meta.glob<string>('./images/*.{png,jpg,jpeg,webp}', { eager: true, query: '?url', import: 'default' });

const dateText = (d: string) => { const [y, m, day] = d.split('-').map(Number); return `${y}년 ${m}월 ${day}일`; };

export function WhatsNewDialog({ notes, title = '새로운 기능', onClose }: { notes: ReleaseNote[]; title?: string; onClose: () => void }) {
  const heads = useRef(new Map<string, HTMLHeadingElement>());
  const jump = (version: string) => {
    const el = heads.current.get(version);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: 'start' });
  };
  return <Dialog title={title} onClose={onClose} wide footer={<Button variant="primary" onClick={onClose}>확인</Button>}>
    <div className="wn">
      {notes.length > 1 && <nav className="wn-versions" aria-label="버전 바로 가기">
        {notes.map((n) => <Button key={n.version} onClick={() => jump(n.version)}>{n.version}</Button>)}
      </nav>}
      {notes.length === 0 && <p className="muted">아직 패치 내역이 없습니다.</p>}
      {notes.map((n) => {
        const src = n.image && images[`./images/${n.image.file}`];
        const headId = `wn-${n.version}`;
        return <article key={n.version} className="wn-release" aria-labelledby={headId}>
          <p className="wn-meta"><Badge tone="info">버전 {n.version}</Badge><time dateTime={n.date}>{dateText(n.date)}</time></p>
          <h2 id={headId} tabIndex={-1} ref={(el) => { if (el) heads.current.set(n.version, el); else heads.current.delete(n.version); }}>{n.title}</h2>
          {n.summary && <p className="wn-summary">{n.summary}</p>}
          {src && <img className="wn-image" src={src} alt={n.image!.alt} />}
          {NOTE_GROUPS.filter((g) => n[g.key].length).map(({ key, label }) => {
            const Icon = ICON[key];
            return <section key={key} className={`wn-group wn-${key}`} aria-label={`${n.version} ${label}`}>
              <h3><Icon size={15} aria-hidden="true" /> {label}</h3>
              <ul>{n[key].map((i) => <li key={i.title}><strong>{i.title}</strong>{i.text && <span>{i.text}</span>}</li>)}</ul>
            </section>;
          })}
        </article>;
      })}
    </div>
  </Dialog>;
}
