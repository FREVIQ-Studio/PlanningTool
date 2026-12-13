import { useEffect, useState } from 'react';
import {onAppEvent} from '../lib/events';
import { Navigate, Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { isScenario } from '../scenario/model';
import { useMarkSeen } from '../lib/seenMarks';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { useDocItems, useChangeLog, useDocument, useDocuments, useRefresh, useRevision, useRevisionByVersion } from '../lib/queries';
import { rpc, select } from '../lib/api';
import { DISCIPLINE, ITEM_STATUS, fmtBytes, fmtDateTime } from '../lib/format';
import { shareText } from '../lib/shareCode';
import { ShareToChatButton } from '../chat/ShareToChat';
import { publishTarget } from '../lib/docView';
import { ancestors } from '../lib/docTree';
import { BuildStatusBadge, DisciplineBadge, ErrorBox, Loading, PublishBadge, VersionBadge, useAsk, useReason, useRun, useToast } from '../components/ui';
import { DocBody } from '../components/DocBody';
import { AiRevisionNotice, DocExtras } from '../components/DocExtras';
import { usePublishConfirm } from '../components/PublishConfirm';
import { Badge, Button, PillTabs } from '../components/ui/index';
import { ChangeList } from './HistoryPage';
import { FavoriteButton } from '../docs/favorites';
import { DocPlanBadges, useEditDocPlan } from '../v3/DocPlan';
import { useConfirmDelete } from '../v3/deleteFlow';
import { useEditLease } from '../lib/queries/laneB';
import { useRecordRecent } from '../v040/useRecent';
import { DocCheckButton, descendantIds } from '../v053/docChecks';
import { DocToc } from '../docs/DocToc';
import { TextCommentLayer, TextComments } from '../docs/textComments';
import { ChangeHighlight } from '../v054/changeHighlight';

export function DocPage() {
  const { id } = useParams();
  return <DocumentDetail key={id} />;
}

function DocumentDetail() {
  const { id, ver } = useParams();
  const [search, setSearch] = useSearchParams();
  const docId = Number(id);
  const version = ver ? Number(ver) : undefined;
  const doc = useDocument(docId);
  const d = doc.data;
  useMarkSeen('document', d ? docId : null, d?.updated_at);
  useRecordRecent(d && !d.deleted_at ? { kind: 'document', path: `/docs/${docId}`, title: d.title, sub: `DOC-${docId}` } : null);
  const published = useRevision(d?.latest_published_rev_id);
  const head = useRevision(d?.head_rev_id);
  const specificDraftId = search.get('tab') === 'draft' && /^[1-9]\d{0,14}$/.test(search.get('rev') ?? '') ? Number(search.get('rev')) : null;
  const specificDraft = useRevision(specificDraftId);
  const byVer = useRevisionByVersion(docId, version);
  const items = useDocItems(docId);
  const docs = useDocuments();
  const log = useChangeLog({ documentId: docId });
  const atts = useQuery({
    queryKey: ['attachments', docId],
    queryFn: () => select<{ id: string; original_name: string; mime: string; size_bytes: number; created_at: string }[]>((s) =>
      s.from('attachments').select('id, original_name, mime, size_bytes, created_at').eq('document_id', docId).order('created_at')),
  });
  const { canEdit, isAdmin, profile, offline } = useAuth();
  const editing = useEditLease(offline ? null : docId);
  const editor = editing.data?.is_active && editing.data.user_id !== profile?.id ? editing.data : null;
  const hasDraft = !offline && d && d.publish_state !== 'published';
  const [tab, setTab] = useState<'published' | 'draft' | 'info' | 'history'>('published');
  const selectedTab = search.get('tab') === 'draft' ? 'draft' : tab;
  const pickTab = (next: typeof tab) => {
    setTab(next);
    if (search.has('tab') || search.has('rev')) {
      const params = new URLSearchParams(search);
      params.delete('tab');
      params.delete('rev');
      setSearch(params, { replace: true });
    }
  };
  useEffect(() => onAppEvent('doc:saved', (event) => {
    if (event.docId === docId && !version && !specificDraftId) setTab('draft');
  }), [docId, version, specificDraftId]);
  const publishConfirm = usePublishConfirm();
  const ask = useAsk();
  const reason = useReason();
  const run = useRun();
  const refresh = useRefresh();
  const toast = useToast();
  const nav = useNavigate();
  const editPlan = useEditDocPlan();
  const confirmDelete = useConfirmDelete();

  if (doc.isLoading) return <Loading />;
  if (doc.error || !d) return <ErrorBox error={doc.error ?? '기획서를 찾을 수 없습니다.'} />;

  if (!version && !search.size && canEdit && !offline && !d.deleted_at && d.kind !== 'canvas' &&
    head.data?.document_id === docId && isScenario(head.data.content)) {
    return <Navigate replace to={`/docs/${docId}/edit`} />;
  }
  const effectiveTab = offline && selectedTab === 'draft' ? 'published' : selectedTab === 'published' && !d.latest_published_rev_id && !version && !offline ? 'draft' : selectedTab;
  const draft = specificDraftId ? specificDraft.data?.document_id === d.id ? specificDraft.data : undefined : head.data;
  const rev = version ? byVer.data : effectiveTab === 'draft' ? draft : published.data;
  const usedBy = items.data ?? [];
  const path = ancestors(docs.data ?? [], d);

  // 확정 대상은 화면에 보이는 초안 리비전뿐이다 (옛 버전·확정본을 보면서 최신 초안을 확정하지 않게, DESIGN-v2 B5)
  const target = publishTarget(d, { version, tab: effectiveTab, viewedRevNo: effectiveTab === 'draft' ? draft?.rev_no : undefined });
  const publish = async () => {
    if (!target) return;
    if (await publishConfirm({ docId: d.id, ...target, ai: !!draft?.ai_delegator })) pickTab('published');
  };
  const editMeta = async () => {
    const opts = (docs.data ?? []).filter((x) => x.id !== d.id && !x.deleted_at);
    const r = await ask({ title: '문서 정보', fields: [
      { name: 'parent', label: '상위 기획서', type: 'select', initial: d.parent_id ? String(d.parent_id) : '', options: [{ value: '', label: '(최상위)' }, ...opts.map((x) => ({ value: String(x.id), label: `DOC-${x.id} ${x.title}` }))] },
      { name: 'discipline', label: '직군', type: 'select', initial: d.discipline, options: Object.entries(DISCIPLINE).map(([value, label]) => ({ value, label })) },
    ] });
    if (!r) return;
    await run(() => rpc('update_document_meta', { p_id: d.id, p_parent_id: r.parent ? Number(r.parent) : null, p_discipline: r.discipline }), '저장했습니다.');
    refresh(['document', 'revision', 'item']);
  };
  const move = async (dir: 'up' | 'down') => { await run(() => rpc('move_document', { p_id: d.id, p_direction: dir })); refresh(['document', 'revision', 'item']); };
  const del = async () => {
    if (await confirmDelete('document', d.id, d.title, <p className="small muted">삭제해도 관리자가 복원할 수 있습니다.</p>)) { refresh(['document', 'revision', 'item']); nav('/docs'); }
  };
  const restore = async () => {
    const r = await reason('기획서 복원');
    if (!r) return;
    await run(() => rpc('restore_document', { p_id: d.id, p_reason: r }), '복원했습니다.');
    refresh(['document', 'revision', 'item']);
  };
  const shareTarget = { kind: 'doc' as const, id: d.id, version: version ?? (effectiveTab === 'published' ? d.latest_version_no ?? undefined : undefined) };
  const copyCode = () => {
    navigator.clipboard.writeText(shareText(d.title, shareTarget));
    toast('공유 코드를 복사했습니다.');
  };
  const canDelete = canEdit && (isAdmin || d.created_by === profile?.id);

  return (
    <div className="page a-doc-page">
      <nav className="crumbs b-doc-crumbs" aria-label="기획서 경로"><Link to="/docs">기획서</Link>{path.map((p) => <span key={p.id}> › <Link to={`/docs/${p.id}`}>{p.title}</Link></span>)} › <span aria-current="page">{d.title}</span></nav>
      {d.deleted_at && <div className="banner err">삭제된 기획서입니다 ({fmtDateTime(d.deleted_at)}).</div>}
      {editor && !d.deleted_at && <div className="banner info" role="status"><b>{editor.holder_name ?? '다른 사용자'}</b>님이 지금 이 기획서를 편집 중입니다. 편집을 열면 읽기 전용으로 보입니다.</div>}
      <div className="page-head">
        <div>
          <h1>{d.title}</h1>
          <div className="row gap wrap"><span className="muted">DOC-{d.id}</span><DisciplineBadge d={d.discipline} /><PublishBadge s={d.publish_state} /><VersionBadge v={d.latest_version_no} draft /><DocPlanBadges doc={d} /></div>
        </div>
        <div className="actions">
          {!d.deleted_at && <DocCheckButton docId={d.id} tree={descendantIds(docs.data, d.id)} />}
          <FavoriteButton docId={d.id} title={d.title} text />
          {!d.deleted_at && <Link className="btn" to={`/docs/side?a=${d.id}${version ? `@v${version}` : effectiveTab === 'draft' ? '@draft' : ''}`} title="다른 기획서나 버전을 옆에 놓고 보기">나란히 보기</Link>}
          <button onClick={copyCode}>코드 복사</button>
          {!d.deleted_at && <ShareToChatButton plain title={d.title} target={shareTarget} />}
          {canEdit && !d.deleted_at && <Link className="btn primary" to={`/docs/${d.id}/edit`}>편집</Link>}
          {canEdit && target && <button className="primary" onClick={publish}>r{target.revNo} 확정 (v{target.nextVersion})</button>}
          {canEdit && hasDraft && !target && !version && !d.deleted_at && <button onClick={() => pickTab('draft')} title="확정은 초안을 본 뒤에 할 수 있습니다">초안 보고 확정…</button>}
          <Link className="btn" to={`/docs/${d.id}/revisions`}>리비전</Link>
          {canEdit && !d.deleted_at && <button onClick={() => void editPlan(d)}>담당·마감</button>}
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
        <PillTabs label="기획서 보기">
          <Button aria-pressed={effectiveTab === 'published'} disabled={!d.latest_published_rev_id} onClick={() => pickTab('published')}>확정본{d.latest_version_no ? ` v${d.latest_version_no}` : ''}</Button>
          <Button aria-pressed={effectiveTab === 'draft'} disabled={!hasDraft} onClick={() => pickTab('draft')}>작성 중 초안{hasDraft ? ` (r${d.head_rev_no})` : ''}</Button>
          <Button aria-pressed={effectiveTab === 'info'} onClick={() => pickTab('info')}>문서 정보 · 사용 빌드 ({usedBy.length})</Button>
          <Button aria-pressed={effectiveTab === 'history'} onClick={() => pickTab('history')}>이력</Button>
        </PillTabs>
      )}

      {(effectiveTab === 'published' || effectiveTab === 'draft' || version) && (
        <>
          {effectiveTab === 'draft' && !version && rev && !rev.ai_delegator && <div className="a-draft-notice">
            <Badge tone="warn">리비전 r{rev.rev_no}</Badge>
            {d.latest_published_rev_id && d.latest_published_rev_id !== rev.id &&
              <Link to={`/docs/${d.id}/diff?a=${d.latest_published_rev_id}&b=${rev.id}`}>확정본 v{d.latest_version_no}과 비교</Link>}</div>}
          {rev && !version && effectiveTab === 'published' && <p className="muted small">v{rev.version_no} · {fmtDateTime(rev.published_at)} 확정{rev.publish_note && ` · ${rev.publish_note}`}</p>}
          {rev ? <TextComments doc={d} revision={rev}><div className={d.kind === 'canvas' || offline ? '' : 'a-doc-layout'}>
            <div className={`a-doc-reading${d.title === rev.title ? ' a-reading-same-title' : ''}`}>
              <AiRevisionNotice doc={d} revision={rev} tab={rev.version_no === null ? 'draft' : 'published'} />
              <TextCommentLayer doc={d} revision={rev}><ChangeHighlight doc={d} revision={rev} tab={effectiveTab === 'draft' && !version ? 'draft' : 'published'} version={version}>
                <DocToc title={rev.title} contentKey={rev.id} canvas={d.kind === 'canvas'}>
                  <DocBody doc={d} revision={rev} tab={effectiveTab === 'draft' && !version ? 'draft' : 'published'} />
                </DocToc>
              </ChangeHighlight></TextCommentLayer>
            </div>
            <DocExtras doc={d} revision={rev} tab={rev.version_no === null ? 'draft' : 'published'} />
          </div></TextComments> : (version ? byVer.error : effectiveTab === 'draft' ? specificDraftId ? !specificDraft.isPending : head.error : published.error) || offline
            ? <ErrorBox error="표시할 리비전이 없습니다." /> : <Loading />}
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
