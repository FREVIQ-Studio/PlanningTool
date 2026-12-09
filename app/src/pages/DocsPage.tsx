import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { FileText, GripVertical, PenTool, Plus } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useItemCounts, useDocuments, useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { CreateDocumentModal } from '../components/CreateDocumentModal';
import { DISCIPLINE, fmtDateTime } from '../lib/format';
import { recentMarkFor, seenAtOf, useSeenMap } from '../lib/seenMarks';
import type { Discipline, DocumentRow } from '../lib/types';
import { DisciplineDot, ErrorBox, Loading, PublishBadge, VersionBadge, useRun } from '../components/ui';
import { Badge, Button, Card, EmptyState, Segmented } from '../components/ui/index';

export function DocsPage() {
  const docs = useDocuments();
  const items = useItemCounts();
  const seen = useSeenMap();
  const { canEdit, isAdmin } = useAuth();
  const [disc, setDisc] = useState<Discipline | 'all'>('all');
  const [state, setState] = useState<'all' | 'draft' | 'changes' | 'unlinked' | 'deleted'>('all');
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [q, setQ] = useState('');
  const [search, setSearch] = useSearchParams();
  const [parent, setParent] = useState<DocumentRow | null>(null);
  const run = useRun();
  const refresh = useRefresh();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const create = (parentDoc: DocumentRow | null) => { setParent(parentDoc); setSearch({ create: '1' }); };
  const close = () => setSearch({}, { replace: true });
  const linked = useMemo(() => new Set((items.data ?? []).map((i) => i.document_id).filter(Boolean)), [items.data]);
  const all = docs.data ?? [];
  const match = (d: DocumentRow) =>
    (disc === 'all' || d.discipline === disc) && (!q || d.title.includes(q))
    && (state === 'deleted' ? !!d.deleted_at : !d.deleted_at)
    && (state !== 'draft' || d.publish_state === 'draft')
    && (state !== 'changes' || d.publish_state === 'published_with_changes')
    && (state !== 'unlinked' || !linked.has(d.id));
  const filtering = disc !== 'all' || q || state !== 'all';

  if (docs.isLoading) return <Loading />;
  if (docs.error) return <ErrorBox error={docs.error} />;

  const children = (pid: number | null) => all.filter((d) => d.parent_id === pid && !d.deleted_at).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const rootDocs = children(null);
  const rows = filtering ? all.filter(match) : rootDocs;

  const onRootDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = rootDocs.findIndex((d) => String(d.id) === active.id);
    const newIdx = rootDocs.findIndex((d) => String(d.id) === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const nextIds = arrayMove(rootDocs, oldIdx, newIdx).map((d) => d.id);
    const res = await run(() => rpc('reorder_documents', { p_parent_id: null, p_ids: nextIds }), '기획서 순서를 바꿨습니다.');
    if (res !== undefined) refresh('document');
  };

  const KindIcon = ({ kind }: { kind?: string }) => kind === 'canvas' ? <PenTool size={14} aria-label="캔버스" /> : <FileText size={14} aria-label="마크다운" />;

  const Row = ({ d, depth }: { d: DocumentRow; depth: number }) => {
    const mark = recentMarkFor(d.created_at, d.updated_at, seenAtOf(seen, 'document', d.id));
    const sortable = useSortable({ id: String(d.id), disabled: !canEdit || Boolean(filtering) || depth > 0 });
    const style = depth === 0 ? { transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition } : undefined;
    return (
      <>
        <tr ref={depth === 0 ? sortable.setNodeRef : undefined} style={style}>
          <td style={{ paddingLeft: 8 + depth * 20 }}>
            <span className="row gap">
              {canEdit && !filtering && depth === 0 && (
                <button type="button" className="b-drag-handle" aria-label={`${d.title} 순서 이동`} {...sortable.attributes} {...sortable.listeners}>
                  <GripVertical size={14} />
                </button>
              )}
              <DisciplineDot d={d.discipline} />
              <KindIcon kind={d.kind} />
              <Link to={`/docs/${d.id}`}>{d.title}</Link>
              {d.is_ai_author && <Badge tone="info">AI</Badge>}
              {mark && <span className={`mark m-${mark}`}>{mark}</span>}
            </span>
          </td>
          <td className="muted small">DOC-{d.id}</td>
          <td><PublishBadge s={d.publish_state} /></td>
          <td><VersionBadge v={d.latest_version_no} draft /></td>
          <td className="small">{linked.has(d.id) ? '빌드 연결' : <span className="muted">연결 없음</span>}</td>
          <td className="small muted">{fmtDateTime(d.updated_at)} {d.updated_by_name ?? d.created_by_name}</td>
          <td>{canEdit && !filtering && <button className="link" onClick={() => create(d)}>+ 하위</button>}</td>
        </tr>
        {!filtering && children(d.id).map((c) => <Row key={c.id} d={c} depth={depth + 1} />)}
      </>
    );
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>기획서 라이브러리</h1>
          <p className="muted small">기획서 원본은 하나입니다. 빌드에는 확정한 버전이 고정되고, 원본을 고쳐도 지난 빌드의 고정 버전은 바뀌지 않습니다.</p>
        </div>
        <div className="actions">
          <Segmented label="보기 방식" options={[{ value: 'list', label: '목록' }, { value: 'cards', label: '카드' }]} value={viewMode} onChange={setViewMode} />
          {canEdit && <Button variant="primary" onClick={() => create(null)}><Plus size={16} /> 새 기획서</Button>}
        </div>
      </div>
      {canEdit && search.get('create') === '1' && <CreateDocumentModal parent={parent} onClose={close} />}
      <div className="b-filter-bar">
        <input placeholder="제목으로 찾기" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={disc} onChange={(e) => setDisc(e.target.value as Discipline | 'all')}>
          <option value="all">모든 직군</option>{Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={state} onChange={(e) => setState(e.target.value as typeof state)}>
          <option value="all">전체</option><option value="draft">확정 전 초안</option><option value="changes">작성 중 변경 있음</option>
          <option value="unlinked">빌드 연결 없음</option>{isAdmin && <option value="deleted">삭제된 기획서</option>}
        </select>
      </div>

      {rows.length === 0 ? (
        <EmptyState>표시할 기획서가 없습니다.</EmptyState>
      ) : viewMode === 'cards' ? (
        <div className="b-doc-grid">
          {(filtering ? rows : all.filter((d) => !d.deleted_at)).map((d) => (
            <Card key={d.id} className="b-doc-card">
              <div className="b-build-card-head">
                <span className="row gap"><DisciplineDot d={d.discipline} /><KindIcon kind={d.kind} /><span className="muted small">DOC-{d.id}</span></span>
                <div className="row gap">
                  {d.is_ai_author && <Badge tone="info">AI</Badge>}
                  <PublishBadge s={d.publish_state} />
                </div>
              </div>
              <Link to={`/docs/${d.id}`} style={{ fontWeight: 700, fontSize: 15 }}>{d.title}</Link>
              <div className="row gap" style={{ justifyContent: 'space-between' }}>
                <VersionBadge v={d.latest_version_no} draft />
                <span className="muted small">{fmtDateTime(d.updated_at)}</span>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void onRootDragEnd(e)}>
          <SortableContext items={rootDocs.map((d) => String(d.id))} strategy={verticalListSortingStrategy}>
            <div className="ui-table-wrap">
              <table className="table">
                <thead><tr><th>제목</th><th>코드</th><th>상태</th><th>최신 확정</th><th>빌드</th><th>마지막 수정</th><th /></tr></thead>
                <tbody>{rows.map((d) => <Row key={d.id} d={d} depth={0} />)}</tbody>
              </table>
            </div>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}
