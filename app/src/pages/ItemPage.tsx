import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMarkSeen } from '../lib/seenMarks';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { useBuilds, useCategories, useChangeLog, useDocuments, useItem, useRefresh, useRevision, useRevisionByVersion, useRevisionList } from '../lib/queries';
import { rpc } from '../lib/api';
import { DISCIPLINE, ITEM_STATUS, KIND, fmtDateTime } from '../lib/format';
import { canWriteBuild } from '../lib/perm';
import { shareCode, shareText } from '../lib/shareCode';
import type { ItemStatus } from '../lib/types';
import { BuildStatusBadge, DisciplineBadge, ErrorBox, ItemStatusBadge, Loading, Modal, VersionBadge, useAsk, useReason, useRun, useToast } from '../components/ui';
import { RevisionBody } from '../components/RevisionBody';
import { ItemExtrasB } from '../components/ItemExtrasB';
import { ChangeList } from './HistoryPage';
import { Acknowledgment } from '../components/laneA/Acknowledgment';
import { CommentThreads } from '../components/laneA/CommentThreads';
import { ItemExternalLink } from '../components/laneA/ItemExternalLink';
import { Button, PillTabs } from '../components/ui/index';
import { useConfirmDelete } from '../v3/deleteFlow';
import { useRecordRecent } from '../v040/useRecent';

export function ItemPage() {
  const { id, ver } = useParams();
  const itemId = Number(id);
  const sharedVer = ver ? Number(ver) : undefined;
  const [sp, setSp] = useSearchParams();
  const sharedDoc = sp.get('doc') ? Number(sp.get('doc')) : undefined; // 공유 당시 연결 문서 (DESIGN-v2 B6)
  const item = useItem(itemId);
  const builds = useBuilds();
  const cats = useCategories();
  const { canEdit, isAdmin, profile } = useAuth();
  const i = item.data;
  useRecordRecent(i ? { kind: 'item', path: `/items/${itemId}`, title: i.title, sub: `ITEM-${itemId}` } : null);
  useMarkSeen('item', i ? itemId : null, i?.updated_at);
  const pinned = useRevision(i?.pinned_revision_id);
  const sources = useQuery({
    queryKey: ['item-doc-history', itemId],
    enabled: !!sharedVer && !sharedDoc && !!i,
    queryFn: () => rpc<{ document_id: number; title: string }[]>('item_doc_history', { p_item_id: itemId }),
  });
  const candidates = sources.data ?? [];
  const sharedDocId = sharedDoc ?? (candidates.length === 1 ? candidates[0].document_id : 0);
  const shared = useRevisionByVersion(sharedDocId, sharedVer && sharedDocId ? sharedVer : undefined);
  const log = useChangeLog({ entity: ['item', String(itemId)] });
  const [tab, setTab] = useState<'doc' | 'history'>('doc');
  const [linking, setLinking] = useState(false);
  const [pinPick, setPinPick] = useState(false);
  const ask = useAsk();
  const reason = useReason();
  const run = useRun();
  const confirmDelete = useConfirmDelete();
  const refresh = useRefresh();
  const toast = useToast();
  const nav = useNavigate();

  if (item.isLoading) return <Loading />;
  if (item.error || !i) return <ErrorBox error={item.error ?? '항목을 찾을 수 없습니다.'} />;
  const b = builds.data?.find((x) => x.id === i.build_id) ?? null;
  const writable = i.build_id ? canWriteBuild(b, canEdit, isAdmin) : canEdit;
  const active = i.status === 'todo' || i.status === 'in_progress';
  const showRev = sharedVer ? shared.data : pinned.data;
  const bcats = (cats.data ?? []).filter((c) => c.build_id === i.build_id);
  const otherDoc = !!sharedVer && !!sharedDocId && sharedDocId !== i.document_id;

  const repinLatest = async () => {
    const r = await reason(`최신 확정본 v${i.latest_version_no}로 갱신`, <>이 항목의 고정 버전을 v{i.pinned_version_no} → v{i.latest_version_no}로 바꿉니다. 변경 내용은 [비교]로 확인할 수 있습니다.</>, '갱신 사유');
    if (!r) return;
    await run(() => rpc('repin_item', { p_item_id: i.id, p_revision_id: i.latest_published_rev_id, p_expected_revision_id: i.pinned_revision_id, p_reason: r }), `v${i.latest_version_no}로 갱신했습니다.`);
    refresh(['item', 'build', 'revision']);
  };
  const unlinkDoc = async () => {
    const r = await reason('기획서 연결 해제', '연결을 끊으면 고정 버전도 사라집니다. 이력에는 남습니다.');
    if (!r) return;
    await run(() => rpc('unassign_document', { p_item_id: i.id, p_reason: r }), '연결을 해제했습니다.');
    refresh(['item', 'build', 'revision']);
  };
  const edit = async () => {
    const r = await ask({ title: '항목 수정', fields: [
      { name: 'title', label: '제목', required: true, initial: i.title },
      { name: 'discipline', label: '직군', type: 'select', initial: i.discipline, options: Object.entries(DISCIPLINE).map(([value, label]) => ({ value, label })) },
      { name: 'kind', label: '종류', type: 'select', initial: i.kind, options: Object.entries(KIND).map(([value, label]) => ({ value, label })) },
      { name: 'scope', label: '반영 범위', type: 'textarea', initial: i.scope_note },
      { name: 'reason', label: '사유', type: 'textarea', help: '개발 중 빌드에서 반영 범위를 바꾸면 사유가 필요합니다.' },
    ] });
    if (!r) return;
    await run(() => rpc('update_item', { p_id: i.id, p_title: r.title, p_discipline: r.discipline, p_kind: r.kind, p_scope_note: r.scope, p_status: i.status, p_reason: r.reason || null }), '저장했습니다.');
    refresh(['item', 'build', 'revision']);
  };
  const setStatus = async (s: ItemStatus) => {
    let r: string | null = null;
    if (s === 'dropped') { r = await reason('항목 제외', undefined, '제외 사유'); if (!r) return; }
    await run(() => rpc('update_item', { p_id: i.id, p_title: i.title, p_discipline: i.discipline, p_kind: i.kind, p_scope_note: i.scope_note, p_status: s, p_reason: r }));
    refresh(['item', 'build', 'revision']);
  };
  const moveCategory = async (cid: string) => {
    await run(() => rpc('move_item', { p_id: i.id, p_direction: null, p_category_id: cid ? Number(cid) : null }), '카테고리를 옮겼습니다.');
    refresh(['item', 'build', 'revision']);
  };
  const unassignBuild = async () => {
    const r = await reason('미배정으로 빼기', '빌드에서 빼서 미배정 목록으로 옮깁니다.');
    if (!r) return;
    await run(() => rpc('unassign_item_from_build', { p_item_id: i.id, p_reason: r }), '미배정으로 옮겼습니다.');
    refresh(['item', 'build', 'revision']);
  };
  const assignBuild = async () => {
    const opts = (builds.data ?? []).filter((x) => x.status === 'planned' || x.status === 'active');
    const r = await ask({ title: '빌드에 배정', fields: [
      { name: 'build', label: '빌드', type: 'select', options: opts.map((x) => ({ value: String(x.id), label: `Build ${x.name}` })) },
      { name: 'reason', label: '사유', type: 'textarea', required: true },
    ] });
    if (!r) return;
    await run(() => rpc('assign_item_to_build', { p_item_id: i.id, p_build_id: Number(r.build), p_category_id: null, p_reason: r.reason }), '빌드에 배정했습니다.');
    refresh(['item', 'build', 'revision']);
  };
  const del = async () => {
    if (await confirmDelete('item', i.id, i.title)) { refresh(['item', 'build', 'revision']); nav(i.build_id ? `/builds/${i.build_id}` : '/unassigned'); }
  };

  return (
    <div className="page a-item-page">
      <div className="crumbs">
        {i.build_id ? <><Link to={`/builds/${i.build_id}`}>Build {i.build_name}</Link> › {i.category_id ? <Link to={`/builds/${i.build_id}/categories/${i.category_id}`}>{i.category_name}</Link> : '카테고리 없음'}</> : <Link to="/unassigned">미배정</Link>}
        {' › '}{i.title}
      </div>
      <div className="page-head">
        <div>
          <h1>{i.pinned_title ?? i.title}</h1>
          <div className="row gap wrap">
            <DisciplineBadge d={i.discipline} /><span className="badge">{KIND[i.kind]}</span><ItemStatusBadge s={i.status} />
            {b && <BuildStatusBadge s={b.status} />}
            {i.pinned_title && i.pinned_title !== i.title && <span className="muted small">항목 이름: {i.title}</span>}
          </div>
          {i.scope_note && <p className="desc"><b>반영 범위</b> {i.scope_note}</p>}
          {(i.carried_from_item_id || i.carried_to_item_id) && (
            <p className="small">
              {i.carried_from_item_id && <>이전 빌드에서 이관됨: <Link to={`/items/${i.carried_from_item_id}`}>ITEM-{i.carried_from_item_id}</Link> </>}
              {i.carried_to_item_id && <>다음 빌드로 이관됨: <Link to={`/items/${i.carried_to_item_id}`}>ITEM-{i.carried_to_item_id}</Link></>}
            </p>
          )}
        </div>
        <div className="actions">
          {writable && active && (
            <select value={i.status} onChange={(e) => setStatus(e.target.value as ItemStatus)}>
              {(['todo', 'in_progress', 'done', 'dropped'] as ItemStatus[]).map((s) => <option key={s} value={s}>{ITEM_STATUS[s]}</option>)}
            </select>
          )}
          {writable && (i.status === 'done' || i.status === 'dropped') && <button onClick={() => setStatus('todo')}>진행 전으로</button>}
          {writable && i.status !== 'carried_over' && <button onClick={edit}>수정</button>}
          {writable && i.build_id && active && bcats.length > 0 && (
            <select value={i.category_id ?? ''} onChange={(e) => moveCategory(e.target.value)} title="카테고리 이동">
              <option value="">카테고리 없음</option>{bcats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          {writable && i.build_id && (active || i.status === 'dropped') && <button onClick={unassignBuild}>미배정으로</button>}
          {canEdit && !i.build_id && <button onClick={assignBuild}>빌드에 배정</button>}
          {(isAdmin || (writable && (i.status === 'todo' || i.status === 'dropped'))) && <button className="danger" onClick={del}>삭제</button>}
        </div>
      </div>

      <div className="pinbox">
        {i.document_id || sharedVer ? (
          <>
            <div className="pin-line">
              {sharedVer ? (
                <>{sharedDocId ? <>공유본 <Link to={`/docs/${sharedDocId}/v/${sharedVer}`}>DOC-{sharedDocId}</Link> <VersionBadge v={sharedVer} /></> :
                  <>공유본 <VersionBadge v={sharedVer} />
                    {candidates.length > 1 && <label className="field">공유 당시 기획서
                      <select value="" onChange={(event) => setSp({ doc: event.target.value })}>
                        <option value="" disabled>이력에서 선택</option>
                        {candidates.map((candidate) => <option key={candidate.document_id} value={candidate.document_id}>DOC-{candidate.document_id} {candidate.title}</option>)}
                      </select>
                    </label>}
                  </>}
                  {otherDoc && <div className="warn-text">공유본 출처는 DOC-{sharedDocId}입니다. 현재 연결: {i.document_id ? `DOC-${i.document_id}` : '없음'}.</div>}
                  {i.pinned_version_no != null && <> · <Link to={`/items/${i.id}`}>현재 고정 v{i.pinned_version_no}</Link></>}
                </>
              ) : i.pinned_revision_id ? (
                <>확정 <VersionBadge v={i.pinned_version_no} /> {pinned.data && <span className="muted">· {fmtDateTime(pinned.data.published_at)}{pinned.data.publish_note && ` · ${pinned.data.publish_note}`}</span>}</>
              ) : (
                <span className="warn-text">기획서는 연결됐지만 확정본이 고정되지 않았습니다.</span>
              )}
            </div>
            {!sharedVer && i.is_outdated && (
              <div className="pin-line notice">이 빌드 기준 v{i.pinned_version_no} / 최신 확정 v{i.latest_version_no} 있음
                {writable && <button className="primary small-btn" onClick={repinLatest}>갱신</button>}
                <Link className="small-btn" to={`/docs/${i.document_id}/diff?a=${i.pinned_revision_id}&b=${i.latest_published_rev_id}`}>비교</Link>
              </div>
            )}
            <div className="row gap wrap">
              {(!sharedVer || sharedDocId > 0) && (() => {
                const t = { kind: 'item' as const, id: i.id, version: sharedVer ?? i.pinned_version_no ?? undefined, docId: sharedVer ? sharedDocId : i.document_id ?? undefined };
                return <button onClick={() => { navigator.clipboard.writeText(shareText(i.pinned_title ?? i.title, t)); toast('공유 코드를 복사했습니다.'); }}>코드 복사 {shareCode(t)}</button>;
              })()}
              {i.document_id && <>
                <Link className="btn" to={`/docs/${i.document_id}`}>원본 기획서 DOC-{i.document_id}</Link>
                <Link className="btn" to={`/docs/${i.document_id}/revisions`}>리비전</Link>
                {writable && active && <button onClick={() => setPinPick(true)}>다른 버전 고정</button>}
                {writable && active && <button onClick={unlinkDoc}>연결 해제</button>}
              </>}
            </div>
          </>
        ) : (
          <div className="pin-line">기획서가 연결되지 않았습니다. {writable && active && <button className="primary" onClick={() => setLinking(true)}>기획서 연결</button>}</div>
        )}
      </div>
      <ItemExtrasB item={i} />

      {profile && <div className="a-item-extras">
        {!sharedVer && showRev && i.pinned_revision_id && <Acknowledgment itemId={i.id} revisionId={i.pinned_revision_id} />}
        <ItemExternalLink itemId={i.id} writable={writable && i.status !== 'carried_over'} />
      </div>}
      <PillTabs label="항목 보기">
        <Button aria-pressed={tab === 'doc'} onClick={() => setTab('doc')}>기획서 (고정 버전)</Button>
        <Button aria-pressed={tab === 'history'} onClick={() => setTab('history')}>이 항목 이력</Button>
      </PillTabs>
      {tab === 'doc' && (showRev ? <RevisionBody title={showRev.title} content={showRev.content} />
        : sharedVer && (sources.isLoading || shared.isLoading) || !sharedVer && pinned.isLoading ? <Loading />
        : sharedVer && shared.isError ? <ErrorBox error={`공유된 버전(DOC-${sharedDocId} v${sharedVer})을 찾을 수 없습니다.`} />
        : sources.isError ? <ErrorBox error={sources.error} />
        : sharedVer && candidates.length > 1 ? <div className="empty">출처 기획서를 선택하세요.</div>
        : <div className="empty">{sharedVer ? '공유 당시 연결을 찾을 수 없습니다.' : '표시할 고정 버전이 없습니다.'}</div>)}
      {tab === 'history' && <ChangeList rows={log.data ?? []} />}
      {profile && <CommentThreads key={i.id} target="item" id={i.id} owner={i.created_by} targetName={i.title} />}

      {linking && <LinkDocDialog itemId={i.id} onClose={() => setLinking(false)} />}
      {pinPick && i.document_id && <PinPickDialog itemId={i.id} docId={i.document_id} current={i.pinned_revision_id} onClose={() => setPinPick(false)} />}
    </div>
  );
}

function LinkDocDialog({ itemId, onClose }: { itemId: number; onClose: () => void }) {
  const docs = useDocuments();
  const run = useRun();
  const refresh = useRefresh();
  const [q, setQ] = useState('');
  const [doc, setDoc] = useState('');
  const list = (docs.data ?? []).filter((d) => !d.deleted_at && (!q || d.title.includes(q)));
  return (
    <Modal title="기획서 연결" onClose={onClose} footer={<>
      <button onClick={onClose}>취소</button>
      <button className="primary" disabled={!doc} onClick={async () => {
        const ok = await run(() => rpc('assign_document', { p_item_id: itemId, p_document_id: Number(doc), p_revision_id: null }), '연결했습니다. 최신 확정본이 고정됩니다.');
        if (ok !== undefined) { refresh(['item', 'build', 'revision']); onClose(); }
      }}>연결</button></>}>
      <input placeholder="제목으로 찾기" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <select size={10} value={doc} onChange={(e) => setDoc(e.target.value)} className="full">
        {list.map((d) => <option key={d.id} value={d.id}>DOC-{d.id} {d.title} — {d.latest_version_no ? `확정 v${d.latest_version_no}` : '확정 전 초안'}</option>)}
      </select>
    </Modal>
  );
}

function PinPickDialog({ itemId, docId, current, onClose }: { itemId: number; docId: number; current: number | null; onClose: () => void }) {
  const revs = useRevisionList(docId);
  const run = useRun();
  const refresh = useRefresh();
  const [rev, setRev] = useState('');
  const [why, setWhy] = useState('');
  const published = (revs.data ?? []).filter((r) => r.version_no);
  return (
    <Modal title="고정 버전 선택" onClose={onClose} footer={<>
      <button onClick={onClose}>취소</button>
      <button className="primary" disabled={!rev || !why.trim()} onClick={async () => {
        const ok = await run(() => rpc('repin_item', { p_item_id: itemId, p_revision_id: Number(rev), p_expected_revision_id: current, p_reason: why }), '고정 버전을 바꿨습니다.');
        if (ok !== undefined) { refresh(['item', 'build', 'revision']); onClose(); }
      }}>고정</button></>}>
      <select size={8} className="full" value={rev} onChange={(e) => setRev(e.target.value)}>
        {published.map((r) => <option key={r.id} value={r.id} disabled={r.id === current}>v{r.version_no} · {fmtDateTime(r.published_at)}{r.publish_note ? ` · ${r.publish_note}` : ''}{r.id === current ? ' (현재)' : ''}</option>)}
      </select>
      <label className="field"><span>사유<em className="req">*</em></span><textarea rows={2} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
    </Modal>
  );
}
