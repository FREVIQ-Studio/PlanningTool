// 빌드 비교·패치 노트 (v0.4.0): /builds/:id/compare?base=<이전 빌드 id>
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Copy, Download, RefreshCw } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc, select } from '../lib/api';
import { compareBuilds, notesBetween, patchNotesMarkdown, type VersionNote } from '../lib/buildCompare';
import { DISCIPLINE } from '../lib/format';
import { saveExport } from '../lib/native';
import { useBuildItems, useBuilds, useRefresh } from '../lib/queries';
import type { BuildItem } from '../lib/types';
import { ErrorBox, Loading, useReason, useToast } from '../components/ui';
import { Badge, Button, Card, EmptyState } from '../components/ui/index';

function useVersionNotes(docIds: number[]) {
  const key = [...new Set(docIds)].sort((a, b) => a - b);
  return useQuery({
    queryKey: ['revision', 'notes', key],
    enabled: key.length > 0,
    queryFn: () => select<VersionNote[]>((s) => s.from('doc_revisions').select('id,document_id,version_no,publish_note,title')
      .in('document_id', key).not('version_no', 'is', null).order('version_no')),
  });
}

const Row = ({ i, children }: { i: BuildItem; children?: React.ReactNode }) => <li>
  <Badge tone="neutral">{DISCIPLINE[i.discipline] ?? i.discipline}</Badge> <Link to={`/items/${i.id}`}>{i.title}</Link>
  {i.document_id && <span className="muted small"> DOC-{i.document_id}{i.pinned_version_no ? `@v${i.pinned_version_no}` : ''}</span>}
  {children}
</li>;

function DiffLink({ notes, docId, from, to }: { notes: VersionNote[]; docId: number; from: number; to: number }) {
  const a = notes.find((n) => n.document_id === docId && n.version_no === from), b = notes.find((n) => n.document_id === docId && n.version_no === to);
  return a?.id && b?.id ? <Link className="small" to={`/docs/${docId}/diff?a=${a.id}&b=${b.id}`}> 비교</Link> : null;
}

export function BuildComparePage() {
  const { id } = useParams();
  const targetId = Number(id);
  const [sp, setSp] = useSearchParams();
  const builds = useBuilds();
  const { canEdit } = useAuth();
  const toast = useToast();
  const reason = useReason();
  const refresh = useRefresh();
  const [busy, setBusy] = useState<string | null>(null);
  const all = builds.data ?? [];
  const target = all.find((b) => b.id === targetId);
  const idx = all.findIndex((b) => b.id === targetId);
  const fallbackBase = idx >= 0 ? all[idx + 1] : undefined; // 목록은 최신순: 바로 다음이 이전 빌드
  const baseId = Number(sp.get('base')) || fallbackBase?.id || null;
  const base = all.find((b) => b.id === baseId);
  const baseItems = useBuildItems(baseId);
  const targetItems = useBuildItems(targetId);
  const cmp = baseItems.data && targetItems.data ? compareBuilds(baseItems.data, targetItems.data) : null;
  const notes = useVersionNotes(cmp ? cmp.changed.flatMap((p) => p.target.document_id ? [p.target.document_id] : []) : []);

  if (builds.isLoading) return <Loading />;
  if (!target) return <div className="page"><ErrorBox error={builds.error ?? '빌드를 찾을 수 없습니다.'} /></div>;
  // 완료·보관 빌드의 고정 버전은 바꾸지 않는다
  const writable = canEdit && (target.status === 'planned' || target.status === 'active');
  const md = cmp && base ? patchNotesMarkdown(base.name, target.name, cmp, notes.data ?? []) : '';

  const repinAll = async () => {
    if (!cmp?.outdated.length) return;
    const why = await reason(`항목 ${cmp.outdated.length}개를 최신 확정본으로`, <>새 확정본이 있는 항목의 고정 버전을 한 번에 바꿉니다. 다른 사람이 먼저 바꾼 항목은 건너뜁니다.</>, '갱신 사유');
    if (!why) return;
    setBusy('repin');
    let ok = 0; const failed: string[] = [];
    for (const i of cmp.outdated) {
      try {
        await rpc('repin_item', { p_item_id: i.id, p_revision_id: i.latest_published_rev_id, p_expected_revision_id: i.pinned_revision_id, p_reason: why });
        ok++;
      } catch (e) { failed.push(`${i.title}: ${(e as Error).message}`); }
    }
    setBusy(null);
    await refresh(['item', 'build', 'revision']);
    toast(failed.length ? `${ok}개 갱신, ${failed.length}개 실패 — ${failed[0]}` : `${ok}개를 최신 확정본으로 바꿨습니다.`, failed.length ? 'err' : undefined);
  };

  return <div className="page v040-compare">
    <div className="crumbs"><Link to="/builds">빌드</Link> › <Link to={`/builds/${target.id}`}>Build {target.name}</Link> › 비교·패치 노트</div>
    <Card>
      <div className="page-head">
        <h1>Build {target.name} 비교</h1>
        <div className="actions">
          <label className="row gap">기준
            <select aria-label="기준 빌드" value={baseId ?? ''} onChange={(e) => setSp(e.target.value ? { base: e.target.value } : {})}>
              <option value="">선택</option>
              {all.filter((b) => b.id !== targetId).map((b) => <option key={b.id} value={b.id}>Build {b.name}</option>)}
            </select>
          </label>
          <Button disabled={!md} onClick={() => { void navigator.clipboard.writeText(md); toast('패치 노트를 복사했습니다.'); }}><Copy size={14} /> 복사</Button>
          <Button disabled={!md} onClick={async () => {
            try { const p = await saveExport(`Build ${target.name} 패치 노트.md`, md, 'text/markdown'); if (p) toast(`저장했습니다: ${p}`); }
            catch (e) { toast((e as Error).message, 'err'); }
          }}><Download size={14} /> 저장</Button>
        </div>
      </div>
      {!base && <EmptyState>비교할 기준 빌드를 고르세요.</EmptyState>}
      {(baseItems.error || targetItems.error) && <ErrorBox error={baseItems.error ?? targetItems.error} />}
    </Card>
    {base && !cmp && <Loading />}
    {cmp && <>
      {cmp.outdated.length > 0 && <Card className="v040-compare-outdated">
        <div className="page-head">
          <h2>새 확정본이 있는 항목 ({cmp.outdated.length})</h2>
          {writable && <Button variant="primary" disabled={busy !== null} onClick={() => void repinAll()}><RefreshCw size={14} /> {busy ? '바꾸는 중…' : '모두 최신으로'}</Button>}
        </div>
        <ul className="a-link-list">{cmp.outdated.map((i) => <Row key={i.id} i={i}><span className="small"> → v{i.latest_version_no}</span></Row>)}</ul>
      </Card>}
      <div className="v040-compare-grid">
        <Card><h2>추가 ({cmp.added.length})</h2>
          {cmp.added.length ? <ul className="a-link-list">{cmp.added.map((i) => <Row key={i.id} i={i} />)}</ul> : <EmptyState>없음</EmptyState>}</Card>
        <Card><h2>버전 변경 ({cmp.changed.length})</h2>
          {cmp.changed.length ? <ul className="a-link-list">{cmp.changed.map((p) => <Row key={p.target.id} i={p.target}>
            <span className="small"> {p.from ? `v${p.from}` : '미고정'} → {p.to ? `v${p.to}` : '미고정'}</span>
            {p.base.document_id === p.target.document_id && p.target.document_id && p.from && p.to &&
              <DiffLink notes={notes.data ?? []} docId={p.target.document_id} from={p.from} to={p.to} />}
            <ul className="v040-compare-notes">{notesBetween(notes.data ?? [], p.target.document_id, p.from, p.to).map((n) =>
              <li key={n.version_no} className="small"><b>v{n.version_no}</b> {n.publish_note ?? <span className="muted">확정 사유 없음</span>}</li>)}</ul>
          </Row>)}</ul> : <EmptyState>없음</EmptyState>}</Card>
        <Card><h2>그대로 이어짐 ({cmp.same.length})</h2>
          {cmp.same.length ? <ul className="a-link-list">{cmp.same.map((p) => <Row key={p.target.id} i={p.target} />)}</ul> : <EmptyState>없음</EmptyState>}</Card>
        <Card><h2>제외 ({cmp.removed.length})</h2>
          {cmp.removed.length ? <ul className="a-link-list">{cmp.removed.map((i) => <Row key={i.id} i={i} />)}</ul> : <EmptyState>없음</EmptyState>}</Card>
      </div>
      <Card><h2>패치 노트 미리 보기</h2><pre className="v040-patch-notes">{md}</pre></Card>
    </>}
  </div>;
}
