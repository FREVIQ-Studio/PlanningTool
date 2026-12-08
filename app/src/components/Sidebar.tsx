import { useMemo, useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useAllItems, useBuilds, useCategories, useRefresh, useUnassigned } from '../lib/queries';
import { rpc } from '../lib/api';
import { recentMark } from '../lib/format';
import type { Build, BuildItem, Category } from '../lib/types';
import { DisciplineDot, useAsk, useRun } from './ui';
import { canWriteBuild } from '../lib/perm';
import { TreeBadgeSlot } from './TreeBadgeProvider';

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
    if (id) { refresh(); nav(`/builds/${id}`); }
  };

  const move = async (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => {
    await run(() => rpc(fn, { p_id: id, p_direction: dir }));
    refresh();
  };

  return (
    <nav className="sidebar" aria-label="계층 탐색">
      <NavLink to="/unassigned">미배정 {unassigned.data && unassigned.data.length > 0 && <span className="count">{unassigned.data.length}</span>}</NavLink>
      <NavLink to="/docs">기획서 라이브러리</NavLink>
      <NavLink to="/builds">빌드 관리</NavLink>
      <div className="side-sep">빌드</div>
      <div className="tree">
        {(builds.data ?? []).filter((b) => b.status !== 'archived').map((b, idx) => (
          <BuildNode key={b.id} b={b} data={byBuild.get(b.id)} open={open[`b${b.id}`] ?? idx < 2}
            isOpen={(k, d) => open[k] ?? d} toggle={toggle} canEdit={canWriteBuild(b, canEdit, isAdmin)} move={move} />
        ))}
      </div>
      {canEdit && <button className="side-add" onClick={newBuild}>+ 빌드</button>}
    </nav>
  );
}

function BuildNode({ b, data, open, isOpen, toggle, canEdit, move }: {
  b: Build; data?: { cats: Category[]; items: BuildItem[] }; open: boolean;
  isOpen: (k: string, def: boolean) => boolean; toggle: (k: string, def: boolean) => void; canEdit: boolean;
  move: (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => void;
}) {
  const cats = [...(data?.cats ?? [])].sort((x, y) => x.sort_order - y.sort_order || x.id - y.id);
  const items = data?.items ?? [];
  const loose = items.filter((i) => !i.category_id);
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
          {cats.map((c, ci) => {
            const key = `c${c.id}`;
            const co = isOpen(key, true);
            const its = items.filter((i) => i.category_id === c.id).sort((x, y) => x.sort_order - y.sort_order || x.id - y.id);
            return (
              <div key={c.id} className="tnode">
                <div className="trow cat-row">
                  <button className="caret" onClick={() => toggle(key, true)}>{co ? '▾' : '▸'}</button>
                  <NavLink to={`/builds/${b.id}/categories/${c.id}`} className="tlabel">{c.name}</NavLink>
                  <TreeBadgeSlot kind="category" id={c.id} />
                  {canEdit && <span className="arrows">
                    <button disabled={ci === 0} onClick={() => move('move_category', c.id, 'up')}>↑</button>
                    <button disabled={ci === cats.length - 1} onClick={() => move('move_category', c.id, 'down')}>↓</button>
                  </span>}
                </div>
                {co && <div className="tchildren">{its.map((i, ii) => <ItemRow key={i.id} i={i} canEdit={canEdit} first={ii === 0} last={ii === its.length - 1} move={move} />)}</div>}
              </div>
            );
          })}
          {loose.length > 0 && (
            <div className="tnode">
              <div className="trow cat-row muted"><span className="caret" />카테고리 없음</div>
              <div className="tchildren">{loose.map((i, ii) => <ItemRow key={i.id} i={i} canEdit={canEdit} first={ii === 0} last={ii === loose.length - 1} move={move} />)}</div>
            </div>
          )}
          {cats.length === 0 && items.length === 0 && <div className="trow muted small">항목 없음</div>}
        </div>
      )}
    </div>
  );
}

function ItemRow({ i, canEdit, first, last, move }: {
  i: BuildItem; canEdit: boolean; first: boolean; last: boolean;
  move: (fn: 'move_item' | 'move_category', id: number, dir: 'up' | 'down') => void;
}) {
  const mark = recentMark(i.created_at, i.updated_at);
  return (
    <div className={`trow item-row st-${i.status}`}>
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
