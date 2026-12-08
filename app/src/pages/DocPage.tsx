import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { useAllItems, useChangeLog, useDocument, useDocuments, useRefresh, useRevision, useRevisionByVersion } from '../lib/queries';
import { rpc, select } from '../lib/api';
import { DISCIPLINE, ITEM_STATUS, fmtBytes, fmtDateTime } from '../lib/format';
import { shareText } from '../lib/shareCode';
import { BuildStatusBadge, DisciplineBadge, ErrorBox, Loading, PublishBadge, VersionBadge, useAsk, useReason, useRun, useToast } from '../components/ui';
import { RevisionBody } from '../components/RevisionBody';
import { ChangeList } from './HistoryPage';

export function DocPage() {
  const { id, ver } = useParams();
  const docId = Number(id);
  const version = ver ? Number(ver) : undefined;
  const doc = useDocument(docId);
  const d = doc.data;
  const published = useRevision(d?.latest_published_rev_id);
  const head = useRevision(d?.head_rev_id);
  const byVer = useRevisionByVersion(docId, version);
  const items = useAllItems();
  const docs = useDocuments();
  const log = useChangeLog({ documentId: docId });
  const atts = useQuery({
    queryKey: ['attachments', docId],
    queryFn: () => select<{ id: string; original_name: string; mime: string; size_bytes: number; created_at: string }[]>((s) =>
      s.from('attachments').select('id, original_name, mime, size_bytes, created_at').eq('document_id', docId).order('created_at')),
  });
  const { canEdit, isAdmin, profile } = useAuth();
  const hasDraft = d && d.publish_state !== 'published';
  const [tab, setTab] = useState<'published' | 'draft' | 'info' | 'history'>(version ? 'published' : 'published');
  const ask = useAsk();
  const reason = useReason();
  const run = useRun();
  const refresh = useRefresh();
  const toast = useToast();
  const nav = useNavigate();

  if (doc.isLoading) return <Loading />;
  if (doc.error || !d) return <ErrorBox error={doc.error ?? '기획서를 찾을 수 없습니다.'} />;

  const effectiveTab = tab === 'published' && !d.latest_published_rev_id && !version ? 'draft' : tab;
  const rev = version ? byVer.data : effectiveTab === 'draft' ? head.data : published.data;
  const usedBy = (items.data ?? []).filter((i) => i.document_id === d.id);
  const parent = docs.data?.find((x) => x.id === d.parent_id);

  const publish = async () => {
    const r = await reason(`v${(d.latest_version_no ?? 0) + 1} 확정`, <>현재 최신 리비전(r{d.head_rev_no})을 확정합니다. 빌드 항목은 확정한 버전만 고정할 수 있습니다. 이미 고정된 빌드는 그대로이고, "최신 확정본 있음"으로 표시됩니다.</>, '확정 사유 (무엇이 바뀌었나)');
    if (!r) return;
    const res = await run(() => rpc<{ version_no: number }>('publish_document', { p_id: d.id, p_rev_no: d.head_rev_no, p_publish_note: r }));
    if (res) { toast(`v${res.version_no}로 확정했습니다.`); refresh(); setTab('published'); }
  };
  const editMeta = async () => {
    const opts = (docs.data ?? []).filter((x) => x.id !== d.id && !x.deleted_at);
    const r = await ask({ title: '문서 정보', fields: [
      { name: 'parent', label: '상위 기획서', type: 'select', initial: d.parent_id ? String(d.parent_id) : '', options: [{ value: '', label: '(최상위)' }, ...opts.map((x) => ({ value: String(x.id), label: `DOC-${x.id} ${x.title}` }))] },
      { name: 'discipline', label: '직군', type: 'select', initial: d.discipline, options: Object.entries(DISCIPLINE).map(([value, label]) => ({ value, label })) },
    ] });
    if (!r) return;
    await run(() => rpc('update_document_meta', { p_id: d.id, p_parent_id: r.parent ? Number(r.parent) : null, p_discipline: r.discipline }), '저장했습니다.');
    refresh();
  };
  const move = async (dir: 'up' | 'down') => { await run(() => rpc('move_document', { p_id: d.id, p_direction: dir })); refresh(); };
  const del = async () => {
    const r = await reason(`"${d.title}" 삭제`, '빌드 항목에 연결된 기획서나 하위 기획서가 있으면 삭제할 수 없습니다. 삭제해도 관리자가 복원할 수 있습니다.', '삭제 사유');
    if (!r) return;
    const ok = await run(() => rpc('delete_document', { p_id: d.id, p_reason: r }), '삭제했습니다.');
    if (ok !== undefined) { refresh(); nav('/docs'); }
  };
  const restore = async () => {
    const r = await reason('기획서 복원');
    if (!r) return;
    await run(() => rpc('restore_document', { p_id: d.id, p_reason: r }), '복원했습니다.');
    refresh();
  };
  const copyCode = () => {
    const v = version ?? (effectiveTab === 'published' ? d.latest_version_no ?? undefined : undefined);
    navigator.clipboard.writeText(shareText(d.title, { kind: 'doc', id: d.id, version: v }));
    toast('공유 코드를 복사했습니다.');
  };
  const canDelete = canEdit && (isAdmin || d.created_by === profile?.id);

  return (
    <div className="page">
      <div className="crumbs"><Link to="/docs">기획서</Link>{parent && <> › <Link to={`/docs/${parent.id}`}>{parent.title}</Link></>} › {d.title}</div>
      {d.deleted_at && <div className="banner err">삭제된 기획서입니다 ({fmtDateTime(d.deleted_at)}).</div>}
      <div className="page-head">
        <div>
          <h1>{d.title}</h1>
          <div className="row gap wrap"><span className="muted">DOC-{d.id}</span><DisciplineBadge d={d.discipline} /><PublishBadge s={d.publish_state} /><VersionBadge v={d.latest_version_no} draft /></div>
        </div>
        <div className="actions">
          <button onClick={copyCode}>코드 복사</button>
          {canEdit && !d.deleted_at && <Link className="btn primary" to={`/docs/${d.id}/edit`}>편집</Link>}
          {canEdit && hasDraft && !d.deleted_at && <button className="primary" onClick={publish}>확정</button>}
          <Link className="btn" to={`/docs/${d.id}/revisions`}>리비전</Link>
          {canEdit && !d.deleted_at && <button onClick={editMeta}>문서 정보</button>}
          {canEdit && !d.deleted_at && <><button onClick={() => move('up')} title="위로">↑</button><button onClick={() => move('down')} title="아래로">↓</button></>}
          {canDelete && !d.deleted_at && <button className="danger" onClick={del}>삭제</button>}
          {isAdmin && d.deleted_at && <button onClick={restore}>복원</button>}
        </div>
      </div>

      {version ? (
        <div className="pinbox"><div className="pin-line">확정 <VersionBadge v={version} /> 을 보고 있습니다 (이후 수정과 무관하게 항상 이 버전).
          {d.latest_version_no && d.latest_version_no !== version && <> 최신 확정은 <Link to={`/docs/${d.id}`}>v{d.latest_version_no}</Link>.</>}</div></div>
      ) : (
        <div className="tabs">
          <button className={effectiveTab === 'published' ? 'on' : ''} disabled={!d.latest_published_rev_id} onClick={() => setTab('published')}>확정본{d.latest_version_no ? ` v${d.latest_version_no}` : ''}</button>
          <button className={effectiveTab === 'draft' ? 'on' : ''} disabled={!hasDraft} onClick={() => setTab('draft')}>작성 중 초안{hasDraft ? ` (r${d.head_rev_no})` : ''}</button>
          <button className={effectiveTab === 'info' ? 'on' : ''} onClick={() => setTab('info')}>문서 정보 · 사용 빌드 ({usedBy.length})</button>
          <button className={effectiveTab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>이력</button>
        </div>
      )}

      {(effectiveTab === 'published' || effectiveTab === 'draft' || version) && (
        <>
          {effectiveTab === 'draft' && !version && <div className="banner warn">확정 전 초안입니다. 빌드에 반영된 내용이 아닐 수 있습니다. 빌드 기준 내용은 빌드의 항목 화면에서 보세요.</div>}
          {rev && !version && effectiveTab === 'published' && <p className="muted small">v{rev.version_no} · {fmtDateTime(rev.published_at)} 확정 · {rev.publish_note}</p>}
          {rev ? <RevisionBody title={rev.title} content={rev.content} /> : <Loading />}
        </>
      )}
      {effectiveTab === 'info' && !version && (
        <div className="grid2">
          <section className="card">
            <h3>이 기획서를 쓰는 빌드</h3>
            {usedBy.length === 0 ? <p className="muted">연결된 빌드 항목이 없습니다.</p> : (
              <table className="table"><thead><tr><th>빌드</th><th>항목</th><th>고정</th><th>상태</th></tr></thead><tbody>
                {usedBy.map((i) => <tr key={i.id}>
                  <td>{i.build_id ? <><Link to={`/builds/${i.build_id}`}>{i.build_name}</Link> {i.build_status && <BuildStatusBadge s={i.build_status} />}</> : '미배정'}</td>
                  <td><Link to={`/items/${i.id}`}>{i.title}</Link></td>
                  <td><VersionBadge v={i.pinned_version_no} />{i.is_outdated && <span className="badge new">최신 v{i.latest_version_no}</span>}</td>
                  <td>{ITEM_STATUS[i.status]}</td></tr>)}
              </tbody></table>
            )}
          </section>
          <section className="card">
            <h3>문서 정보</h3>
            <dl className="kv">
              <dt>만든 사람</dt><dd>{d.created_by_name} · {fmtDateTime(d.created_at)}</dd>
              <dt>마지막 저장</dt><dd>{d.updated_by_name ?? d.created_by_name} · {fmtDateTime(d.updated_at)} · r{d.head_rev_no}</dd>
              <dt>최신 확정</dt><dd>{d.latest_version_no ? `v${d.latest_version_no} · ${fmtDateTime(d.latest_published_at)}` : '없음'}</dd>
            </dl>
            <h3>첨부</h3>
            {(atts.data ?? []).length === 0 ? <p className="muted small">첨부 없음</p> : (
              <ul className="plain">{atts.data!.map((a) => <li key={a.id}>{a.original_name} <span className="muted small">{a.mime} · {fmtBytes(a.size_bytes)}</span></li>)}</ul>
            )}
          </section>
        </div>
      )}
      {effectiveTab === 'history' && !version && <ChangeList rows={log.data ?? []} />}
    </div>
  );
}
