// v0.5.4 확인 이후 수정된 부분 노란 강조.
// 내가 "확인"한 뒤 원본이 수정되면(v_doc_checks.stale) 기획서 보기 화면에서 확인 시점 리비전과 지금 보는 리비전을 비교해
// 바뀐 블록을 노란 박스로 칠하고, 위쪽 막대에 "확인 이후 N곳 바뀜"·이전/다음 이동·강조 끄기를 둔다.
// - 기준 리비전: 초안 탭은 확인할 때의 원본 리비전, 확정본 탭은 확인할 때의 확정 리비전(없으면 원본 리비전).
// - 다시 "확인"하면 stale이 풀려 강조가 사라진다. 확인한 적 없는 기획서, 특정 버전(/v/N) 보기, 편집 화면은 강조하지 않는다.
// - 캔버스는 블록 강조 대신 비교 화면으로 안내한다.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Eye, EyeOff, GitCompare } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { select } from '../lib/api';
import { useRevision } from '../lib/queries';
import { renderMarkdown } from '../lib/markdown';
import type { DocumentRow, Revision } from '../lib/types';
import { docCheckInfo, useDocChecks } from '../v053/docChecks';
import type { ChangeSummary } from './changeMarks';
import { openAncestors } from '../docs/DocToc';
import './changes.css';

interface ChangeCtxValue { baselineHtml: string; report: (s: ChangeSummary) => void }
const ChangeCtx = createContext<ChangeCtxValue | null>(null);
/** RevisionBody가 읽는다. 강조할 때만 값이 있다. */
export const useChangeBaseline = () => useContext(ChangeCtx);

interface MyCheck { head_rev_id: number; published_rev_id: number | null; checked_at: string }

// 내 체크의 기준 리비전. 표 doc_checks는 회원이 읽을 수 있다(0.5.3, RLS). 키가 doc-checks로 시작해 체크·동기화 때 함께 새로 읽는다.
function useMyCheck(docId: number, uid: string | undefined) {
  return useQuery({
    queryKey: ['doc-checks', 'mine', docId, uid],
    enabled: !!uid,
    staleTime: 30_000,
    queryFn: () => select<MyCheck | null>((s) => s.from('doc_checks').select('head_rev_id,published_rev_id,checked_at')
      .eq('document_id', docId).eq('user_id', uid!).maybeSingle()),
  });
}

/** 보는 탭에 맞는 기준 리비전 id */
export function baselineRevId(mine: MyCheck | null | undefined, tab: 'draft' | 'published'): number | null {
  if (!mine) return null;
  return tab === 'draft' ? mine.head_rev_id : mine.published_rev_id ?? mine.head_rev_id;
}

export function changeCountText(s: ChangeSummary): string {
  const parts = [s.added && `추가 ${s.added}`, s.changed && `변경 ${s.changed}`, s.removed && `삭제 ${s.removed}`].filter(Boolean);
  return parts.join(' · ');
}

export function ChangeHighlight({ doc, revision, tab, version, children }: {
  doc: DocumentRow; revision: Revision; tab: 'draft' | 'published'; version?: number; children: ReactNode;
}) {
  const { profile, offline } = useAuth();
  const checks = useDocChecks();
  const stale = !offline && !version && !doc.deleted_at && docCheckInfo(checks.data, doc.id, profile?.id).mine === 'stale';
  const mine = useMyCheck(doc.id, stale ? profile?.id : undefined);
  const baseId = stale ? baselineRevId(mine.data, tab) : null;
  const same = baseId !== null && baseId === revision.id;
  const base = useRevision(baseId !== null && !same ? baseId : null);
  const canvas = doc.kind === 'canvas';
  const baselineHtml = useMemo(() => (base.data && !canvas ? renderMarkdown(base.data.content) : null), [base.data, canvas]);
  // 요약은 어느 기준 본문으로 만든 것인지와 함께 둔다. 본문(MarkdownView)의 effect가 이 컴포넌트 effect보다 먼저 돌기 때문에
  // effect로 초기화하면 방금 받은 요약을 지운다.
  const [reported, setReported] = useState<{ base: string; s: ChangeSummary } | null>(null);
  const summary = reported && reported.base === baselineHtml ? reported.s : null;
  const [on, setOn] = useState(true);
  const [nav, setNav] = useState<{ base: string | null; idx: number }>({ base: null, idx: -1 });
  const idx = nav.base === baselineHtml ? nav.idx : -1;
  const box = useRef<HTMLDivElement>(null);
  const ctx = useMemo(() => (baselineHtml !== null
    ? { baselineHtml, report: (s: ChangeSummary) => setReported({ base: baselineHtml, s }) } : null), [baselineHtml]);

  const go = useCallback((dir: 1 | -1) => {
    const els = Array.from(box.current?.querySelectorAll<HTMLElement>('.v054-hunk') ?? []);
    if (!els.length) return;
    const n = idx < 0 ? (dir > 0 ? 0 : els.length - 1) : (idx + dir + els.length) % els.length;
    setNav({ base: baselineHtml, idx: n });
    els.forEach((e) => e.classList.remove('v054-focus'));
    els[n].classList.add('v054-focus');
    openAncestors(els[n]);
    els[n].scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [idx, baselineHtml]);

  const compare = baseId !== null && !same ? `/docs/${doc.id}/diff?a=${baseId}&b=${revision.id}` : null;
  let bar: ReactNode = null;
  if (stale && mine.data) {
    if (same) {
      const draftChanged = tab === 'published' && doc.publish_state !== 'published' && doc.head_rev_id !== mine.data.head_rev_id;
      bar = <div className="v054-bar v054-bar-quiet" role="status">
        <span>확인한 뒤 이 {tab === 'draft' ? '초안' : '확정본'}은 바뀌지 않았습니다.</span>
        {draftChanged && <Link to={`/docs/${doc.id}?tab=draft`}>바뀐 작성 중 초안 보기</Link>}
      </div>;
    } else if (canvas && baseId !== null) {
      bar = <div className="v054-bar" role="status">
        <span className="v054-bar-title">확인 이후 캔버스가 바뀌었습니다</span>
        {compare && <Link className="btn small-btn" to={compare}><GitCompare size={14} aria-hidden /> 확인 시점과 비교</Link>}
      </div>;
    } else if (summary) {
      bar = summary.hunks === 0
        ? <div className="v054-bar v054-bar-quiet" role="status"><span>확인 이후 본문 내용은 그대로입니다.</span></div>
        : <div className="v054-bar" role="status" aria-label="확인 이후 바뀐 곳">
          <span className="v054-bar-title">확인 이후 <b>{summary.hunks}곳</b> 바뀜</span>
          <span className="v054-bar-detail small">{changeCountText(summary)}</span>
          <span className="v054-bar-actions">
            <button type="button" className="small-btn" disabled={!on} onClick={() => go(-1)} title="이전 변경으로 이동" aria-label="이전 변경"><ChevronUp size={14} aria-hidden /> 이전</button>
            <button type="button" className="small-btn" disabled={!on} onClick={() => go(1)} title="다음 변경으로 이동" aria-label="다음 변경"><ChevronDown size={14} aria-hidden /> 다음</button>
            {on && idx >= 0 && <span className="small muted v054-bar-pos">{idx + 1}/{summary.hunks}</span>}
            <button type="button" className="small-btn" aria-pressed={!on} onClick={() => setOn(!on)}>
              {on ? <><EyeOff size={14} aria-hidden /> 강조 끄기</> : <><Eye size={14} aria-hidden /> 강조 켜기</>}
            </button>
            {compare && <Link className="small" to={compare}>비교 화면</Link>}
          </span>
          <span className="v054-bar-hint small muted">위쪽 "다시 확인"을 누르면 강조가 사라집니다.</span>
        </div>;
    }
  }
  return <>
    {bar}
    <div ref={box} className={`v054-hl${on ? '' : ' v054-off'}`}>
      <ChangeCtx.Provider value={ctx}>{children}</ChangeCtx.Provider>
    </div>
  </>;
}
