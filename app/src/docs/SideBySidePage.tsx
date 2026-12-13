// 기획서 두 개를 나란히 본다. 주소에 무엇을 보는지 남긴다: /docs/side?a=12@v3&b=15
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ArrowLeftRight, GitCompare } from 'lucide-react';
import { useDocument, useDocuments, useRevisionList } from '../lib/queries';
import { useAuth } from '../auth/AuthProvider';
import { EmptyState, Segmented } from '../components/ui/index';
import { DocPane, useNarrow } from './DocPane';
import { formatSide, parseSide, type SideTarget } from './sideRefs';

export function SideBySidePage() {
  const [search, setSearch] = useSearchParams();
  const a = parseSide(search.get('a')), b = parseSide(search.get('b'));
  const narrow = useNarrow();
  const [tab, setTab] = useState<'a' | 'b'>('a');
  const put = (patch: Partial<Record<'a' | 'b', SideTarget | null>>) => {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, formatSide(v)); else next.delete(k); }
    setSearch(next, { replace: true });
  };
  return <div className="page doc-sbs">
    <div className="page-head"><h1>나란히 보기</h1><div className="actions">
      {a && b && a.docId === b.docId && <DiffLink a={a} b={b} />}
      <button type="button" disabled={!a && !b} title="왼쪽과 오른쪽 바꾸기" onClick={() => put({ a: b, b: a })}><ArrowLeftRight size={15} aria-hidden /> 좌우 바꾸기</button>
    </div></div>
    {narrow && <Segmented label="볼 기획서" options={[{ value: 'a', label: '첫째' }, { value: 'b', label: '둘째' }]} value={tab} onChange={setTab} />}
    <div className="doc-sbs-grid" data-narrow={narrow || undefined}>
      {(!narrow || tab === 'a') && <Slot key={`a${a?.docId}`} name="첫째 기획서" target={a} onPick={(t) => put({ a: t })} />}
      {(!narrow || tab === 'b') && <Slot key={`b${b?.docId}`} name="둘째 기획서" target={b} onPick={(t) => put({ b: t })} />}
    </div>
  </div>;
}

function Slot({ name, target, onPick }: { name: string; target: SideTarget | null; onPick: (t: SideTarget | null) => void }) {
  const docs = (useDocuments().data ?? []).filter((d) => !d.deleted_at);
  const picker = <select aria-label={name} value={target?.docId ?? ''} onChange={(e) => onPick(e.target.value ? { docId: Number(e.target.value), ver: null } : null)}>
    <option value="">기획서 고르기…</option>
    {target && !docs.some((d) => d.id === target.docId) && <option value={target.docId}>DOC-{target.docId}</option>}
    {docs.map((d) => <option key={d.id} value={d.id}>DOC-{d.id} {d.title}</option>)}
  </select>;
  if (!target) return <section className="doc-pane" aria-label={name}><div className="doc-pane-head">{picker}</div>
    <div className="doc-pane-body"><EmptyState>나란히 볼 기획서를 고르세요.</EmptyState></div></section>;
  return <Filled name={name} target={target} picker={picker} onPick={onPick} />;
}

function Filled({ name, target, picker, onPick }: { name: string; target: SideTarget; picker: React.ReactNode; onPick: (t: SideTarget) => void }) {
  const { offline } = useAuth();
  const doc = useDocument(target.docId).data;
  const list = useRevisionList(target.docId).data ?? [];
  const latest = doc?.latest_version_no ?? null;
  const versions = [...new Set([latest, ...list.map((r) => r.version_no)])].filter((v): v is number => !!v).sort((x, y) => y - x);
  const ver = target.ver ?? (latest || !doc ? (latest ? `v${latest}` : null) : 'draft');
  const draft = !offline && doc && doc.publish_state !== 'published';
  const controls = <>{picker}
    <select aria-label={`${name} 버전`} value={ver ?? ''} onChange={(e) => onPick({ ...target, ver: e.target.value })}>
      {versions.map((v) => <option key={v} value={`v${v}`}>v{v}{v === latest ? ' (최신 확정)' : ''}</option>)}
      {(draft || ver === 'draft') && <option value="draft">작성 중 초안{doc ? ` r${doc.head_rev_no}` : ''}</option>}
      {ver && ver !== 'draft' && !versions.includes(Number(ver.slice(1))) && <option value={ver}>{ver}</option>}
    </select></>;
  if (!ver) return <section className="doc-pane" aria-label={name}><div className="doc-pane-head">{controls}</div><div className="doc-pane-body" /></section>;
  return <DocPane docId={target.docId} ver={ver} label={`${name}: ${doc?.title ?? ''}`} controls={controls} />;
}

/** 같은 기획서의 두 버전이면 바뀐 곳 비교로 이어 준다 */
function DiffLink({ a, b }: { a: SideTarget; b: SideTarget }) {
  const doc = useDocument(a.docId).data;
  const list = useRevisionList(a.docId).data ?? [];
  const id = (t: SideTarget) => {
    if (t.ver === 'draft') return doc?.head_rev_id;
    return t.ver ? list.find((r) => `v${r.version_no}` === t.ver)?.id : doc?.latest_published_rev_id ?? doc?.head_rev_id;
  };
  const x = id(a), y = id(b);
  return x && y && x !== y ? <Link className="btn" to={`/docs/${a.docId}/diff?a=${Math.min(x, y)}&b=${Math.max(x, y)}`}><GitCompare size={15} aria-hidden /> 바뀐 곳 비교</Link> : null;
}
