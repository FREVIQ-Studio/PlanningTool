import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, GripVertical, PenTool, Plus, Upload } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useItemCounts, useDocuments, useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { CreateDocumentModal } from '../components/CreateDocumentModal';
import { DISCIPLINE, fmtDateTime } from '../lib/format';
import { recentMarkFor, seenAtOf, useSeenMap } from '../lib/seenMarks';
import type { Discipline, DocumentRow } from '../lib/types';
import { ancestors, canReparent, childMap, loadCollapsed, planDocDrop, resolveDropIntent, saveCollapsed, type DocDropMode } from '../lib/docTree';
import { importDroppedFiles } from '../lib/docDrop';
import { ErrorBox, Loading, PublishBadge, VersionBadge, useRun, useToast } from '../components/ui';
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

const DOC_DND_MIME = 'application/x-folio-doc';

function hasFiles(e: DragEvent): boolean {
  const types = Array.from(e.dataTransfer?.types ?? []);
  return types.includes('Files') || (e.dataTransfer?.files?.length ?? 0) > 0;
}

function readDraggedDocId(e: DragEvent, current: number | null): number | null {
  if (current !== null) return current;
  const raw = e.dataTransfer?.getData(DOC_DND_MIME);
  if (!raw || !/^[1-9]\d{0,14}$/.test(raw)) return null;
  return Number(raw);
}

type DropIndicator =
  | { kind: 'row'; id: number; mode: DocDropMode; files?: boolean }
  | { kind: 'root'; files?: boolean }
  | { kind: 'crumb'; id: number | null; files?: boolean }
  | { kind: 'grid'; files: true };

export function DocsPage() {
  const docs = useDocuments();
  const items = useItemCounts();
  const seen = useSeenMap();
  const checks = useDocChecks();
  const favs = useFavorites();
  const { canEdit, isAdmin, profile, sync } = useAuth();
  const [disc, setDisc] = useState<Discipline | 'all'>('all');
  const [state, setState] = useState<'all' | 'fav' | 'draft' | 'changes' | 'unlinked' | 'unchecked' | 'deleted'>('all');
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [q, setQ] = useState('');
  const [search, setSearch] = useSearchParams();
  const [parent, setParent] = useState<DocumentRow | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => loadCollapsed());
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [fileDragging, setFileDragging] = useState(false);
  const [dropTarget, setDropTarget] = useState<DropIndicator | null>(null);
  const [importing, setImporting] = useState(false);
  const fileDragDepth = useRef(0);
  const run = useRun();
  const toast = useToast();
  const refresh = useRefresh();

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
  const expandFolder = (id: number | null) => {
    if (id === null) return;
    setCollapsed((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      saveCollapsed(next);
      return next;
    });
  };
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
  const dndEnabled = canEdit && !filtering && !importing;

  const clearDrag = () => {
    fileDragDepth.current = 0;
    setDraggingId(null);
    setFileDragging(false);
    setDropTarget(null);
  };

  const handleDocDrop = async (sourceId: number | null, targetId: number | null, mode: DocDropMode) => {
    clearDrag();
    if (!canEdit || filtering || sourceId === null) return;
    const source = byId.get(sourceId);
    if (!source) return;
    const plan = planDocDrop(all, sourceId, targetId, mode);
    if (plan.kind === 'noop') return;

    if (plan.kind === 'reparent') {
      const targetDoc = plan.targetParentId !== null ? byId.get(plan.targetParentId) : null;
      const msg = targetDoc ? `“${source.title}”을(를) “${targetDoc.title}” 아래로 옮겼습니다.` : `“${source.title}”을(를) 최상위로 옮겼습니다.`;
      const res = await run(() => rpc('update_document_meta', {
        p_id: plan.docId,
        p_parent_id: plan.targetParentId,
        p_discipline: source.discipline,
      }), msg);
      if (res !== undefined) {
        expandFolder(plan.targetParentId);
        refresh('document');
      }
      return;
    }

    if (plan.parentChanged) {
      const moved = await run(() => rpc('update_document_meta', {
        p_id: plan.docId,
        p_parent_id: plan.targetParentId,
        p_discipline: source.discipline,
      }));
      if (moved === undefined) return;
      expandFolder(plan.targetParentId);
    }
    const reordered = await run(() => rpc('reorder_documents', {
      p_parent_id: plan.targetParentId,
      p_ids: plan.orderIds,
    }), plan.parentChanged ? `“${source.title}” 위치를 옮겼습니다.` : '기획서 순서를 바꿨습니다.');
    if (reordered !== undefined || plan.parentChanged) refresh('document');
  };

  const handleFileDrop = async (files: File[], targetDoc: DocumentRow | null) => {
    clearDrag();
    if (!canEdit || !files.length || importing) return;
    const targetParentId = targetDoc?.id ?? null;
    const discipline: Discipline = targetDoc?.discipline ?? 'common';
    const storageBlocked = !isAdmin && (sync?.usage_level === 'limit' || sync?.usage_level === 'danger');
    setImporting(true);
    try {
      const result = await importDroppedFiles(files, targetParentId, discipline, { storageBlocked });
      if (result.addedIds.length > 0) {
        expandFolder(targetParentId);
        refresh('document');
        const where = targetDoc ? `“${targetDoc.title}” 폴더에` : '최상위에';
        toast(`${where} 파일 ${result.addedIds.length}개를 추가했습니다.`);
      }
      if (result.failed.length > 0) {
        const first = result.failed[0];
        const extra = result.failed.length > 1 ? ` 외 ${result.failed.length - 1}건` : '';
        toast(`${first.name}: ${first.error}${extra}`, 'err');
      }
    } finally {
      setImporting(false);
    }
  };

  const onPageDragEnter = (e: DragEvent) => {
    if (!dndEnabled || !hasFiles(e)) return;
    fileDragDepth.current += 1;
    setFileDragging(true);
  };
  const onPageDragLeave = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    fileDragDepth.current = Math.max(0, fileDragDepth.current - 1);
    if (fileDragDepth.current === 0) {
      setFileDragging(false);
      setDropTarget(null);
    }
  };
  const onPageDragOver = (e: DragEvent) => {
    if (!dndEnabled || !hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const showRootDropBar = dndEnabled && viewMode === 'list' && (draggingId !== null || fileDragging);
  const canDropToRoot = draggingId !== null ? canReparent(all, draggingId, null) : fileDragging;

  const onRootBarDragOver = (e: DragEvent) => {
    if (!dndEnabled) return;
    if (hasFiles(e)) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      setDropTarget({ kind: 'root', files: true });
      return;
    }
    const sourceId = readDraggedDocId(e, draggingId);
    if (sourceId !== null && canReparent(all, sourceId, null)) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget({ kind: 'root' });
    }
  };
  const onRootBarDrop = (e: DragEvent) => {
    if (!dndEnabled) return;
    if (hasFiles(e)) {
      e.preventDefault();
      e.stopPropagation();
      void handleFileDrop(Array.from(e.dataTransfer.files), null);
      return;
    }
    const sourceId = readDraggedDocId(e, draggingId);
    if (sourceId !== null) {
      e.preventDefault();
      e.stopPropagation();
      void handleDocDrop(sourceId, null, 'into');
    }
  };

  const crumbDropProps = (targetDoc: DocumentRow | null) => {
    const id = targetDoc?.id ?? null;
    const active = dropTarget?.kind === 'crumb' && dropTarget.id === id;
    return {
      className: `link${active ? ' b-drop-crumb' : ''}`,
      onDragOver: (e: DragEvent) => {
        if (!dndEnabled) return;
        if (hasFiles(e)) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
          setDropTarget({ kind: 'crumb', id, files: true });
          return;
        }
        const sourceId = readDraggedDocId(e, draggingId);
        if (sourceId !== null && canReparent(all, sourceId, id)) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          setDropTarget({ kind: 'crumb', id });
        }
      },
      onDragLeave: () => {
        if (dropTarget?.kind === 'crumb' && dropTarget.id === id) setDropTarget(null);
      },
      onDrop: (e: DragEvent) => {
        if (!dndEnabled) return;
        if (hasFiles(e)) {
          e.preventDefault();
          e.stopPropagation();
          void handleFileDrop(Array.from(e.dataTransfer.files), targetDoc);
          return;
        }
        const sourceId = readDraggedDocId(e, draggingId);
        if (sourceId !== null) {
          e.preventDefault();
          e.stopPropagation();
          void handleDocDrop(sourceId, id, 'into');
        }
      },
    };
  };

  const lib: LibCtxValue = {
    canEdit, filtering: Boolean(filtering), dndEnabled, all, collapsed, toggle, children, subtree, staleMine, pathOf, seen, linked,
    checks: checks.data, create, openFolder, draggingId, dropTarget,
    setDraggingId, setDropTarget, clearDrag, onDocDrop: handleDocDrop, onFileDrop: handleFileDrop,
  };

  const cardRows = filtering ? rows : folder ? children(folder.id) : rootDocs;

  return (
    <div
      className="page"
      ref={pageRef}
      onDragEnter={onPageDragEnter}
      onDragLeave={onPageDragLeave}
      onDragOver={onPageDragOver}
    >
      <div className="page-head">
        <div>
          <h1>기획서 라이브러리</h1>
          <p className="muted small">기획서 원본은 하나입니다. 문서를 끌어 다른 문서(상위 폴더)에 넣거나, PC 파일을 폴더 위로 끌어 바로 추가할 수 있습니다.</p>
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

      {importing && <div className="banner info" role="status">파일을 기획서로 추가하는 중…</div>}

      {viewMode === 'cards' && !filtering && folder && (
        <nav className="crumbs b-folder-crumbs" aria-label="폴더 경로">
          <button type="button" onClick={() => openFolder(null)} {...crumbDropProps(null)}>전체</button>
          {folderPath.map((p, i) => <span key={p.id}> › {i === folderPath.length - 1
            ? <b aria-current="location" {...crumbDropProps(p)} className={dropTarget?.kind === 'crumb' && dropTarget.id === p.id ? 'b-drop-crumb' : undefined}>{p.title}</b>
            : <button type="button" onClick={() => openFolder(p.id)} {...crumbDropProps(p)}>{p.title}</button>}</span>)}
          {canEdit && <> · <button type="button" className="link" onClick={() => create(folder)}>+ 이 폴더에 하위</button></>}
        </nav>
      )}
      {showRootDropBar && (
        <div
          className={`b-root-dropzone${dropTarget?.kind === 'root' ? ' b-drop-over' : ''}${!canDropToRoot ? ' b-drop-disabled' : ''}`}
          role="region"
          aria-label="최상위 폴더로 이동 또는 파일 추가"
          onDragOver={onRootBarDragOver}
          onDragLeave={() => { if (dropTarget?.kind === 'root') setDropTarget(null); }}
          onDrop={onRootBarDrop}
        >
          <Upload size={14} aria-hidden />
          <span>{fileDragging
            ? '여기에 파일을 놓으면 최상위(루트)에 추가합니다'
            : canDropToRoot
              ? '여기에 놓으면 최상위(루트)로 이동합니다'
              : '이미 최상위에 있는 문서입니다. 다른 문서 위로 끌어 하위로 넣으세요.'}</span>
        </div>
      )}
      <LibCtx.Provider value={lib}>
      {(viewMode === 'cards' ? cardRows.length === 0 : rows.length === 0) ? (
        <div
          className={dropTarget?.kind === 'grid' ? 'b-empty-drop b-drop-over' : 'b-empty-drop'}
          onDragOver={(e) => {
            if (!dndEnabled || !hasFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
            setDropTarget({ kind: 'grid', files: true });
          }}
          onDragLeave={() => { if (dropTarget?.kind === 'grid') setDropTarget(null); }}
          onDrop={(e) => {
            if (!dndEnabled || !hasFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            void handleFileDrop(Array.from(e.dataTransfer.files), viewMode === 'cards' ? folder : null);
          }}
        >
          <EmptyState>표시할 기획서가 없습니다.{dndEnabled ? ' PC 파일을 여기에 끌어 놓아 추가할 수 있습니다.' : ''}</EmptyState>
        </div>
      ) : viewMode === 'cards' ? (
        <div
          className={`b-doc-grid${dropTarget?.kind === 'grid' ? ' b-grid-drop-over' : ''}`}
          onDragOver={(e) => {
            if (!dndEnabled || !hasFiles(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (dropTarget?.kind !== 'row' && dropTarget?.kind !== 'crumb') setDropTarget({ kind: 'grid', files: true });
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target && dropTarget?.kind === 'grid') setDropTarget(null);
          }}
          onDrop={(e) => {
            if (!dndEnabled || !hasFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            void handleFileDrop(Array.from(e.dataTransfer.files), folder);
          }}
        >
          {cardRows.map((d) => <DocCard key={d.id} d={d} />)}
        </div>
      ) : (
        <div
          className="ui-table-wrap"
          onDrop={(e) => {
            if (!dndEnabled || !hasFiles(e)) return;
            e.preventDefault();
            void handleFileDrop(Array.from(e.dataTransfer.files), null);
          }}
        >
          <table className="table">
            <thead><tr><th>제목</th><th title="내 확인 여부 · 확인한 팀원 수">확인</th><th>코드 · 직군</th><th>상태</th><th>최신 확정</th><th>빌드</th><th>마지막 수정</th><th /></tr></thead>
            <tbody>{rows.map((d, i) => <Row key={d.id} d={d} depth={0} guides={[]} last={i === rows.length - 1} />)}</tbody>
          </table>
        </div>
      )}
      </LibCtx.Provider>
    </div>
  );
}

// 목록 행·카드는 페이지 밖의 고정 컴포넌트로 둔다 (v0.5.4). 페이지 안에서 정의하면 다시 그릴 때마다 컴포넌트 종류가 바뀌어
// 모든 행이 다시 만들어지고(확인 체크·접기 한 번에도), 그 사이 목록 스크롤이 맨 위로 튀었다.
interface LibCtxValue {
  canEdit: boolean; filtering: boolean; dndEnabled: boolean; all: DocumentRow[];
  collapsed: Set<number>; toggle: (id: number) => void;
  children: (pid: number | null) => DocumentRow[]; subtree: (id: number) => number[]; staleMine: (id: number) => boolean;
  pathOf: (d: DocumentRow) => DocumentRow[]; seen: ReturnType<typeof useSeenMap>; linked: Set<number | null>;
  checks: ReturnType<typeof useDocChecks>['data']; create: (parent: DocumentRow | null) => void; openFolder: (id: number | null) => void;
  draggingId: number | null; dropTarget: DropIndicator | null;
  setDraggingId: (id: number | null) => void; setDropTarget: (t: DropIndicator | null) => void;
  clearDrag: () => void;
  onDocDrop: (sourceId: number | null, targetId: number | null, mode: DocDropMode) => Promise<void>;
  onFileDrop: (files: File[], targetDoc: DocumentRow | null) => Promise<void>;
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
  const {
    canEdit, filtering, dndEnabled, all, collapsed, toggle, children, subtree, staleMine, seen, linked, checks, create,
    draggingId, dropTarget, setDraggingId, setDropTarget, clearDrag, onDocDrop, onFileDrop,
  } = useLib();
  const mark = recentMarkFor(d.created_at, d.updated_at, seenAtOf(seen, 'document', d.id));
  const kids = filtering ? [] : children(d.id);
  const open = kids.length > 0 && !collapsed.has(d.id);
  const isRowOver = dropTarget?.kind === 'row' && dropTarget.id === d.id;
  const rowDropMode = isRowOver ? dropTarget.mode : null;

  const computeMode = (e: DragEvent<HTMLTableRowElement>): DocDropMode => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect || rect.height <= 0) return 'into';
    return resolveDropIntent((e.clientY - rect.top) / rect.height);
  };

  const onDragStart = (e: DragEvent<HTMLTableRowElement>) => {
    if (!dndEnabled) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(DOC_DND_MIME, String(d.id));
    e.dataTransfer.setData('text/plain', d.title);
    setDraggingId(d.id);
  };

  const onDragOver = (e: DragEvent<HTMLTableRowElement>) => {
    if (!dndEnabled) return;
    if (hasFiles(e)) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      if (!isRowOver || dropTarget.mode !== 'into' || !dropTarget.files) {
        setDropTarget({ kind: 'row', id: d.id, mode: 'into', files: true });
      }
      return;
    }
    const sourceId = readDraggedDocId(e, draggingId);
    if (sourceId === null) return;
    const mode = computeMode(e);
    const plan = planDocDrop(all, sourceId, d.id, mode);
    if (plan.kind === 'noop') {
      e.dataTransfer.dropEffect = 'none';
      if (isRowOver) setDropTarget(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (!isRowOver || dropTarget.mode !== mode || dropTarget.files) {
      setDropTarget({ kind: 'row', id: d.id, mode });
    }
  };

  const onDragLeave = (e: DragEvent<HTMLTableRowElement>) => {
    if (isRowOver && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDropTarget(null);
    }
  };

  const onDrop = (e: DragEvent<HTMLTableRowElement>) => {
    if (!dndEnabled) return;
    if (hasFiles(e)) {
      e.preventDefault();
      e.stopPropagation();
      void onFileDrop(Array.from(e.dataTransfer.files), d);
      return;
    }
    const sourceId = readDraggedDocId(e, draggingId);
    if (sourceId === null) return;
    e.preventDefault();
    e.stopPropagation();
    const mode = isRowOver ? dropTarget.mode : computeMode(e);
    void onDocDrop(sourceId, d.id, mode);
  };

  const rowClass = [
    depth > 0 && 'b-tree-child',
    staleMine(d.id) && 'v054-row-stale',
    draggingId === d.id && 'b-dragging',
    rowDropMode === 'into' && 'b-drop-into',
    rowDropMode === 'before' && 'b-drop-before',
    rowDropMode === 'after' && 'b-drop-after',
  ].filter(Boolean).join(' ') || undefined;

  return (
    <>
      <tr
        draggable={dndEnabled}
        onDragStart={onDragStart}
        onDragEnd={clearDrag}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={rowClass}
      >
        <td className="b-tree-cell">
          <span className="b-tree-line">
            {guides.map((g, i) => <span key={i} className={`b-tree-guide${g ? ' on' : ''}`} aria-hidden />)}
            {depth > 0 && <span className={`b-tree-elbow${last ? ' last' : ''}`} aria-hidden />}
            {dndEnabled && (
              <span className="b-drag-handle" aria-label={`${d.title} 끌어서 이동`} title="끌어서 순서 변경 또는 폴더 안으로 이동">
                <GripVertical size={14} />
              </span>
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
            {rowDropMode === 'into' && <span className="b-drop-hint">{dropTarget?.files ? '여기에 파일 추가' : '하위로 이동'}</span>}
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
  const {
    filtering, dndEnabled, all, children, subtree, staleMine, checks, openFolder,
    draggingId, dropTarget, setDraggingId, setDropTarget, clearDrag, onDocDrop, onFileDrop,
  } = useLib();
  const n = filtering ? 0 : children(d.id).length;
  const isOver = dropTarget?.kind === 'row' && dropTarget.id === d.id && dropTarget.mode === 'into';

  const dragProps = dndEnabled ? {
    draggable: true,
    onDragStart: (e: DragEvent<HTMLDivElement>) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(DOC_DND_MIME, String(d.id));
      e.dataTransfer.setData('text/plain', d.title);
      setDraggingId(d.id);
    },
    onDragEnd: clearDrag,
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (hasFiles(e)) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        if (!isOver || !dropTarget.files) setDropTarget({ kind: 'row', id: d.id, mode: 'into', files: true });
        return;
      }
      const sourceId = readDraggedDocId(e, draggingId);
      if (sourceId === null) return;
      if (!canReparent(all, sourceId, d.id)) {
        e.dataTransfer.dropEffect = 'none';
        if (isOver) setDropTarget(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      if (!isOver || dropTarget.files) setDropTarget({ kind: 'row', id: d.id, mode: 'into' });
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (isOver && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null);
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      if (hasFiles(e)) {
        e.preventDefault();
        e.stopPropagation();
        void onFileDrop(Array.from(e.dataTransfer.files), d);
        return;
      }
      const sourceId = readDraggedDocId(e, draggingId);
      if (sourceId === null) return;
      e.preventDefault();
      e.stopPropagation();
      void onDocDrop(sourceId, d.id, 'into');
    },
  } : {};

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
  const cardStateClass = [
    staleMine(d.id) && 'v054-card-stale',
    draggingId === d.id && 'b-dragging',
    isOver && 'b-drop-into',
  ].filter(Boolean).join(' ');

  if (n) {
    return (
      <div {...dragProps}>
        <Card className={`b-doc-card b-folder-card${cardStateClass ? ` ${cardStateClass}` : ''}`}>
          {head}
          <button type="button" className="b-folder-open" onClick={() => openFolder(d.id)} aria-label={`${d.title} 폴더 열기, 하위 ${n}개`}>
            <span className="b-folder-title">{d.title}</span> <span className="muted small">하위 {n}개 ›</span>
          </button>
          {isOver && <span className="b-drop-hint">{dropTarget?.files ? '여기에 파일 추가' : '이 폴더로 이동'}</span>}
          <div className="row gap" style={{ justifyContent: 'space-between' }}>
            <Link to={`/docs/${d.id}`} className="small">문서 열기</Link>
            <span className="muted small">{fmtDateTime(d.updated_at)}</span>
          </div>
        </Card>
      </div>
    );
  }
  return (
    <div {...dragProps}>
      <Card className={`b-doc-card${cardStateClass ? ` ${cardStateClass}` : ''}`}>
        {head}
        {filtering && <PathHint d={d} />}
        <Link to={`/docs/${d.id}`} style={{ fontWeight: 700, fontSize: 15 }}>{d.title}</Link>
        {isOver && <span className="b-drop-hint">{dropTarget?.files ? '여기에 파일 추가' : '하위로 이동'}</span>}
        <div className="row gap" style={{ justifyContent: 'space-between' }}>
          <VersionBadge v={d.latest_version_no} draft />
          <span className="muted small">{fmtDateTime(d.updated_at)}</span>
        </div>
      </Card>
    </div>
  );
}
