import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, GripVertical, PenTool, Plus } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useItemCounts, useDocuments, useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { CreateDocumentModal } from '../components/CreateDocumentModal';
import { DISCIPLINE, fmtDateTime } from '../lib/format';
import { recentMarkFor, seenAtOf, useSeenMap } from '../lib/seenMarks';
import type { Discipline, DocumentRow } from '../lib/types';
import { ancestors, childMap, loadCollapsed, saveCollapsed } from '../lib/docTree';
import { ErrorBox, Loading, PublishBadge, VersionBadge, useRun } from '../components/ui';
import { Badge, Button, Card, EmptyState, Segmented } from '../components/ui/index';
import { DocCheckToggle, docCheckInfo, needsMyCheck, useDocChecks } from '../v053/docChecks';
import { FavoriteButton, useFavorites } from '../docs/favorites';
import '../v054/changes.css';

// 목록 스크롤 위치: 기획서를 열었다가 뒤로·목록으로 돌아오면 그 자리로 (v0.5.4, 이번 실행 동안)
let savedScroll = 0;
export function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
  }
  return null;
}

export function DocsPage() {
  const docs = useDocuments();
  const items = useItemCounts();
  const seen = useSeenMap();
  const checks = useDocChecks();
  const favs = useFavorites();
  const { canEdit, isAdmin, profile } = useAuth();
  const [disc, setDisc] = useState<Discipline | 'all'>('all');
  const [state, setState] = useState<'all' | 'fav' | 'draft' | 'changes' | 'unlinked' | 'unchecked' | 'deleted'>('all');
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [q, setQ] = useState('');
  const [search, setSearch] = useSearchParams();
  const [parent, setParent] = useState<DocumentRow | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => loadCollapsed());
  const run = useRun();
  const refresh = useRefresh();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  // 카드 보기에서 들어간 폴더(상위 기획서). 주소에 남겨 뒤로 가기로 상위에 돌아간다.
  const folderParam = search.get('folder');
  const folderId = folderParam && /^[1-9]\d{0,14}$/.test(folderParam) ? Number(folderParam) : null;
  const withParams = (patch: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries(patch)) { if (v === null) next.delete(k); else next.set(k, v); }
    setSearch(next, { replace });
  };
  const create = (parentDoc: DocumentRow | null) => { setParent(parentDoc); withParams({ create: '1' }); };
  const close = () => withParams({ create: null }, true);
  const openFolder = (id: number | null) => withParams({ folder: id === null ? null : String(id) });
  const toggle = (id: number) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    saveCollapsed(next);
    return next;
  });
  const linked = useMemo(() => new Set((items.data ?? []).map((i) => i.document_id).filter(Boolean)), [items.data]);
  const all = docs.data ?? [];
  const match = (d: DocumentRow) =>
    (disc === 'all' || d.discipline === disc) && (!q || d.title.includes(q))
    && (state === 'deleted' ? !!d.deleted_at : !d.deleted_at)
    && (state !== 'fav' || favs.includes(d.id))
    && (state !== 'draft' || d.publish_state === 'draft')
    && (state !== 'changes' || d.publish_state === 'published_with_changes')
    && (state !== 'unlinked' || !linked.has(d.id))
    && (state !== 'unchecked' || needsMyCheck(docCheckInfo(checks.data, d.id, profile?.id)));
  const filtering = disc !== 'all' || q || state !== 'all';
  const pageRef = useRef<HTMLDivElement>(null);
  const ready = !docs.isLoading && !docs.error;
  useLayoutEffect(() => {
    const scroller = ready ? scrollParent(pageRef.current) : null;
    if (!scroller) return;
    scroller.scrollTop = savedScroll;
    const keep = () => { savedScroll = scroller.scrollTop; };
    scroller.addEventListener('scroll', keep, { passive: true });
    return () => scroller.removeEventListener('scroll', keep);
  }, [ready]);

  if (docs.isLoading) return <Loading />;
  if (docs.error) return <ErrorBox error={docs.error} />;

  const tree = childMap(all);
  const byId = new Map(all.map((d) => [d.id, d] as const));
  const children = (pid: number | null) => tree.get(pid) ?? [];
  // 하위 전체(손자까지): 상위 확인 버튼이 하위까지 한 번에 확인·해제한다 (v0.5.4)
  const subtree = (id: number) => {
    const out: number[] = [];
    const stack = [id];
    while (stack.length) for (const c of children(stack.pop()!)) { out.push(c.id); stack.push(c.id); }
    return out;
  };
  const staleMine = (id: number) => docCheckInfo(checks.data, id, profile?.id).mine === 'stale';
  const rootDocs = children(null);
  const rows = filtering ? all.filter(match) : rootDocs;
  const pathOf = (d: DocumentRow) => ancestors(byId, d);
  const folder = folderId !== null ? byId.get(folderId) ?? null : null;
  const folderPath = folder ? [...pathOf(folder), folder] : [];

  const onRootDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = rootDocs.findIndex((d) => String(d.id) === active.id);
    const newIdx = rootDocs.findIndex((d) => String(d.id) === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    // 상위가 삭제돼 최상위에 보이는 하위는 순서 바꾸기에서 뺀다 (실제 상위가 따로 있다)
    const nextIds = arrayMove(rootDocs, oldIdx, newIdx).filter((d) => d.parent_id === null).map((d) => d.id);
    const res = await run(() => rpc('reorder_documents', { p_parent_id: null, p_ids: nextIds }), '기획서 순서를 바꿨습니다.');
    if (res !== undefined) refresh('document');
  };

  const lib: LibCtxValue = { canEdit, filtering: Boolean(filtering), collapsed, toggle, children, subtree, staleMine, pathOf, seen, linked, checks: checks.data, create, openFolder };

  const cardRows = filtering ? rows : folder ? children(folder.id) : rootDocs;

  return (
    <div className="page" ref={pageRef}>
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
          <option value="all">전체</option><option value="fav">즐겨찾기</option><option value="draft">확정 전 초안</option><option value="changes">작성 중 변경 있음</option>
          <option value="unlinked">빌드 연결 없음</option>{!checks.error && <option value="unchecked">확인 안 함</option>}{isAdmin && <option value="deleted">삭제된 기획서</option>}
        </select>
      </div>

      {viewMode === 'cards' && !filtering && folder && (
        <nav className="crumbs b-folder-crumbs" aria-label="폴더 경로">
          <button type="button" className="link" onClick={() => openFolder(null)}>전체</button>
          {folderPath.map((p, i) => <span key={p.id}> › {i === folderPath.length - 1
            ? <b aria-current="location">{p.title}</b>
            : <button type="button" className="link" onClick={() => openFolder(p.id)}>{p.title}</button>}</span>)}
          {canEdit && <> · <button type="button" className="link" onClick={() => create(folder)}>+ 이 폴더에 하위</button></>}
        </nav>
      )}
      <LibCtx.Provider value={lib}>
      {(viewMode === 'cards' ? cardRows.length === 0 : rows.length === 0) ? (
        <EmptyState>표시할 기획서가 없습니다.</EmptyState>
      ) : viewMode === 'cards' ? (
        <div className="b-doc-grid">
          {cardRows.map((d) => <DocCard key={d.id} d={d} />)}
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void onRootDragEnd(e)}>
          <SortableContext items={rootDocs.map((d) => String(d.id))} strategy={verticalListSortingStrategy}>
            <div className="ui-table-wrap">
              <table className="table">
                <thead><tr><th>제목</th><th title="내 확인 여부 · 확인한 팀원 수">확인</th><th>코드 · 직군</th><th>상태</th><th>최신 확정</th><th>빌드</th><th>마지막 수정</th><th /></tr></thead>
                <tbody>{rows.map((d, i) => <Row key={d.id} d={d} depth={0} guides={[]} last={i === rows.length - 1} />)}</tbody>
              </table>
            </div>
          </SortableContext>
        </DndContext>
      )}
      </LibCtx.Provider>
    </div>
  );
}

// 목록 행·카드는 페이지 밖의 고정 컴포넌트로 둔다 (v0.5.4). 페이지 안에서 정의하면 다시 그릴 때마다 컴포넌트 종류가 바뀌어
// 모든 행이 다시 만들어지고(확인 체크·접기 한 번에도), 그 사이 목록 스크롤이 맨 위로 튀었다.
interface LibCtxValue {
  canEdit: boolean; filtering: boolean; collapsed: Set<number>; toggle: (id: number) => void;
  children: (pid: number | null) => DocumentRow[]; subtree: (id: number) => number[]; staleMine: (id: number) => boolean;
  pathOf: (d: DocumentRow) => DocumentRow[]; seen: ReturnType<typeof useSeenMap>; linked: Set<number | null>;
  checks: ReturnType<typeof useDocChecks>['data']; create: (parent: DocumentRow | null) => void; openFolder: (id: number | null) => void;
}
const LibCtx = createContext<LibCtxValue | null>(null);
const useLib = () => useContext(LibCtx)!;

function KindIcon({ kind }: { kind?: string }) {
return kind === 'canvas' ? <PenTool size={14} aria-label="캔버스" /> : <FileText size={14} aria-label="마크다운" />;
}

function KindOrFolder({ d, open }: { d: DocumentRow; open?: boolean }) {
  const { children } = useLib();
  const n = children(d.id).length;
  if (!n) return <KindIcon kind={d.kind} />;
  return open ? <FolderOpen size={14} className="b-tree-folder" aria-label="하위 기획서 있음" /> : <Folder size={14} className="b-tree-folder" aria-label="하위 기획서 있음" />;
}
function PathHint({ d }: { d: DocumentRow }) {
  const { pathOf } = useLib();
  const path = pathOf(d);
  return path.length ? <span className="b-tree-path small muted" title={path.map((p) => p.title).join(' › ')}>{path.map((p) => p.title).join(' › ')} ›</span> : null;
}

// guides[i]: i번째 상위 단계의 세로선을 이 행에서도 이어 그릴지 (그 단계에 아래 형제가 남아 있으면 true)
function Row({ d, depth, guides, last }: { d: DocumentRow; depth: number; guides: boolean[]; last: boolean }) {
  const { canEdit, filtering, collapsed, toggle, children, subtree, staleMine, seen, linked, checks, create } = useLib();
  const mark = recentMarkFor(d.created_at, d.updated_at, seenAtOf(seen, 'document', d.id));
  const draggable = depth === 0 && d.parent_id === null;
  const sortable = useSortable({ id: String(d.id), disabled: !canEdit || Boolean(filtering) || !draggable });
  const style = depth === 0 ? { transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition } : undefined;
  const kids = filtering ? [] : children(d.id);
  const open = kids.length > 0 && !collapsed.has(d.id);
  return (
    <>
      <tr ref={depth === 0 ? sortable.setNodeRef : undefined} style={style} className={[depth > 0 && 'b-tree-child', staleMine(d.id) && 'v054-row-stale'].filter(Boolean).join(' ') || undefined}>
        <td className="b-tree-cell">
          <span className="b-tree-line">
            {/* 끌기 손잡이 자리를 하위 행에도 두어 안내선이 상위의 화살표 아래에서 내려오게 맞춘다 */}
            {canEdit && !filtering && !draggable && <span className="b-tree-handle-space" aria-hidden />}
            {guides.map((g, i) => <span key={i} className={`b-tree-guide${g ? ' on' : ''}`} aria-hidden />)}
            {depth > 0 && <span className={`b-tree-elbow${last ? ' last' : ''}`} aria-hidden />}
            {canEdit && !filtering && draggable && (
              <button type="button" className="b-drag-handle" aria-label={`${d.title} 순서 이동`} {...sortable.attributes} {...sortable.listeners}>
                <GripVertical size={14} />
              </button>
            )}
            {kids.length > 0
              ? <button type="button" className="b-tree-toggle" aria-expanded={open} aria-label={`${d.title} 하위 ${open ? '접기' : '펼치기'}`} onClick={() => toggle(d.id)}>
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              : !filtering && <span className="b-tree-toggle-space" aria-hidden />}
            {filtering ? <KindIcon kind={d.kind} /> : <KindOrFolder d={d} open={open} />}
            {filtering && <PathHint d={d} />}
            <Link to={`/docs/${d.id}`} className={kids.length ? 'b-tree-folder-title' : undefined}>{d.title}</Link>
            {kids.length > 0 && <span className="b-tree-count muted small">({kids.length})</span>}
            {d.is_ai_author && <Badge tone="info">AI</Badge>}
            {mark && <span className={`mark m-${mark}`}>{mark}</span>}
            {!d.deleted_at && <FavoriteButton docId={d.id} title={d.title} />}
          </span>
        </td>
        <td className="v053-check-col"><DocCheckToggle docId={d.id} title={d.title} map={checks} tree={d.deleted_at ? undefined : subtree(d.id)} /></td>
        <td className="muted small">DOC-{d.id} · {DISCIPLINE[d.discipline]}</td>
        <td><PublishBadge s={d.publish_state} /></td>
        <td><VersionBadge v={d.latest_version_no} draft /></td>
        <td className="small">{linked.has(d.id) ? '빌드 연결' : <span className="muted">연결 없음</span>}</td>
        <td className="small muted">{fmtDateTime(d.updated_at)} {d.updated_by_name ?? d.created_by_name}</td>
        <td>{canEdit && !filtering && <button className="link" onClick={() => create(d)}>+ 하위</button>}</td>
      </tr>
      {open && kids.map((c, i) => <Row key={c.id} d={c} depth={depth + 1} guides={depth > 0 ? [...guides, !last] : guides} last={i === kids.length - 1} />)}
    </>
  );
}

function DocCard({ d }: { d: DocumentRow }) {
  const { filtering, children, subtree, staleMine, checks, openFolder } = useLib();
  const n = filtering ? 0 : children(d.id).length;
  const head: ReactNode = (
    <div className="b-build-card-head">
      <span className="row gap">{n ? <Folder size={14} className="b-tree-folder" aria-hidden /> : <KindIcon kind={d.kind} />}<span className="muted small">DOC-{d.id} · {DISCIPLINE[d.discipline]}</span></span>
      <div className="row gap">
        <DocCheckToggle docId={d.id} title={d.title} map={checks} tree={d.deleted_at ? undefined : subtree(d.id)} />
        {!d.deleted_at && <FavoriteButton docId={d.id} title={d.title} />}
        {d.is_ai_author && <Badge tone="info">AI</Badge>}
        <PublishBadge s={d.publish_state} />
      </div>
    </div>
  );
  if (n) {
    return (
      <Card className={`b-doc-card b-folder-card${staleMine(d.id) ? ' v054-card-stale' : ''}`}>
        {head}
        <button type="button" className="b-folder-open" onClick={() => openFolder(d.id)} aria-label={`${d.title} 폴더 열기, 하위 ${n}개`}>
          <span className="b-folder-title">{d.title}</span> <span className="muted small">하위 {n}개 ›</span>
        </button>
        <div className="row gap" style={{ justifyContent: 'space-between' }}>
          <Link to={`/docs/${d.id}`} className="small">문서 열기</Link>
          <span className="muted small">{fmtDateTime(d.updated_at)}</span>
        </div>
      </Card>
    );
  }
  return (
    <Card className={`b-doc-card${staleMine(d.id) ? ' v054-card-stale' : ''}`}>
      {head}
      {filtering && <PathHint d={d} />}
      <Link to={`/docs/${d.id}`} style={{ fontWeight: 700, fontSize: 15 }}>{d.title}</Link>
      <div className="row gap" style={{ justifyContent: 'space-between' }}>
        <VersionBadge v={d.latest_version_no} draft />
        <span className="muted small">{fmtDateTime(d.updated_at)}</span>
      </div>
    </Card>
  );
}

