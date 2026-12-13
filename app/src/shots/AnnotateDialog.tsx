// 스크린샷에 번호·화살표를 찍는 창. 원본 파일은 그대로 두고 표시 목록만 돌려준다(올리기 전에는 다시 고치거나 지운다).
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Eraser, MousePointer2, MoveUpRight, Trash2, Undo2 } from 'lucide-react';
import { Button, Dialog } from '../components/ui/index';
import { MARK_COLOR, MARK_EDGE, arrowLength, arrowPolygon, markSize, moveMark, numberOf, type ArrowMark, type Mark } from './marks';
import './shots.css';

type Tool = 'number' | 'arrow' | 'select';
type Drag = { mode: 'draw'; mark: ArrowMark } | { mode: 'move'; id: string; x: number; y: number; before: Mark[] } | null;

export function AnnotateDialog({ file, marks: initial, onSave, onClose, onError }: {
  file: File; marks: Mark[]; onSave: (marks: Mark[]) => void; onClose: () => void; onError?: (message: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [marks, setMarks] = useState<Mark[]>(initial);
  const [past, setPast] = useState<Mark[][]>([]);
  const [tool, setTool] = useState<Tool>('number');
  const [sel, setSel] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const svg = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const remember = (before: Mark[]) => setPast((p) => [...p.slice(-49), before]);
  const commit = (next: Mark[]) => { remember(marks); setMarks(next); };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setMarks(prev);
    setPast(past.slice(0, -1));
    setSel(null);
  };
  const remove = (id: string) => { commit(marks.filter((m) => m.id !== id)); setSel(null); };

  const point = (e: PointerEvent): { x: number; y: number } | null => {
    const box = svg.current?.getBoundingClientRect();
    if (!box || !size || !box.width || !box.height) return null;
    const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
    return { x: clamp(((e.clientX - box.left) / box.width) * size.w, size.w), y: clamp(((e.clientY - box.top) / box.height) * size.h, size.h) };
  };

  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const p = point(e);
    if (!p) return;
    svg.current?.setPointerCapture?.(e.pointerId);
    // 이미 찍은 표시를 누르면 어느 도구에서든 옮긴다
    const hit = (e.target as Element).closest('[data-mark]')?.getAttribute('data-mark');
    if (hit) { setSel(hit); setDrag({ mode: 'move', id: hit, ...p, before: marks }); return; }
    if (tool === 'select') { setSel(null); return; }
    const id = crypto.randomUUID();
    if (tool === 'arrow') { setDrag({ mode: 'draw', mark: { id, kind: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y } }); return; }
    commit([...marks, { id, kind: 'number', x: p.x, y: p.y, note: '' }]);
    setSel(id);
  };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const p = point(e);
    if (!p) return;
    if (drag.mode === 'draw') setDrag({ mode: 'draw', mark: { ...drag.mark, x2: p.x, y2: p.y } });
    else setMarks(drag.before.map((m) => (m.id === drag.id ? moveMark(m, p.x - drag.x, p.y - drag.y) : m)));
  };
  const up = () => {
    if (!drag) return;
    if (drag.mode === 'draw') {
      // 실수로 누르기만 한 것은 버린다
      if (size && arrowLength(drag.mark) >= markSize(size.w, size.h).r) { commit([...marks, drag.mark]); setSel(drag.mark.id); }
    } else if (marks !== drag.before) remember(drag.before);
    setDrag(null);
  };
  const cancelDrag = () => { if (drag?.mode === 'move') setMarks(drag.before); setDrag(null); };
  const key = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); remove(sel); }
  };

  const s = size ? markSize(size.w, size.h) : null;
  const arrows = (drag?.mode === 'draw' ? [...marks, drag.mark] : marks).filter((m) => m.kind === 'arrow');
  const numbers = marks.filter((m) => m.kind === 'number');
  const toolButton = (value: Tool, label: string, icon: ReactNode, title: string) =>
    <Button aria-pressed={tool === value} className={tool === value ? 'annot-on' : ''} title={title} onClick={() => setTool(value)}>{icon} {label}</Button>;

  // body에 그린다: 바깥 창의 form 안에 있으면 설명 칸의 Enter가 이슈를 만들어 버린다
  return createPortal(<Dialog title="스크린샷에 표시" wide onClose={onClose} footer={<>
    <span className="muted small annot-foot">원본은 그대로 두고, 표시한 사본을 올립니다.</span>
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" onClick={() => onSave(marks)}>{marks.length ? '표시 넣기' : '표시 없이 두기'}</Button>
  </>}>
    <div className="annot" onKeyDown={key}>
      <div className="annot-tools" role="toolbar" aria-label="표시 도구">
        {toolButton('number', '번호', <span className="annot-num" aria-hidden="true">1</span>, '그림을 누르면 다음 번호를 찍습니다')}
        {toolButton('arrow', '화살표', <MoveUpRight size={15} />, '끌어서 화살표를 그립니다')}
        {toolButton('select', '옮기기', <MousePointer2 size={15} />, '찍은 표시를 골라 옮깁니다')}
        <span className="annot-gap" />
        <Button disabled={!past.length} onClick={undo} title="되돌리기 (Ctrl+Z)"><Undo2 size={15} /> 되돌리기</Button>
        <Button disabled={!sel} onClick={() => sel && remove(sel)} title="고른 표시 지우기 (Delete)"><Trash2 size={15} /> 지우기</Button>
        <Button disabled={!marks.length} onClick={() => { commit([]); setSel(null); }} title="표시를 모두 지웁니다"><Eraser size={15} /> 모두 지우기</Button>
      </div>
      <div className="annot-stage">
        {url && <div className="annot-pic">
          <img src={url} alt="표시할 스크린샷" draggable={false}
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => onError?.('이미지를 열지 못했습니다.')} />
          {size && s && <svg ref={svg} className={`annot-svg annot-${tool}`} viewBox={`0 0 ${size.w} ${size.h}`} tabIndex={0} role="group" aria-label="표시 영역"
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancelDrag}>
            {arrows.map((m) => <polygon key={m.id} data-mark={m.id} className={sel === m.id ? 'annot-sel' : ''}
              points={arrowPolygon(m, s).map((p) => p.join(',')).join(' ')}
              fill={MARK_COLOR} stroke={MARK_EDGE} strokeWidth={s.edge * 2} strokeLinejoin="round" paintOrder="stroke" />)}
            {numbers.map((m) => <g key={m.id} data-mark={m.id} className={sel === m.id ? 'annot-sel' : ''}>
              <circle cx={m.x} cy={m.y} r={s.r} fill={MARK_COLOR} stroke={MARK_EDGE} strokeWidth={s.edge * 2} paintOrder="stroke" />
              <text x={m.x} y={m.y} fill={MARK_EDGE} fontSize={s.font} fontWeight={700} textAnchor="middle" dominantBaseline="central">{numberOf(marks, m.id)}</text>
            </g>)}
          </svg>}
        </div>}
      </div>
      {numbers.length > 0 && <ol className="annot-notes" aria-label="번호별 설명">
        {numbers.map((m, i) => <li key={m.id} className={sel === m.id ? 'on' : ''}>
          <span className="annot-num" aria-hidden="true">{i + 1}</span>
          {/* 찍자마자 설명을 적을 수 있게 새 칸에 커서를 둔다. 적지 않고 계속 찍어도 된다 */}
          <input autoFocus value={m.note} maxLength={200} aria-label={`${i + 1}번 설명`} placeholder="설명 (선택)"
            onFocus={() => setSel(m.id)}
            onChange={(e) => setMarks(marks.map((x) => (x.id === m.id ? { ...x, note: e.target.value } : x)))} />
          <button type="button" className="shot-btn" aria-label={`${i + 1}번 지우기`} title="지우기" onClick={() => remove(m.id)}><Trash2 size={13} /></button>
        </li>)}
      </ol>}
    </div>
  </Dialog>, document.body);
}
