// 올리기 전 첨부 미리보기 줄: 썸네일마다 표시하기·빼기. 올리는 일은 이 줄을 쓰는 화면이 만들기·보내기·저장할 때 한다.
import { useEffect, useState } from 'react';
import { FileCode2, PenLine, X } from 'lucide-react';
import { useToast } from '../components/ui';
import { AnnotateDialog } from './AnnotateDialog';
import { renderMarked } from './marks';
import { canMark, type Shot } from './shots';
import './shots.css';

function Thumb({ shot }: { shot: Shot }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    const show = (b: Blob) => { if (!gone) { made = URL.createObjectURL(b); setUrl(made); } };
    if (shot.marks.length) renderMarked(shot.file, shot.marks).then(show).catch(() => show(shot.file));
    else show(shot.file);
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [shot.file, shot.marks]);
  return url ? <img src={url} alt="" /> : null;
}

export function ShotTray({ shots, onChange, busy = false, label = '올릴 첨부' }: {
  shots: Shot[]; onChange: (next: Shot[]) => void; busy?: boolean; label?: string;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const toast = useToast();
  if (!shots.length) return null;
  const target = shots.find((s) => s.key === editing);
  return <>
    <ul className="shot-tray" aria-label={label}>
      {shots.map((s, i) => {
        const name = s.file.name && s.file.name !== 'image.png' ? s.file.name : `스크린샷 ${i + 1}`;
        return <li key={s.key} className="shot">
          <div className="shot-pic">{s.file.type.startsWith('image/') ? <Thumb shot={s} /> : <FileCode2 size={22} aria-hidden="true" />}</div>
          <span className="shot-name" title={name}>{name}</span>
          <span className="shot-acts">
            {/* 이미 올린 것은 고치지 않는다(다시 시도할 때 그대로 쓴다) */}
            {canMark(s.file) && <button type="button" className="shot-btn" disabled={busy || !!s.markdown} onClick={() => setEditing(s.key)}
              aria-label={`${name}에 번호·화살표 표시`} title="번호·화살표 표시">
              <PenLine size={13} /> {s.marks.length ? `표시 ${s.marks.length}` : '표시'}</button>}
            <button type="button" className="shot-btn shot-x" disabled={busy} aria-label={`${name} 빼기`} title="빼기 (올리지 않음)"
              onClick={() => onChange(shots.filter((x) => x.key !== s.key))}><X size={13} /></button>
          </span>
        </li>;
      })}
    </ul>
    {target && <AnnotateDialog file={target.file} marks={target.marks} onClose={() => setEditing(null)}
      onError={(m) => { toast(m, 'err'); setEditing(null); }}
      onSave={(marks) => { onChange(shots.map((x) => (x.key === target.key ? { ...x, marks } : x))); setEditing(null); }} />}
  </>;
}
