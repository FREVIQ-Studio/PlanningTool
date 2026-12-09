// v0.5.3 기획서 "확인함" 체크.
// 사용자별 체크는 계정에 저장한다(doc_checks, set_doc_check). 체크한 뒤 원본에 새 리비전·새 확정 버전이 생기면
// 서버 뷰(v_doc_checks.stale)가 true가 되어 "수정됨, 다시 확인 필요"로 보인다. 팀원 명단은 회원 모두가 읽는다.
import { useCallback, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, RotateCcw } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc, select } from '../lib/api';
import { useRun, useToast } from '../components/ui';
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

// v0.5.4 상위 기획서(폴더) 확인: 하위 전체의 내 확인 상태를 모아 본다.
export interface TreeCheck { total: number; checked: number }
export type DocCheckView = DocCheckState | 'partial';
type TreeDoc = { id: number; parent_id: number | null; deleted_at: string | null };

/** 삭제되지 않은 모든 하위(손자까지) id. 순환이 있어도 멈춘다. */
export function descendantIds(docs: readonly TreeDoc[] | undefined, id: number): number[] {
  if (!docs) return [];
  const kids = new Map<number, number[]>();
  for (const d of docs) {
    if (d.deleted_at || d.parent_id === null) continue;
    const list = kids.get(d.parent_id);
    if (list) list.push(d.id); else kids.set(d.parent_id, [d.id]);
  }
  const out: number[] = [];
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    for (const k of kids.get(queue.shift()!) ?? []) {
      if (seen.has(k)) continue;
      seen.add(k); out.push(k); queue.push(k);
    }
  }
  return out;
}

export function treeCheck(map: CheckMap | undefined, ids: readonly number[], uid: string | undefined): TreeCheck {
  return { total: ids.length, checked: ids.filter((id) => docCheckInfo(map, id, uid).mine === 'checked').length };
}

/** 화면 표시 상태. 하위가 있으면 일부만 확인된 경우 'partial'(반쯤 찬 원). 내 확인이 수정됨이면 그대로 수정됨. */
export function checkView(info: DocCheckInfo, tree?: TreeCheck): DocCheckView {
  if (!tree?.total || info.mine === 'stale') return info.mine;
  if (info.mine === 'checked') return tree.checked === tree.total ? 'checked' : 'partial';
  return tree.checked > 0 ? 'partial' : 'none';
}

export const treeLabel = (tree?: TreeCheck) => (tree?.total ? `하위 ${tree.checked}/${tree.total} 확인` : '');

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

interface PrevCheck { document_id: number; checked: boolean; checked_at: string | null; head_rev_id: number | null; published_rev_id: number | null }

// 상위 기획서와 그 아래 모든 하위를 한 번의 요청으로 확인·해제한다. 토스트의 "실행 취소"로 이전 상태로 되돌린다.
export function useToggleDocTree() {
  const qc = useQueryClient();
  const run = useRun();
  const toast = useToast();
  const { profile } = useAuth();
  return useCallback(async (docId: number, ids: readonly number[], next: boolean) => {
    const uid = profile?.id;
    if (!uid) return;
    const all = [docId, ...ids];
    const before = qc.getQueryData<CheckMap>(KEY);
    qc.setQueryData<CheckMap>(KEY, (m) => {
      const copy: CheckMap = new Map(m ?? []);
      const at = new Date().toISOString();
      for (const id of all) {
        const rows = (copy.get(id) ?? []).filter((r) => r.user_id !== uid);
        if (next) rows.push({ document_id: id, user_id: uid, display_name: profile.display_name ?? null, checked_at: at, stale: false });
        if (rows.length) copy.set(id, rows); else copy.delete(id);
      }
      return copy;
    });
    const res = await run(() => rpc<{ count: number; previous: PrevCheck[] }>('set_doc_check_tree', { p_document_id: docId, p_checked: next }));
    if (res === undefined) qc.setQueryData(KEY, before);
    else {
      toast(`${next ? '확인함으로 표시했습니다' : '확인 표시를 해제했습니다'} (하위 포함 ${res.count}개)`, 'ok', {
        label: '실행 취소',
        run: () => void run(() => rpc('restore_doc_checks', { p_rows: res.previous }), '되돌렸습니다.')
          .finally(() => void qc.invalidateQueries({ queryKey: KEY })),
      });
    }
    void qc.invalidateQueries({ queryKey: KEY });
  }, [qc, run, toast, profile]);
}

function HalfCircle({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
    <circle cx="12" cy="12" r="10" /><path d="M12 2a10 10 0 0 1 0 20z" fill="currentColor" />
  </svg>;
}
const ICON = { none: Circle, checked: CheckCircle2, stale: RotateCcw, partial: HalfCircle } as const;
const LABEL = { none: '확인 안 함', checked: '확인함', stale: '수정됨, 다시 확인 필요', partial: '하위 일부만 확인' } as const;

// 마우스를 올리거나 키보드로 초점을 주면 팀원 확인 명단을 띄운다(표 스크롤 영역에 잘리지 않게 body에 고정 위치로).
function RosterHover({ info, tree, className, children }: { info: DocCheckInfo; tree?: TreeCheck; className: string; children: ReactNode }) {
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
          {!!tree?.total && <div className="v054-pop-tree">{treeLabel(tree)} · 누르면 하위까지 한 번에 {checkView(info, tree) === 'checked' ? '해제' : '확인'}</div>}
        </div>, document.body)}
    </span>
  );
}

function useCheckClick(docId: number, view: DocCheckView, tree: readonly number[] | undefined) {
  const toggle = useToggleDocCheck();
  const toggleTree = useToggleDocTree();
  const [busy, setBusy] = useState(false);
  const click = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (tree?.length) await toggleTree(docId, tree, view !== 'checked');
      else await toggle(docId, view !== 'checked');
    } finally { setBusy(false); }
  };
  return { busy, click };
}

// 목록·카드용 작은 체크 아이콘. 팀원 확인 수를 옆에 붙이고, 명단은 마우스를 올리면 보인다.
// tree: 하위 기획서 id(손자까지). 있으면 누를 때 하위까지 한 번에 확인·해제한다(v0.5.4).
export function DocCheckToggle({ docId, title, map, tree }: { docId: number; title: string; map: CheckMap | undefined; tree?: readonly number[] }) {
  const { profile, canParticipate, offline } = useAuth();
  const info = docCheckInfo(map, docId, profile?.id);
  const tc = tree?.length ? treeCheck(map, tree, profile?.id) : undefined;
  const view = checkView(info, tc);
  const { busy, click } = useCheckClick(docId, view, tree);
  if (offline || !map) return null;
  const Icon = ICON[view];
  const count = info.fresh.length;
  const summary = `${LABEL[view]}, 팀원 ${count}명 확인${tc ? `, ${treeLabel(tc)}` : ''}`;
  const action = view === 'checked' ? (tc ? '누르면 하위까지 해제' : '누르면 해제') : (tc ? '누르면 하위까지 확인함' : '누르면 확인함');
  return (
    <RosterHover info={info} tree={tc} className={`v053-check v053-check-${view}`}>
      {canParticipate
        ? <button type="button" className="v053-check-btn" disabled={busy} aria-pressed={view === 'checked' ? true : view === 'partial' ? 'mixed' : false}
            aria-label={`${title}: ${summary}. ${action}`} onClick={() => void click()}>
            <Icon size={15} aria-hidden />
          </button>
        : <span className="v053-check-btn" aria-label={summary}><Icon size={15} aria-hidden /></span>}
      {info.mine === 'stale' && <span className="v053-check-stale-label" aria-hidden>수정됨</span>}
      {count > 0 && <span className="v053-check-count" aria-hidden>{count}</span>}
    </RosterHover>
  );
}

// 기획서 화면 상단 버튼: 내 상태를 글자로 보이고, 팀원 확인 수를 옆에 작게 보인다(명단은 마우스를 올리면).
export function DocCheckButton({ docId, tree }: { docId: number; tree?: readonly number[] }) {
  const { profile, canParticipate, offline } = useAuth();
  const checks = useDocChecks();
  const info = docCheckInfo(checks.data, docId, profile?.id);
  const tc = tree?.length ? treeCheck(checks.data, tree, profile?.id) : undefined;
  const view = checkView(info, tc);
  const { busy, click } = useCheckClick(docId, view, tree);
  if (offline || !checks.data) return null;
  const Icon = ICON[view];
  const label = view === 'checked' ? '확인함' : view === 'stale' ? '수정됨 · 다시 확인' : view === 'partial' ? `${treeLabel(tc)} · 모두 확인` : '확인하기';
  const hint = view === 'checked' ? `누르면 확인 표시를 해제합니다${tc ? ' (하위 포함)' : ''}` : `읽고 확인했다고 표시합니다${tc ? ' (하위 포함)' : ''}`;
  return (
    <RosterHover info={info} tree={tc} className={`v053-check-head v053-check-${view}`}>
      {canParticipate && <button type="button" className="v053-check-main" disabled={busy} aria-pressed={view === 'checked' ? true : view === 'partial' ? 'mixed' : false}
        title={hint} onClick={() => void click()}>
        <Icon size={16} aria-hidden /> {label}
      </button>}
      <span className="v053-check-roster small muted" tabIndex={0}>
        {info.fresh.length ? `확인 ${info.fresh.length}명` : '확인한 팀원 없음'}
        {info.stale.length > 0 && ` · 수정 전 ${info.stale.length}명`}
      </span>
    </RosterHover>
  );
}
