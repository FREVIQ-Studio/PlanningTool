import { BuildToolbarExtras } from '../components/BuildToolbarExtras';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useAllItems, useBuilds, useCategories, useChangeLog, useDocuments, useRefresh } from '../lib/queries';
import { ApiError, rpc } from '../lib/api';
import { DISCIPLINE, ITEM_STATUS, KIND, fmtDate, fmtDateTime } from '../lib/format';
import { canWriteBuild } from '../lib/perm';
import { shareText } from '../lib/shareCode';
import type { Build, BuildItem, Discipline, ItemStatus } from '../lib/types';
import { BuildStatusBadge, DisciplineBadge, Empty, ErrorBox, ItemStatusBadge, Loading, Modal, VersionBadge, useAsk, useReason, useRun, useToast } from '../components/ui';
import { ChangeList } from './HistoryPage';

export function BuildDetailPage() {
  const { id, cid } = useParams();
  const buildId = Number(id);
  const catId = cid ? Number(cid) : null;
  const builds = useBuilds();
  const cats = useCategories();
  const items = useAllItems();
  const { canEdit, isAdmin } = useAuth();
  const [tab, setTab] = useState<'items' | 'history' | 'snapshots'>('items');
  const [disc, setDisc] = useState<Discipline | 'all'>('all');
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [adding, setAdding] = useState(false);
  const [carry, setCarry] = useState(false);
  const ask = useAsk();
  const reason = useReason();
  const run = useRun();
  const refresh = useRefresh();
  const toast = useToast();
  const nav = useNavigate();

  const b = builds.data?.find((x) => x.id === buildId);
  const bcats = useMemo(() => (cats.data ?? []).filter((c) => c.build_id === buildId).sort((x, y) => x.sort_order - y.sort_order || x.id - y.id), [cats.data, buildId]);
  const bitems = useMemo(() => (items.data ?? []).filter((i) => i.build_id === buildId && (disc === 'all' || i.discipline === disc)), [items.data, buildId, disc]);

  if (builds.isLoading || cats.isLoading || items.isLoading) return <Loading />;
  if (builds.error) return <ErrorBox error={builds.error} />;
  if (!b) return <div className="page"><h2>빌드를 찾을 수 없습니다</h2></div>;

  const writable = canWriteBuild(b, canEdit, isAdmin);
  const groups = [
    ...bcats.filter((c) => !catId || c.id === catId).map((c) => ({ cat: c, items: bitems.filter((i) => i.category_id === c.id) })),
    ...(!catId ? [{ cat: null, items: bitems.filter((i) => !i.category_id) }] : []),
  ].filter((g) => g.cat || g.items.length);
  const openItems = (items.data ?? []).filter((i) => i.build_id === buildId && (i.status === 'todo' || i.status === 'in_progress'));
  const curCat = catId ? bcats.find((c) => c.id === catId) : null;

  const setStatus = async (status: string) => {
    let r: string | null = null;
    if (status === 'done') {
      r = await reason(`Build ${b.name} 완료`, <>완료하면 이 빌드의 항목·카테고리는 더 이상 바꿀 수 없습니다 (관리자만 되돌릴 수 있음). 완료 시점의 항목과 고정 버전이 이력에 스냅샷으로 남습니다.</>, '완료 사유');
      if (!r) return;
    } else if (status === 'active' && b.status === 'done') {
      r = await reason(`Build ${b.name} 되돌림`, '완료된 빌드를 개발 중으로 되돌립니다. 되돌린 뒤에는 관리자만 수정·재완료할 수 있습니다.', '되돌림 사유');
      if (!r) return;
    } else if (status === 'archived') {
      r = await reason(`Build ${b.name} 보관`, '보관한 빌드는 사이드바에서 숨겨집니다.', '보관 사유');
      if (!r) return;
    }
    try {
      const res = await rpc<{ status: string; warnings: string[] }>('set_build_status', { p_id: b.id, p_status: status, p_reason: r });
      toast('빌드 상태를 바꿨습니다.');
      res.warnings?.forEach((w) => toast(w, 'err'));
    } catch (e) {
      const err = e as ApiError;
      toast(err.message, 'err');
      if (status === 'done' && err.code === 'PT422' && openItems.length) {
        setSel(new Set(openItems.map((i) => i.id)));
        toast('미완료 항목을 선택해 두었습니다. [선택 항목 이관] 또는 상태를 "제외"로 바꾸세요.', 'err');
      }
    }
    refresh();
  };

  const editBuild = async () => {
    const r = await ask({ title: `Build ${b.name} 정보`, fields: [
      { name: 'title', label: '제목', initial: b.title },
      { name: 'description', label: '설명', type: 'textarea', initial: b.description },
      { name: 'target', label: '목표일', type: 'date', initial: b.target_date ?? '' },
    ] });
    if (!r) return;
    await run(() => rpc('update_build', { p_id: b.id, p_title: r.title, p_description: r.description, p_target_date: r.target || null }), '저장했습니다.');
    refresh();
  };
  const renameBuild = async () => {
    const r = await ask({ title: '빌드 이름 변경', fields: [
      { name: 'name', label: '새 이름', required: true, initial: b.name },
      { name: 'reason', label: '사유', type: 'textarea', required: true },
    ] });
    if (!r) return;
    await run(() => rpc('rename_build', { p_id: b.id, p_name: r.name, p_reason: r.reason }), '이름을 바꿨습니다.');
    refresh();
  };
  const deleteBuild = async () => {
    const r = await ask({ title: `Build ${b.name} 삭제`, message: '항목·카테고리가 없는 빌드만 삭제할 수 있습니다.', confirm: '삭제', danger: true });
    if (!r) return;
    const ok = await run(() => rpc('delete_build', { p_id: b.id }), '삭제했습니다.');
    if (ok !== undefined) { refresh(); nav('/builds'); }
  };
  const addCategory = async () => {
    const r = await ask({ title: '카테고리 추가', fields: [{ name: 'name', label: '이름', required: true }] });
    if (!r) return;
    await run(() => rpc('create_category', { p_build_id: b.id, p_name: r.name }), '카테고리를 만들었습니다.');
    refresh();
  };
  const renameCategory = async (cid2: number, name: string) => {
    const r = await ask({ title: '카테고리 이름 변경', fields: [{ name: 'name', label: '이름', required: true, initial: name }] });
    if (!r) return;
    await run(() => rpc('rename_category', { p_id: cid2, p_name: r.name }), '바꿨습니다.');
    refresh();
  };
  const deleteCategory = async (cid2: number, name: string) => {
    const r = await ask({ title: `카테고리 "${name}" 삭제`, message: '항목이 없는 카테고리만 삭제할 수 있습니다.', confirm: '삭제', danger: true });
    if (!r) return;
    await run(() => rpc('delete_category', { p_id: cid2 }), '삭제했습니다.');
    refresh();
  };

  const toggle = (iid: number) => { const s = new Set(sel); if (s.has(iid)) s.delete(iid); else s.add(iid); setSel(s); };

  return (
    <div className="page">
      <div className="crumbs"><Link to="/builds">빌드</Link> › <Link to={`/builds/${b.id}`}>Build {b.name}</Link>{curCat && <> › {curCat.name}</>}</div>
      <div className="page-head">
        <div>
          <h1>Build {b.name} <BuildStatusBadge s={b.status} />{b.first_done_at && b.status === 'active' && <span className="badge warn">되돌린 빌드 · 관리자만 수정</span>}</h1>
          <div className="muted">{b.title}{b.target_date && ` · 목표일 ${fmtDate(b.target_date)}`}{b.closed_at && ` · 완료 ${fmtDateTime(b.closed_at)}`}</div>
          {b.description && <p className="desc">{b.description}</p>}
        </div>
        <div className="actions">
          <BuildToolbarExtras build={b} />
          <button onClick={() => { navigator.clipboard.writeText(shareText(`Build ${b.name}`, { kind: 'build', name: b.name })); toast('공유 코드를 복사했습니다.'); }}>코드 복사</button>
          {canEdit && b.status === 'planned' && <button className="primary" onClick={() => setStatus('active')}>개발 시작</button>}
          {writable && b.status === 'active' && <button className="primary" onClick={() => setStatus('done')}>완료</button>}
          {isAdmin && b.status === 'done' && <button onClick={() => setStatus('active')}>되돌림</button>}
          {((isAdmin && b.status === 'done') || (canEdit && b.status === 'planned')) && <button onClick={() => setStatus('archived')}>보관</button>}
          {writable && <button onClick={editBuild}>정보 수정</button>}
          {writable && <button onClick={renameBuild}>이름 변경</button>}
          {isAdmin && <button className="danger" onClick={deleteBuild}>삭제</button>}
        </div>
      </div>

      <div className="tabs">
        <button className={tab === 'items' ? 'on' : ''} onClick={() => setTab('items')}>항목</button>
        <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>이 빌드 이력</button>
        <button className={tab === 'snapshots' ? 'on' : ''} onClick={() => setTab('snapshots')}>완료 스냅샷</button>
      </div>

      {tab === 'items' && (
        <>
          <div className="toolbar">
            <select value={disc} onChange={(e) => setDisc(e.target.value as Discipline | 'all')}>
              <option value="all">모든 직군</option>
              {Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            {writable && <button className="primary" onClick={() => setAdding(true)}>+ 항목 추가</button>}
            {writable && <button onClick={addCategory}>+ 카테고리</button>}
            {canEdit && sel.size > 0 && <button onClick={() => setCarry(true)}>선택 항목 이관 ({sel.size})</button>}
            {sel.size > 0 && <button className="link" onClick={() => setSel(new Set())}>선택 해제</button>}
          </div>
          {groups.length === 0 && <Empty>항목이 없습니다.{writable && ' [+ 항목 추가]로 기능·리소스를 넣으세요.'}</Empty>}
          {groups.map((g) => (
            <section key={g.cat?.id ?? 'none'} className="cat-block">
              <h3 className="cat-title">
                {g.cat ? <Link to={`/builds/${b.id}/categories/${g.cat.id}`}>{g.cat.name}</Link> : <span className="muted">카테고리 없음</span>}
                <span className="muted small"> {g.items.length}개</span>
                {writable && g.cat && <span className="cat-actions">
                  <button className="link" onClick={() => renameCategory(g.cat!.id, g.cat!.name)}>이름 변경</button>
                  <button className="link" onClick={() => deleteCategory(g.cat!.id, g.cat!.name)}>삭제</button>
                </span>}
              </h3>
              <ItemTable items={g.items} build={b} writable={writable} sel={sel} toggle={toggle} />
            </section>
          ))}
        </>
      )}
      {tab === 'history' && <BuildHistory buildId={b.id} />}
      {tab === 'snapshots' && <Snapshots buildId={b.id} />}

      {adding && <AddItemDialog build={b} cats={bcats} defaultCat={catId} onClose={() => setAdding(false)} />}
      {carry && <CarryDialog build={b} itemIds={[...sel]} onClose={(ok) => { setCarry(false); if (ok) setSel(new Set()); }} />}
    </div>
  );
}

function ItemTable({ items, build, writable, sel, toggle }: {
  items: BuildItem[]; build: Build; writable: boolean; sel: Set<number>; toggle: (id: number) => void;
}) {
  const run = useRun();
  const reason = useReason();
  const refresh = useRefresh();
  const { canEdit } = useAuth();
  const changeStatus = async (i: BuildItem, status: ItemStatus) => {
    let r: string | null = null;
    if (status === 'dropped') {
      r = await reason(`"${i.title}" 제외`, '이 빌드에서 하지 않기로 한 항목입니다. 다음 빌드에서 할 거라면 "이관"을 쓰세요.', '제외 사유');
      if (!r) return;
    }
    await run(() => rpc('update_item', { p_id: i.id, p_title: i.title, p_discipline: i.discipline, p_kind: i.kind, p_scope_note: i.scope_note, p_status: status, p_reason: r }));
    refresh();
  };
  if (!items.length) return <div className="muted small pad">항목 없음</div>;
  return (
    <table className="table items">
      <colgroup>{canEdit && <col style={{ width: 36 }} />}<col style={{ width: 96 }} /><col /><col style={{ width: 70 }} /><col style={{ width: '24%' }} /><col style={{ width: 170 }} /><col style={{ width: 130 }} /></colgroup>
      <thead><tr>{canEdit && <th className="w1" />}<th>직군</th><th>항목</th><th>종류</th><th>반영 범위</th><th>기획서 (고정 버전)</th><th>상태</th></tr></thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.id} className={`st-${i.status}`}>
            {canEdit && <td>{(i.status === 'todo' || i.status === 'in_progress') && build.status !== 'done' &&
              <input type="checkbox" checked={sel.has(i.id)} onChange={() => toggle(i.id)} aria-label="선택" />}</td>}
            <td><DisciplineBadge d={i.discipline} /></td>
            <td><Link to={`/items/${i.id}`}>{i.title}</Link>
              {i.carried_from_item_id && <span className="muted small"> ← 이관</span>}
              {i.carried_to_item_id && <Link className="small" to={`/items/${i.carried_to_item_id}`}> → 이관 대상</Link>}</td>
            <td>{KIND[i.kind]}</td>
            <td className="small">{i.scope_note}</td>
            <td>
              {i.document_id ? <>
                <VersionBadge v={i.pinned_version_no} />
                {i.is_outdated && <span className="badge new" title="원본에 더 최신 확정본이 있습니다">최신 v{i.latest_version_no}</span>}
              </> : <span className="badge ver-none">미연결</span>}
            </td>
            <td>
              {writable && i.status !== 'carried_over' ? (
                <select value={i.status} onChange={(e) => changeStatus(i, e.target.value as ItemStatus)} className={`status-sel is-${i.status}`}>
                  {(['todo', 'in_progress', 'done', 'dropped'] as ItemStatus[]).map((s) => <option key={s} value={s}>{ITEM_STATUS[s]}</option>)}
                </select>
              ) : <ItemStatusBadge s={i.status} />}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AddItemDialog({ build, cats, defaultCat, onClose }: {
  build: Build | null; cats: { id: number; name: string }[]; defaultCat?: number | null; onClose: () => void;
}) {
  const docs = useDocuments();
  const run = useRun();
  const refresh = useRefresh();
  const [f, setF] = useState({ title: '', discipline: 'dev', kind: 'feature', scope: '', cat: defaultCat ? String(defaultCat) : '', doc: '' });
  const [docQ, setDocQ] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const live = (docs.data ?? []).filter((d) => !d.deleted_at && (!docQ || d.title.includes(docQ)));
  const chosen = docs.data?.find((d) => String(d.id) === f.doc);
  const submit = async () => {
    const id = await run(() => rpc<number>('create_item', {
      p_build_id: build?.id ?? null, p_category_id: f.cat ? Number(f.cat) : null, p_title: f.title, p_discipline: f.discipline,
      p_kind: f.kind, p_scope_note: f.scope, p_document_id: f.doc ? Number(f.doc) : null,
    }), '항목을 추가했습니다.');
    if (id) { refresh(); onClose(); }
  };
  return (
    <Modal title={build ? `Build ${build.name}에 항목 추가` : '미배정 항목 추가'} onClose={onClose} wide footer={<>
      <button onClick={onClose}>취소</button><button className="primary" disabled={!f.title.trim()} onClick={submit}>추가</button></>}>
      <div className="form-grid">
        <label className="field"><span>항목 제목<em className="req">*</em></span><input autoFocus value={f.title} onChange={set('title')} /></label>
        <label className="field"><span>카테고리</span>
          <select value={f.cat} onChange={set('cat')} disabled={!build}><option value="">없음</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="field"><span>직군</span>
          <select value={f.discipline} onChange={set('discipline')}>{Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span>종류</span>
          <select value={f.kind} onChange={set('kind')}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <label className="field"><span>이 빌드에 반영할 범위</span><textarea rows={2} value={f.scope} onChange={set('scope')} placeholder="예: 1단계만, 걷기·달리기" /></label>
      <label className="field"><span>기획서 연결 (최신 확정본이 자동으로 고정됩니다)</span>
        <input placeholder="기획서 제목으로 찾기" value={docQ} onChange={(e) => setDocQ(e.target.value)} />
        <select size={6} value={f.doc} onChange={set('doc')}>
          <option value="">연결 안 함 (나중에 연결)</option>
          {live.map((d) => <option key={d.id} value={d.id}>DOC-{d.id} {d.title} — {d.latest_version_no ? `확정 v${d.latest_version_no}` : '확정 전 초안'}</option>)}
        </select>
      </label>
      {chosen && !chosen.latest_version_no && <div className="warn-line">이 기획서는 아직 확정본이 없어 버전이 고정되지 않습니다. 확정 후 항목 화면에서 고정하세요.</div>}
    </Modal>
  );
}

function CarryDialog({ build, itemIds, onClose }: { build: Build; itemIds: number[]; onClose: (ok: boolean) => void }) {
  const builds = useBuilds();
  const run = useRun();
  const refresh = useRefresh();
  const targets = (builds.data ?? []).filter((x) => x.id !== build.id && (x.status === 'planned' || x.status === 'active'));
  const [target, setTarget] = useState('');
  const [repin, setRepin] = useState(false);
  const [why, setWhy] = useState('');
  const submit = async () => {
    const r = await run(() => rpc('carry_over_items', { p_source_build_id: build.id, p_target_build_id: Number(target), p_item_ids: itemIds, p_repin_latest: repin, p_reason: why }),
      `${itemIds.length}개 항목을 이관했습니다.`);
    if (r !== undefined) { refresh(); onClose(true); }
  };
  return (
    <Modal title={`항목 ${itemIds.length}개 이관`} onClose={() => onClose(false)} footer={<>
      <button onClick={() => onClose(false)}>취소</button>
      <button className="primary" disabled={!target || !why.trim()} onClick={submit}>이관</button></>}>
      <p className="small">원래 항목은 이 빌드에 "이관됨"으로 남고(이력 보존), 대상 빌드에 같은 내용의 새 항목이 생깁니다. 같은 이름의 카테고리가 없으면 만들어집니다.</p>
      <label className="field"><span>대상 빌드</span>
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">선택</option>{targets.map((t) => <option key={t.id} value={t.id}>Build {t.name} ({t.status === 'planned' ? '예정' : '개발 중'})</option>)}
        </select></label>
      <label className="field check"><input type="checkbox" checked={repin} onChange={(e) => setRepin(e.target.checked)} /> 새 항목은 기획서의 최신 확정본으로 고정</label>
      <label className="field"><span>사유<em className="req">*</em></span><textarea rows={2} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
    </Modal>
  );
}

function BuildHistory({ buildId }: { buildId: number }) {
  const log = useChangeLog({ buildId });
  if (log.isLoading) return <Loading />;
  return <ChangeList rows={log.data ?? []} />;
}

function Snapshots({ buildId }: { buildId: number }) {
  const log = useChangeLog({ buildId });
  const snaps = (log.data ?? []).filter((r) => r.action === 'complete');
  if (log.isLoading) return <Loading />;
  if (!snaps.length) return <Empty>완료 기록이 없습니다.</Empty>;
  return (
    <>
      {snaps.map((s) => {
        const items = ((s.data?.snapshot as Array<Record<string, unknown>>) ?? []);
        return (
          <section key={s.id} className="card">
            <h3>{fmtDateTime(s.at)} · {s.actor_name} · {s.summary}</h3>
            {s.reason && <p className="small">사유: {s.reason}</p>}
            <table className="table">
              <thead><tr><th>카테고리</th><th>항목</th><th>직군</th><th>상태</th><th>기획서</th><th>고정 버전</th></tr></thead>
              <tbody>{items.map((it, k) => (
                <tr key={k}>
                  <td>{String(it.category ?? '')}</td>
                  <td>{it.item_id ? <Link to={`/items/${it.item_id}`}>{String(it.title ?? '')}</Link> : String(it.title ?? '')}</td>
                  <td>{DISCIPLINE[it.discipline as Discipline] ?? String(it.discipline ?? '')}</td>
                  <td>{ITEM_STATUS[it.status as ItemStatus] ?? String(it.status ?? '')}</td>
                  <td>{it.document_id ? <Link to={`/docs/${it.document_id}`}>DOC-{String(it.document_id)}</Link> : '–'}</td>
                  <td>{it.pinned_version ? (it.document_id ? <Link to={`/docs/${it.document_id}/v/${it.pinned_version}`}>v{String(it.pinned_version)}</Link> : `v${it.pinned_version}`) : '–'}</td>
                </tr>))}
              </tbody>
            </table>
          </section>
        );
      })}
    </>
  );
}
