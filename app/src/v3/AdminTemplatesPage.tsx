// 관리자: 새 기획서 템플릿(추가·수정·삭제·끌어서 순서)과 직군 표시(이름·순서·숨김)
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { useDisciplineSettings, useDocTemplates } from '../lib/queries/v3';
import { DISCIPLINE } from '../lib/format';
import type { Discipline, DisciplineSetting, DocKind, DocTemplate } from '../lib/types';
import { ErrorBox, Loading, useAsk, useRun } from '../components/ui';
import { Badge, Button, Card, Dialog, IconButton } from '../components/ui/index';
import { outlineOf, TEMPLATE_ICONS, templateIcon } from './templates';
import '../styles/v3/templates.css';

type Draft = Pick<DocTemplate, 'name' | 'icon' | 'description' | 'kind' | 'body' | 'default_discipline' | 'hidden'> & { id?: number };
const EMPTY: Draft = { name: '', icon: 'file-text', description: '', kind: 'markdown', body: '', default_discipline: null, hidden: false };
const DISC_DEFAULT: Record<string, string> = { planning: '기획', dev: '개발', art3d: '3D 아트', common: '공통' };

export function AdminTemplatesPage() {
  const { isAdmin } = useAuth();
  const q = useDocTemplates();
  const qc = useQueryClient();
  const run = useRun();
  const ask = useAsk();
  const [rows, setRows] = useState<DocTemplate[]>([]);
  const [editing, setEditing] = useState<Draft | null>(null);
  useEffect(() => { if (q.data) setRows(q.data); }, [q.data]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const reload = () => qc.invalidateQueries({ queryKey: ['doc-templates'] });

  if (!isAdmin) return <div className="page"><ErrorBox error="관리자만 볼 수 있습니다." /></div>;

  const onDragEnd = async (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = rows.findIndex((r) => String(r.id) === e.active.id);
    const to = rows.findIndex((r) => String(r.id) === e.over!.id);
    const next = arrayMove(rows, from, to);
    setRows(next);
    const ok = await run(() => rpc('reorder_doc_templates', { p_ids: next.map((r) => r.id) }), '순서를 바꿨습니다.');
    if (ok === undefined) setRows(rows);
    void reload();
  };

  const remove = async (t: DocTemplate) => {
    const r = await ask({ title: `템플릿 “${t.name}” 삭제`, danger: true, confirm: '삭제',
      message: '이미 만든 기획서는 그대로 남습니다. 새 기획서 화면에서만 사라집니다. 잠시 숨기려면 “숨김”을 쓰세요.' });
    if (!r) return;
    await run(() => rpc('delete_doc_template', { p_id: t.id }), '템플릿을 삭제했습니다.');
    void reload();
  };

  return (
    <div className="page">
      <h1>템플릿·직군 설정</h1>
      <p className="muted">새 기획서 화면에 보이는 템플릿과 직군 이름을 정합니다. 바꾼 내용은 모든 사람에게 바로 적용됩니다.</p>
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--sp-3)', marginBottom: 'var(--sp-3)' }}>
          <h2 style={{ margin: 0 }}>새 기획서 템플릿</h2>
          <Button variant="primary" onClick={() => setEditing({ ...EMPTY })}><Plus size={15} /> 템플릿 추가</Button>
        </div>
        {q.isLoading ? <Loading /> : q.error ? <ErrorBox error="템플릿 표가 아직 없습니다. 서버에 v0.3 마이그레이션을 적용해야 합니다." /> : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void onDragEnd(e)}>
            <SortableContext items={rows.map((r) => String(r.id))} strategy={verticalListSortingStrategy}>
              <ul className="v3-tpl-admin-list" aria-label="템플릿 순서 (끌어서 바꾸기, 손잡이에서 스페이스·방향키도 가능)">
                {rows.map((t) => <TemplateRow key={t.id} t={t} onEdit={() => setEditing({ ...t })} onDelete={() => void remove(t)} />)}
              </ul>
            </SortableContext>
          </DndContext>
        )}
        <p className="muted small">“빈 기획서”는 항상 맨 앞에 있습니다. 캔버스 템플릿은 캔버스 기능이 켜져 있을 때만 보입니다.</p>
      </Card>
      <DisciplineCard />
      {editing && <TemplateEditor draft={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
    </div>
  );
}

function TemplateRow({ t, onEdit, onDelete }: { t: DocTemplate; onEdit: () => void; onDelete: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: String(t.id) });
  const Icon = templateIcon(t.icon);
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`v3-tpl-admin-row${t.hidden ? ' hidden-tpl' : ''}${isDragging ? ' dragging' : ''}`}>
      <button type="button" className="v3-tpl-admin-grip" aria-label={`${t.name} 순서 옮기기`} {...attributes} {...listeners}><GripVertical size={16} /></button>
      <span className="v3-tpl-icon" aria-hidden><Icon size={18} /></span>
      <span className="v3-tpl-admin-name">
        <b>{t.name} {t.kind === 'canvas' ? <Badge tone="info">캔버스</Badge> : <Badge>문서</Badge>}
          {t.hidden && <Badge tone="warn">숨김</Badge>}
          {t.default_discipline && <Badge>{DISCIPLINE[t.default_discipline]}</Badge>}</b>
        <small>{t.description || '설명 없음'}</small>
      </span>
      <span className="v3-tpl-admin-actions">
        <IconButton label={`${t.name} 수정`} onClick={onEdit}><Pencil size={15} /></IconButton>
        <IconButton label={`${t.name} 삭제`} onClick={onDelete}><Trash2 size={15} /></IconButton>
      </span>
    </li>
  );
}

function TemplateEditor({ draft, onClose, onSaved }: { draft: Draft; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState<Draft>(draft);
  const [saving, setSaving] = useState(false);
  const run = useRun();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const outline = useMemo(() => outlineOf(d.body), [d.body]);
  const save = async () => {
    if (!d.name.trim() || saving) return;
    setSaving(true);
    const p = { id: d.id ?? null, name: d.name.trim(), icon: d.icon, description: d.description, kind: d.kind,
      body: d.body, default_discipline: d.default_discipline ?? '', hidden: d.hidden };
    if (!d.id) delete (p as { id?: number | null }).id;
    const r = await run(() => rpc<number>('save_doc_template', { p }), d.id ? '템플릿을 고쳤습니다.' : '템플릿을 추가했습니다.');
    setSaving(false);
    if (r !== undefined) onSaved();
  };
  return (
    <Dialog wide title={d.id ? '템플릿 수정' : '템플릿 추가'} onClose={onClose} footer={<>
      <Button onClick={onClose}>취소</Button>
      <Button variant="primary" disabled={!d.name.trim() || saving} onClick={save}>저장</Button></>}>
      <div className="v3-tpl-edit">
        <div style={{ display: 'grid', gap: 'var(--sp-3)' }}>
          <label className="field">이름<input value={d.name} maxLength={60} onChange={(e) => set('name', e.target.value)} autoFocus /></label>
          <label className="field">한 줄 설명<input value={d.description} maxLength={200} onChange={(e) => set('description', e.target.value)} /></label>
          <div className="row gap">
            <label className="field">종류<select value={d.kind} onChange={(e) => set('kind', e.target.value as DocKind)}>
              <option value="markdown">문서 (마크다운)</option><option value="canvas">캔버스</option></select></label>
            <label className="field">기본 직군<select value={d.default_discipline ?? ''} onChange={(e) => set('default_discipline', (e.target.value || null) as Discipline | null)}>
              <option value="">지정 안 함</option>
              {Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className="check"><input type="checkbox" checked={d.hidden} onChange={(e) => set('hidden', e.target.checked)} /> 숨김</label>
          </div>
          {d.kind === 'markdown'
            ? <label className="field">기본 본문 (마크다운)<textarea value={d.body} onChange={(e) => set('body', e.target.value)} spellCheck={false}
              placeholder={'## 목적\n\n## 규칙\n'} /></label>
            : <p className="muted small">캔버스 템플릿은 빈 캔버스로 시작합니다. 기본으로 들어 있던 “UI 와이어프레임”은 앱이 틀을 그려 줍니다.</p>}
        </div>
        <div style={{ display: 'grid', gap: 'var(--sp-3)', alignContent: 'start' }}>
          <div className="field">아이콘
            <div className="v3-tpl-icon-pick" role="group" aria-label="아이콘">
              {Object.entries(TEMPLATE_ICONS).map(([k, { Icon, label }]) => (
                <button key={k} type="button" aria-pressed={d.icon === k} title={label} aria-label={label} onClick={() => set('icon', k)}><Icon size={18} /></button>
              ))}
            </div>
          </div>
          {d.kind === 'markdown' && <div className="v3-tpl-preview"><p className="v3-tpl-toc-title">목차 미리보기</p>
            {outline.length ? <ol className="v3-tpl-toc">{outline.map((o, i) => <li key={i} className={`lv${o.level}`}>{o.text}</li>)}</ol>
              : <p className="muted small">#, ##, ### 제목이 목차로 보입니다.</p>}</div>}
        </div>
      </div>
    </Dialog>
  );
}

function DisciplineCard() {
  const q = useDisciplineSettings();
  const qc = useQueryClient();
  const run = useRun();
  const [rows, setRows] = useState<DisciplineSetting[]>([]);
  useEffect(() => { if (q.data) setRows([...q.data].sort((a, b) => a.sort_order - b.sort_order)); }, [q.data]);
  const move = (i: number, dir: -1 | 1) => setRows((r) => { const j = i + dir; if (j < 0 || j >= r.length) return r; return arrayMove(r, i, j); });
  const dirty = JSON.stringify(rows) !== JSON.stringify([...(q.data ?? [])].sort((a, b) => a.sort_order - b.sort_order));
  const save = async () => {
    const p = rows.map((r, i) => ({ code: r.code, label: r.label.trim(), sort_order: (i + 1) * 10, hidden: r.hidden }));
    await run(() => rpc('save_discipline_settings', { p }), '직군 설정을 저장했습니다.');
    void qc.invalidateQueries({ queryKey: ['discipline-settings'] });
  };
  return (
    <Card>
      <h2>직군 표시</h2>
      <p className="muted small">이름과 순서를 바꾸거나 새 기획서에서 숨길 수 있습니다. 직군 종류를 새로 만드는 것은 지원하지 않습니다(문서·항목·AI 연결이 같은 코드를 씁니다).
        “기획”은 사용자 프로필에만 쓰입니다.</p>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error="직군 설정 표가 아직 없습니다." /> : <>
        <table className="v3-disc-table">
          <thead><tr><th>순서</th><th>코드</th><th>표시 이름</th><th>새 기획서에서 숨김</th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.code}>
              <td><IconButton label={`${r.label} 위로`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></IconButton>
                <IconButton label={`${r.label} 아래로`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></IconButton></td>
              <td><code>{r.code}</code> <span className="muted small">({DISC_DEFAULT[r.code]})</span></td>
              <td><input type="text" value={r.label} maxLength={20} aria-label={`${r.code} 표시 이름`}
                onChange={(e) => setRows((x) => x.map((y) => y.code === r.code ? { ...y, label: e.target.value } : y))} /></td>
              <td>{r.code === 'planning' ? <span className="muted small">해당 없음</span> : <input type="checkbox" checked={r.hidden} aria-label={`${r.code} 숨김`}
                onChange={(e) => setRows((x) => x.map((y) => y.code === r.code ? { ...y, hidden: e.target.checked } : y))} />}</td>
            </tr>))}</tbody>
        </table>
        <div className="row gap" style={{ marginTop: 'var(--sp-3)', justifyContent: 'flex-end' }}>
          <Button disabled={!dirty} onClick={() => q.data && setRows([...q.data].sort((a, b) => a.sort_order - b.sort_order))}>되돌리기</Button>
          <Button variant="primary" disabled={!dirty || rows.some((r) => !r.label.trim())} onClick={() => void save()}>저장</Button>
        </div>
      </>}
    </Card>
  );
}
