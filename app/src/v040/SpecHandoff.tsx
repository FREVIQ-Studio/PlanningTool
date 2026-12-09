// 기획서 → 이슈 넘기기 (v0.4.0). 확정본 하나에서 직군별 이슈를 한 번에 만들고 DOC-x@vN을 기록한다.
import { useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { DISCIPLINE, fmtDate } from '../lib/format';
import { useBuilds, useDocItems, useRefresh } from '../lib/queries';
import { ISSUE_STATUS_LABEL, useMembers } from '../lib/queries/laneB';
import { useDocIssues } from '../lib/queries/v040';
import type { Discipline, DocumentRow, Revision } from '../lib/types';
import { ErrorBox, useRun } from '../components/ui';
import { Badge, Button, Card, Dialog, EmptyState } from '../components/ui/index';

export interface HandoffRow { discipline: Discipline; on: boolean; title: string; assignee_id: string; due_date: string }
const ORDER: Discipline[] = ['planning', 'dev', 'art3d', 'common'];

export function handoffDescription(docId: number, versionNo: number, title: string, discipline: Discipline) {
  return `기준: DOC-${docId}@v${versionNo} ${title}\n직군: ${DISCIPLINE[discipline]}\n\n- [ ] `;
}

// 켜진 행만 RPC 인자로 바꾼다. 제목이 빈 행은 기본 제목을 쓴다.
export function buildHandoffPayload(doc: Pick<DocumentRow, 'id' | 'title'>, revision: Pick<Revision, 'id' | 'version_no'>, rows: HandoffRow[], buildId: number | null, itemId: number | null) {
  const v = revision.version_no ?? 0;
  return {
    revision_id: revision.id, build_id: buildId, item_id: buildId ? itemId : null,
    issues: rows.filter((r) => r.on).map((r) => ({
      title: r.title.trim() || `[${DISCIPLINE[r.discipline]}] ${doc.title} v${v}`,
      description: handoffDescription(doc.id, v, doc.title, r.discipline),
      discipline: r.discipline, assignee_id: r.assignee_id || null, due_date: r.due_date || null, type: 'task', priority: 'p2',
    })),
  };
}

export function HandoffDialog({ doc, revision, onClose }: { doc: DocumentRow; revision: Revision; onClose: () => void }) {
  const builds = useBuilds();
  const items = useDocItems(doc.id);
  const members = useMembers();
  const run = useRun();
  const refresh = useRefresh();
  const usedIn = (items.data ?? []).filter((i) => i.build_id && i.pinned_revision_id === revision.id);
  const openBuilds = (builds.data ?? []).filter((b) => b.status === 'planned' || b.status === 'active');
  const [buildId, setBuildId] = useState(usedIn[0]?.build_id ? String(usedIn[0].build_id) : '');
  const [itemId, setItemId] = useState(usedIn[0] ? String(usedIn[0].id) : '');
  const [rows, setRows] = useState<HandoffRow[]>(() => ORDER.map((d) => ({ discipline: d, on: d === 'dev' || d === 'art3d', title: '', assignee_id: '', due_date: '' })));
  const [saving, setSaving] = useState(false);
  const humans = (members.data ?? []).filter((m) => m.status === 'active' && !m.is_ai);
  const itemsHere = (items.data ?? []).filter((i) => buildId && i.build_id === Number(buildId));
  const set = (d: Discipline, patch: Partial<HandoffRow>) => setRows((all) => all.map((r) => r.discipline === d ? { ...r, ...patch } : r));
  const count = rows.filter((r) => r.on).length;

  const submit = async () => {
    if (!count || saving) return;
    setSaving(true);
    const ids = await run(() => rpc<number[]>('create_issues_from_revision', {
      p: buildHandoffPayload(doc, revision, rows, buildId ? Number(buildId) : null, itemId ? Number(itemId) : null),
    }), `이슈 ${count}개를 만들고 DOC-${doc.id}@v${revision.version_no}에 연결했습니다.`);
    setSaving(false);
    if (ids) { await refresh(['issue', 'document']); onClose(); }
  };

  return <Dialog title={`DOC-${doc.id}@v${revision.version_no} → 이슈`} wide onClose={onClose} footer={<>
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" disabled={!count || saving} onClick={() => void submit()}>이슈 {count}개 만들기</Button>
  </>}>
    <p className="muted">직군별로 이슈를 만듭니다. 설명에 기준 확정본이 들어가고 이 확정본에 연결됩니다.</p>
    <div className="row gap wrap">
      <label>빌드
        <select value={buildId} onChange={(e) => { setBuildId(e.target.value); setItemId(''); }}>
          <option value="">백로그</option>
          {openBuilds.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
      {buildId && <label>항목
        <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
          <option value="">항목 없음</option>
          {itemsHere.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
        </select>
      </label>}
    </div>
    <table className="v040-handoff">
      <thead><tr><th>직군</th><th>제목</th><th>담당</th><th>마감</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.discipline} className={r.on ? '' : 'muted'}>
        <td><label><input type="checkbox" checked={r.on} onChange={(e) => set(r.discipline, { on: e.target.checked })} /> {DISCIPLINE[r.discipline]}</label></td>
        <td><input aria-label={`${DISCIPLINE[r.discipline]} 제목`} disabled={!r.on} value={r.title} placeholder={`[${DISCIPLINE[r.discipline]}] ${doc.title} v${revision.version_no}`} onChange={(e) => set(r.discipline, { title: e.target.value })} /></td>
        <td><select aria-label={`${DISCIPLINE[r.discipline]} 담당`} disabled={!r.on} value={r.assignee_id} onChange={(e) => set(r.discipline, { assignee_id: e.target.value })}>
          <option value="">미지정</option>
          {humans.filter((m) => r.discipline === 'common' || !m.discipline || m.discipline === r.discipline).map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select></td>
        <td><input type="date" aria-label={`${DISCIPLINE[r.discipline]} 마감`} disabled={!r.on} value={r.due_date} onChange={(e) => set(r.discipline, { due_date: e.target.value })} /></td>
      </tr>)}</tbody>
    </table>
  </Dialog>;
}

// 기획서에 연결된 이슈 목록과 넘기기 버튼
export function DocIssuesCard({ doc, revision }: { doc: DocumentRow; revision: Revision | null }) {
  const { canEdit, offline } = useAuth();
  const issues = useDocIssues(doc.id, !offline);
  const [open, setOpen] = useState(false);
  if (offline) return null;
  const published = revision && revision.version_no !== null;
  return <Card>
    <div className="page-head">
      <h2>연결된 이슈</h2>
      {canEdit && published && !doc.deleted_at && <Button onClick={() => setOpen(true)}>이슈로 넘기기</Button>}
    </div>
    {issues.error && <ErrorBox error={issues.error} />}
    {issues.isSuccess && !issues.data.length && <EmptyState>연결된 이슈가 없습니다.</EmptyState>}
    {issues.data && issues.data.length > 0 && <ul className="a-link-list">{issues.data.map((i) =>
      <li key={i.id}>
        <Link to={`/issues/${i.id}`}>{i.title}</Link>
        <span className="muted"> ISSUE-{i.id}{i.discipline ? ` · ${DISCIPLINE[i.discipline as Discipline] ?? i.discipline}` : ''}{i.assignee_name ? ` · ${i.assignee_name}` : ''}{i.due_date ? ` · ${fmtDate(i.due_date)}` : ''}</span>
        {' '}<Badge tone={i.status === 'done' ? 'ok' : i.status === 'canceled' ? 'neutral' : 'info'}>{ISSUE_STATUS_LABEL[i.status]}</Badge>
        {i.linked_version_no && <small className="muted"> · 기준 v{i.linked_version_no}</small>}
      </li>)}</ul>}
    {open && published && <HandoffDialog doc={doc} revision={revision} onClose={() => setOpen(false)} />}
  </Card>;
}
