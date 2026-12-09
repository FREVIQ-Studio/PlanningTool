// v0.5.3 기획서 "확인함" 체크.
// 사용자별 체크는 계정에 저장한다(doc_checks, set_doc_check). 체크한 뒤 원본에 새 리비전·새 확정 버전이 생기면
// 서버 뷰(v_doc_checks.stale)가 true가 되어 "수정됨, 다시 확인 필요"로 보인다. 팀원 명단은 회원 모두가 읽는다.
import { useCallback, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, RotateCcw } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc, select } from '../lib/api';
import { useRun } from '../components/ui';
import './docChecks.css';

export interface DocCheckRow { document_id: number; user_id: string; display_name: string | null; checked_at: string; stale: boolean }
export type DocCheckState = 'none' | 'checked' | 'stale';
export interface DocCheckInfo { mine: DocCheckState; fresh: DocCheckRow[]; stale: DocCheckRow[] }
type CheckMap = Map<number, DocCheckRow[]>;

const KEY = ['doc-checks'];
const EMPTY: DocCheckInfo = { mine: 'none', fresh: [], stale: [] };

export function useDocChecks() {
  const { profile, offline } = useAuth();
  return useQuery({
    queryKey: KEY, enabled: !!profile && !offline, staleTime: 30_000,
    queryFn: async () => {
      const rows = await select<DocCheckRow[]>((s) => s.from('v_doc_checks')
        .select('document_id,user_id,display_name,checked_at,stale').order('checked_at'));
      const map: CheckMap = new Map();
      for (const r of rows) {
        const list = map.get(r.document_id);
        if (list) list.push(r); else map.set(r.document_id, [r]);
      }
      return map;
    },
  });
}

export function docCheckInfo(map: CheckMap | undefined, docId: number, uid: string | undefined): DocCheckInfo {
  const rows = map?.get(docId);
  if (!rows?.length) return EMPTY;
  const mineRow = uid ? rows.find((r) => r.user_id === uid) : undefined;
  return {
    mine: !mineRow ? 'none' : mineRow.stale ? 'stale' : 'checked',
    fresh: rows.filter((r) => !r.stale),
    stale: rows.filter((r) => r.stale),
  };
}

// "확인 안 함" 필터: 내가 체크하지 않았거나, 체크 뒤 수정돼 다시 확인해야 하는 기획서
export const needsMyCheck = (info: DocCheckInfo) => info.mine !== 'checked';

export function docCheckTitle(info: DocCheckInfo): string {
  const names = (rows: DocCheckRow[]) => rows.map((r) => r.display_name ?? '(이름 없음)').join(', ');
  const mine = info.mine === 'checked' ? '내 확인: 확인함 (누르면 해제)'
    : info.mine === 'stale' ? '내 확인: 확인 뒤 수정됨 — 누르면 다시 확인'
      : '내 확인: 아직 안 함 (누르면 확인함)';
  const lines = [mine, info.fresh.length ? `확인 ${info.fresh.length}명: ${names(info.fresh)}` : '최신 내용을 확인한 팀원 없음'];
  if (info.stale.length) lines.push(`수정 전 확인 ${info.stale.length}명: ${names(info.stale)}`);
  return lines.join('\n');
}

export function useToggleDocCheck() {
  const qc = useQueryClient();
  const run = useRun();
  const { profile } = useAuth();
  return useCallback(async (docId: number, next: boolean) => {
    const uid = profile?.id;
    if (!uid) return;
    const before = qc.getQueryData<CheckMap>(KEY);
    // 낙관적 반영: 내 행만 바꾼다
    qc.setQueryData<CheckMap>(KEY, (m) => {
      const copy: CheckMap = new Map(m ?? []);
      const rows = (copy.get(docId) ?? []).filter((r) => r.user_id !== uid);
      if (next) rows.push({ document_id: docId, user_id: uid, display_name: profile.display_name ?? null, checked_at: new Date().toISOString(), stale: false });
      if (rows.length) copy.set(docId, rows); else copy.delete(docId);
      return copy;
    });
    const res = await run(() => rpc('set_doc_check', { p_document_id: docId, p_checked: next }),
      next ? '확인함으로 표시했습니다.' : '확인 표시를 해제했습니다.');
    if (res === undefined) qc.setQueryData(KEY, before);
    void qc.invalidateQueries({ queryKey: KEY });
  }, [qc, run, profile]);
}

const ICON = { none: Circle, checked: CheckCircle2, stale: RotateCcw } as const;
const LABEL = { none: '확인 안 함', checked: '확인함', stale: '수정됨, 다시 확인 필요' } as const;

// 마우스를 올리거나 키보드로 초점을 주면 팀원 확인 명단을 띄운다(표 스크롤 영역에 잘리지 않게 body에 고정 위치로).
function RosterHover({ info, className, children }: { info: DocCheckInfo; className: string; children: ReactNode }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const show = (e: { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt({ x: Math.min(r.left, window.innerWidth - 280), y: r.bottom + 6 });
  };
  const hide = () => setAt(null);
  const names = (rows: DocCheckRow[]) => rows.map((r) => r.display_name ?? '(이름 없음)').join(', ');
  return (
    <span className={className} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {at && createPortal(
        <div className="v053-check-pop" role="tooltip" style={{ left: at.x, top: at.y }}>
          <div className={`v053-pop-mine v053-pop-${info.mine}`}>{info.mine === 'checked' ? '내 확인: 확인함' : info.mine === 'stale' ? '내 확인 뒤 수정됨 · 다시 확인 필요' : '내 확인: 아직 안 함'}</div>
          <div>{info.fresh.length ? <><b>확인 {info.fresh.length}명</b> · {names(info.fresh)}</> : <span className="muted">최신 내용을 확인한 팀원 없음</span>}</div>
          {info.stale.length > 0 && <div className="muted">수정 전 확인 {info.stale.length}명 · {names(info.stale)}</div>}
        </div>, document.body)}
    </span>
  );
}

function useCheckClick(docId: number, mine: DocCheckState) {
  const toggle = useToggleDocCheck();
  const [busy, setBusy] = useState(false);
  const click = async () => {
    if (busy) return;
    setBusy(true);
    try { await toggle(docId, mine !== 'checked'); } finally { setBusy(false); }
  };
  return { busy, click };
}

// 목록·카드용 작은 체크 아이콘. 팀원 확인 수를 옆에 붙이고, 명단은 마우스를 올리면 보인다.
export function DocCheckToggle({ docId, title, map }: { docId: number; title: string; map: CheckMap | undefined }) {
  const { profile, canParticipate, offline } = useAuth();
  const info = docCheckInfo(map, docId, profile?.id);
  const { busy, click } = useCheckClick(docId, info.mine);
  if (offline || !map) return null;
  const Icon = ICON[info.mine];
  const count = info.fresh.length;
  const summary = `${LABEL[info.mine]}, 팀원 ${count}명 확인`;
  return (
    <RosterHover info={info} className={`v053-check v053-check-${info.mine}`}>
      {canParticipate
        ? <button type="button" className="v053-check-btn" disabled={busy} aria-pressed={info.mine === 'checked'}
            aria-label={`${title}: ${summary}. ${info.mine === 'checked' ? '누르면 해제' : '누르면 확인함'}`} onClick={() => void click()}>
            <Icon size={15} aria-hidden />
          </button>
        : <span className="v053-check-btn" aria-label={summary}><Icon size={15} aria-hidden /></span>}
      {info.mine === 'stale' && <span className="v053-check-stale-label" aria-hidden>수정됨</span>}
      {count > 0 && <span className="v053-check-count" aria-hidden>{count}</span>}
    </RosterHover>
  );
}

// 기획서 화면 상단 버튼: 내 상태를 글자로 보이고, 팀원 확인 수를 옆에 작게 보인다(명단은 마우스를 올리면).
export function DocCheckButton({ docId }: { docId: number }) {
  const { profile, canParticipate, offline } = useAuth();
  const checks = useDocChecks();
  const info = docCheckInfo(checks.data, docId, profile?.id);
  const { busy, click } = useCheckClick(docId, info.mine);
  if (offline || !checks.data) return null;
  const Icon = ICON[info.mine];
  const label = info.mine === 'checked' ? '확인함' : info.mine === 'stale' ? '수정됨 · 다시 확인' : '확인하기';
  return (
    <RosterHover info={info} className={`v053-check-head v053-check-${info.mine}`}>
      {canParticipate && <button type="button" className="v053-check-main" disabled={busy} aria-pressed={info.mine === 'checked'}
        title={info.mine === 'checked' ? '누르면 확인 표시를 해제합니다' : '읽고 확인했다고 표시합니다'} onClick={() => void click()}>
        <Icon size={16} aria-hidden /> {label}
      </button>}
      <span className="v053-check-roster small muted" tabIndex={0}>
        {info.fresh.length ? `확인 ${info.fresh.length}명` : '확인한 팀원 없음'}
        {info.stale.length > 0 && ` · 수정 전 ${info.stale.length}명`}
      </span>
    </RosterHover>
  );
}
