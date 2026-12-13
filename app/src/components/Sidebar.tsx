import { useMemo, useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useAllItems, useBuildItems, useBuilds, useCategories, useRefresh, useUnassigned } from '../lib/queries';
import { rpc } from '../lib/api';
import { recentMarkFor, seenAtOf, useSeenMap } from '../lib/seenMarks';
import type { Build, BuildItem, Category } from '../lib/types';
import { DisciplineDot, useAsk, useRun } from './ui';
import { canWriteBuild } from '../lib/perm';
import { TreeBadgeSlot } from './TreeBadgeProvider';
import { FavoriteDocs } from '../docs/favorites';

function loadOpen(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem('sidebar-open') ?? '{}'); } catch { return {}; }
}

export function Sidebar() {
  const { canEdit, isAdmin } = useAuth();
  const builds = useBuilds();
  const cats = useCategories();
  const items = useAllItems();
  const unassigned = useUnassigned();
  const [open, setOpen] = useState<Record<string, boolean>>(loadOpen);
  const ask = useAsk();
  const run = useRun();
  const refresh = useRefresh();
  const nav = useNavigate();

  const toggle = (k: string, def: boolean) => {
    const next = { ...open, [k]: !(open[k] ?? def) };
    setOpen(next);
    try { localStorage.setItem('sidebar-open', JSON.stringify(next)); } catch { /* 무시 */ }
  };

  const byBuild = useMemo(() => {
    const m = new Map<number, { cats: Category[]; items: BuildItem[] }>();
    for (const b of builds.data ?? []) m.set(b.id, { cats: [], items: [] });
    for (const c of cats.data ?? []) m.get(c.build_id)?.cats.push(c);
    for (const i of items.data ?? []) if (i.build_id) m.get(i.build_id)?.items.push(i);
    return m;
  }, [builds.data, cats.data, items.data]);

  const newBuild = async () => {
    const latest = builds.data?.[0];
    const r = await ask({
      title: '새 빌드', fields: [
        { name: 'name', label: '빌드 이름 (예: 0.0.4, 0.1.0-hotfix)', required: true },
        { name: 'title', label: '제목' },
        { name: 'target', label: '목표일', type: 'date' },
        ...(latest ? [{ name: 'copy', label: `${latest.name}의 카테고리 복사`, type: 'checkbox' as const, initial: true }] : []),
      ],
    });
    if (!r) return;
    const id = await run(() => rpc<number>('create_build', {
      p_name: r.name, p_title: r.title || '', p_description: '', p_target_date: r.target || null,
      p_copy_categories_from: r.copy && latest ? latest.id : null,
    }), '빌드를 만들었습니다.');
    if (id) { refresh(['build', 'category', 'item']); nav(`/builds/${id}`); }
  };

  const move = async (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => {
    await run(() => rpc(fn, { p_id: id, p_direction: dir }));
    refresh(['build', 'category', 'item']);
  };

  const reorderCats = async (buildId: number, ids: number[]) => {
    const r = await run(() => rpc('reorder_categories', { p_build_id: buildId, p_ids: ids }));
    if (r !== undefined) refresh(['build', 'category', 'item']);
  };

  const reorderItems = async (buildId: number, categoryId: number | null, ids: number[]) => {
    const r = await run(() => rpc('reorder_items', { p_build_id: buildId, p_category_id: categoryId, p_ids: ids }));
    if (r !== undefined) refresh(['build', 'category', 'item']);
  };

  return (
    <nav className="sidebar" aria-label="계층 탐색">
      <NavLink to="/unassigned">미배정 {unassigned.data && unassigned.data.length > 0 && <span className="count">{unassigned.data.length}</span>}</NavLink>
      <NavLink to="/docs">기획서 라이브러리</NavLink>
      <NavLink to="/builds">빌드 관리</NavLink>
      <NavLink to="/issues">이슈 보드</NavLink>
      <FavoriteDocs />
      <div className="side-sep">빌드</div>
      <div className="tree">
        {(builds.data ?? []).filter((b) => b.status !== 'archived').map((b, idx) => (
          <BuildNode key={b.id} b={b} data={byBuild.get(b.id)} open={open[`b${b.id}`] ?? idx < 2}
            isOpen={(k, d) => open[k] ?? d} toggle={toggle} canEdit={canWriteBuild(b, canEdit, isAdmin)}
            move={move} reorderCats={reorderCats} reorderItems={reorderItems} />
        ))}
      </div>
      {canEdit && <button className="side-add" onClick={newBuild}>+ 빌드</button>}
    </nav>
  );
}

function BuildNode({ b, data, open, isOpen, toggle, canEdit, move, reorderCats, reorderItems }: {
  b: Build; data?: { cats: Category[]; items: BuildItem[] }; open: boolean;
  isOpen: (k: string, def: boolean) => boolean; toggle: (k: string, def: boolean) => void; canEdit: boolean;
  move: (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => void;
  reorderCats: (buildId: number, ids: number[]) => void;
  reorderItems: (buildId: number, categoryId: number | null, ids: number[]) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const cats = [...(data?.cats ?? [])].sort((x, y) => x.sort_order - y.sort_order || x.id - y.id);
  // 완료·보관 빌드의 항목은 펼칠 때만 받는다 (v0.4.0)
  const closed = b.status === 'done' || b.status === 'archived';
  const lazy = useBuildItems(closed && open ? b.id : null);
  const items = closed ? lazy.data ?? [] : data?.items ?? [];
  const loose = items.filter((i) => !i.category_id).sort((x, y) => x.sort_order - y.sort_order || x.id - y.id);

  const onCatDrag = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIdx = cats.findIndex((c) => `sc:${c.id}` === active.id);
    const newIdx = cats.findIndex((c) => `sc:${c.id}` === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    reorderCats(b.id, arrayMove(cats, oldIdx, newIdx).map((c) => c.id));
  };

  return (
    <div className="tnode">
      <div className="trow build-row">
        <button className="caret" onClick={() => toggle(`b${b.id}`, open)}>{open ? '▾' : '▸'}</button>
        <NavLink to={`/builds/${b.id}`} className="tlabel">Build {b.name}</NavLink>
        <TreeBadgeSlot kind="build" id={b.id} />
        <span className={`sdot bs-${b.status}`} title={b.status} />
      </div>
      {open && (
        <div className="tchildren">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onCatDrag}>
            <SortableContext items={cats.map((c) => `sc:${c.id}`)} strategy={verticalListSortingStrategy}>
              {cats.map((c, ci) => {
                const key = `c${c.id}`;
                const co = isOpen(key, true);
                const its = items.filter((i) => i.category_id === c.id).sort((x, y) => x.sort_order - y.sort_order || x.id - y.id);
                return (
                  <SortableCategoryRow
                    key={c.id} b={b} c={c} ci={ci} total={cats.length} open={co}
                    toggle={() => toggle(key, true)} items={its} canEdit={canEdit}
                    move={move} reorderItems={(ids) => reorderItems(b.id, c.id, ids)}
                  />
                );
              })}
            </SortableContext>
          </DndContext>
          {loose.length > 0 && (
            <div className="tnode">
              <div className="trow cat-row muted"><span className="caret" />카테고리 없음</div>
              <SortableItemsList items={loose} canEdit={canEdit} move={move} reorder={(ids) => reorderItems(b.id, null, ids)} />
            </div>
          )}
          {cats.length === 0 && items.length === 0 && <div className="trow muted small">항목 없음</div>}
        </div>
      )}
    </div>
  );
}

function SortableCategoryRow({ b, c, ci, total, open, toggle, items, canEdit, move, reorderItems }: {
  b: Build; c: Category; ci: number; total: number; open: boolean; toggle: () => void;
  items: BuildItem[]; canEdit: boolean;
  move: (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => void;
  reorderItems: (ids: number[]) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: `sc:${c.id}`, disabled: !canEdit });
  const style = { transform: CSS.Transform.toString(transform), transition };
  return (
    <div ref={setNodeRef} style={style} className="tnode">
      <div className="trow cat-row">
        {canEdit && (
          <button type="button" className="b-drag-handle" aria-label={`${c.name} 이동`} {...attributes} {...listeners}>
            <GripVertical size={12} />
          </button>
        )}
        <button className="caret" onClick={toggle}>{open ? '▾' : '▸'}</button>
        <NavLink to={`/builds/${b.id}/categories/${c.id}`} className="tlabel">{c.name}</NavLink>
        <TreeBadgeSlot kind="category" id={c.id} />
        {canEdit && <span className="arrows">
          <button disabled={ci === 0} onClick={() => move('move_category', c.id, 'up')}>↑</button>
          <button disabled={ci === total - 1} onClick={() => move('move_category', c.id, 'down')}>↓</button>
        </span>}
      </div>
      {open && <SortableItemsList items={items} canEdit={canEdit} move={move} reorder={reorderItems} />}
    </div>
  );
}

function SortableItemsList({ items, canEdit, move, reorder }: {
  items: BuildItem[]; canEdit: boolean;
  move: (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => void;
  reorder: (ids: number[]) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIdx = items.findIndex((i) => `si:${i.id}` === active.id);
    const newIdx = items.findIndex((i) => `si:${i.id}` === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    reorder(arrayMove(items, oldIdx, newIdx).map((i) => i.id));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={items.map((i) => `si:${i.id}`)} strategy={verticalListSortingStrategy}>
        <div className="tchildren">
          {items.map((i, ii) => <ItemRow key={i.id} i={i} canEdit={canEdit} first={ii === 0} last={ii === items.length - 1} move={move} />)}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function ItemRow({ i, canEdit, first, last, move }: {
  i: BuildItem; canEdit: boolean; first: boolean; last: boolean;
  move: (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: `si:${i.id}`, disabled: !canEdit });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const seen = useSeenMap();
  const mark = recentMarkFor(i.created_at, i.updated_at, seenAtOf(seen, 'item', i.id));
  return (
    <div ref={setNodeRef} style={style} className={`trow item-row st-${i.status}`}>
      {canEdit && (
        <button type="button" className="b-drag-handle" aria-label={`${i.title} 이동`} {...attributes} {...listeners}>
          <GripVertical size={11} />
        </button>
      )}
      <DisciplineDot d={i.discipline} />
      <NavLink to={`/items/${i.id}`} className="tlabel" title={i.title}>{i.pinned_title ?? i.title}</NavLink>
      <TreeBadgeSlot kind="item" id={i.id} />
      {i.pinned_version_no ? <span className="vmini">v{i.pinned_version_no}</span> : <span className="vmini none">–</span>}
      {i.is_outdated && <span className="vmini new" title={`최신 확정 v${i.latest_version_no}`}>↑</span>}
      {mark && <span className={`mark m-${mark}`}>{mark}</span>}
      {canEdit && <span className="arrows">
        <button disabled={first} onClick={() => move('move_item', i.id, 'up')}>↑</button>
        <button disabled={last} onClick={() => move('move_item', i.id, 'down')}>↓</button>
      </span>}
    </div>
  );
}
