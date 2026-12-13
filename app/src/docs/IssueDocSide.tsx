// 이슈 옆에 기준 기획서를 읽기 전용으로 둔다. 좁은 창에서는 접힌 채로 시작한다.
import { useState, type ReactNode } from 'react';
import { BookOpen, PanelLeftClose } from 'lucide-react';
import { useDocuments } from '../lib/queries';
import type { IssueDetailRow, IssueSpecLinkRow } from '../lib/types';
import { Segmented } from '../components/ui/index';
import { DocPane, useNarrow } from './DocPane';
import { issueRefs, refChoices, type IssueRef } from './sideRefs';

const KEY = 'folio.issue-side';
const load = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const save = (on: boolean) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* 이번 실행 동안만 */ } };

export function IssueDocSide({ issue, specs, children }: { issue: IssueDetailRow; specs: IssueSpecLinkRow[]; children: ReactNode }) {
  const narrow = useNarrow();
  const [wideOpen, setWideOpen] = useState(load);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const open = narrow ? narrowOpen : wideOpen;
  const toggle = () => { if (narrow) setNarrowOpen(!open); else { save(!open); setWideOpen(!open); } };
  return <div className="doc-side" data-open={open || undefined} data-narrow={narrow || undefined}>
    <div className="doc-side-bar">
      <button type="button" className="doc-side-toggle" aria-expanded={open} title={open ? '기획서 창 닫기' : '이 이슈의 기획서를 옆에 두고 보기'} onClick={toggle}>
        {open ? <PanelLeftClose size={15} aria-hidden /> : <BookOpen size={15} aria-hidden />} {open ? '기획서 접기' : '기획서 옆에 보기'}</button>
    </div>
    {open && <SideDoc key={issue.id} issue={issue} specs={specs} />}
    <div className="doc-side-main">{children}</div>
  </div>;
}

function SideDoc({ issue, specs }: { issue: IssueDetailRow; specs: IssueSpecLinkRow[] }) {
  const docs = useDocuments();
  const [picked, setPicked] = useState<number | null>(null);
  const [ver, setVer] = useState<string | null>(null);
  const all = docs.data ?? [];
  const refs = issueRefs(issue, specs, all);
  const others = all.filter((d) => !d.deleted_at && !refs.some((r) => r.docId === d.id));
  const other = picked !== null ? others.find((d) => d.id === picked) : undefined;
  const ref: IssueRef | undefined = refs.find((r) => r.docId === picked) ?? (other ? { docId: other.id, title: other.title, base: null, from: 'picked' } : refs[0]);
  const choices = ref ? refChoices(ref, all.find((d) => d.id === ref.docId)?.latest_version_no ?? null) : [];
  const now = choices.find((c) => c.value === ver) ?? choices[0];
  const picker = <select aria-label="옆에 볼 기획서" value={ref?.docId ?? ''} onChange={(e) => { setPicked(Number(e.target.value) || null); setVer(null); }}>
    {!ref && <option value="">참고할 기획서 고르기…</option>}
    {refs.length > 0 && <optgroup label="이 이슈의 기획서">{refs.map((r) => <option key={r.docId} value={r.docId}>DOC-{r.docId} {r.title}</option>)}</optgroup>}
    <optgroup label="다른 기획서(참고)">{others.map((d) => <option key={d.id} value={d.id}>DOC-{d.id} {d.title}</option>)}</optgroup>
  </select>;
  if (!ref) return <section className="doc-pane" aria-label="기획서">
    <div className="doc-pane-head">{picker}</div>
    <div className="doc-pane-body"><p className="muted">이 이슈에는 연결된 기획서가 없습니다. 참고할 기획서를 고르면 여기에 보입니다.</p></div>
  </section>;
  return <DocPane docId={ref.docId} ver={now.value} label={`${ref.title} ${now.label}`} controls={<>
    {picker}
    {choices.length > 1
      ? <Segmented label="볼 버전" options={choices} value={now.value} onChange={setVer} />
      : <span className={`doc-pane-tag${ref.base ? ' is-base' : ''}`}>{now.label}</span>}
    {!ref.base && ref.from !== 'picked' && <span className="small muted">고정된 기준 버전이 없습니다</span>}
  </>} />;
}
