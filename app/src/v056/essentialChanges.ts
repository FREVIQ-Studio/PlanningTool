// v0.5.6 홈 "최근 변경": 팀원이 꼭 알아야 하는 변경만 남긴다.
// 댓글·확인 체크·검토 요청·첨부·순서 바꾸기·관리 작업은 빼고, 같은 사람이 짧은 시간에 여러 번 저장한 본문은 한 줄로 묶는다.
// 전체 기록은 그대로 "이력" 화면에 있고, 댓글·멘션 알림도 알림함에 그대로 온다.
import type { ChangeLogRow } from '../lib/types';

export type EssentialChangeRow = ChangeLogRow & {
  /** 배지 글자를 바꿀 때(예: 묶은 저장 → "내용 수정") */
  label?: string;
  /** 한 줄로 묶은 저장 횟수 */
  count?: number;
};

/** 같은 사람이 같은 기획서를 이 시간 안에 이어서 저장하면 한 줄로 묶는다. */
export const SAVE_GROUP_MS = 30 * 60 * 1000;

/** 서버에서 먼저 거르는 동작 목록. 실제 남김 여부는 isEssentialChange가 행 내용까지 보고 정한다. */
export const ESSENTIAL_ACTIONS = [
  'create', 'update', 'delete', 'restore', 'save_revision', 'publish', 'review_decide',
  'status', 'complete', 'reopen', 'carry_over', 'repin', 'assign_build', 'unassign_build', 'set_doc_plan',
  'issue_create', 'issue_update', 'issue_move', 'issue_build', 'issue_reassign', 'issue_delete',
] as const;

const ALWAYS = new Set<string>([
  'save_revision', 'publish', 'review_decide', 'restore',
  'status', 'complete', 'reopen', 'carry_over', 'repin', 'assign_build', 'unassign_build', 'set_doc_plan',
  'issue_create', 'issue_build', 'issue_reassign', 'issue_delete',
]);
/** 생성·삭제는 기획서·빌드·항목만(첨부·카테고리·설정·캘린더·계정은 뺀다). */
const MAIN_ENTITIES = new Set(['document', 'build', 'item']);

type Snapshot = Record<string, unknown>;
const snap = (row: ChangeLogRow, side: 'before' | 'after'): Snapshot | null => {
  const value = row.data?.[side];
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Snapshot : null;
};
/** before/after 중 하나라도 주어진 필드가 바뀌었는가. 기록에 before/after가 없으면 알 수 없으니 남긴다. */
function changed(row: ChangeLogRow, fields: string[]): boolean {
  const before = snap(row, 'before');
  const after = snap(row, 'after');
  if (!before || !after) return true;
  return fields.some((field) => field in before && JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null));
}

export function isEssentialChange(row: ChangeLogRow): boolean {
  const { action, entity_type: entity } = row;
  if (ALWAYS.has(action)) return true;
  switch (action) {
    case 'create':
    case 'delete':
      return MAIN_ENTITIES.has(entity);
    case 'update':
      // 기획서: 폴더 이동(상위 변경)만. 빌드: 이름·목표일 등 정보. 항목: 제목·범위 메모.
      if (entity === 'document') return changed(row, ['parent_id']);
      if (entity === 'build') return true;
      if (entity === 'item') return changed(row, ['title', 'scope_note']);
      return false;
    case 'issue_update':
      return changed(row, ['title', 'status', 'assignee_id', 'due_date', 'priority']);
    case 'issue_move': {
      // 같은 칸 안에서 순서만 바꾼 이동은 뺀다
      if (snap(row, 'before') && snap(row, 'after')) return changed(row, ['status', 'assignee_id']);
      const m = /이동: (\S+) → (\S+)/.exec(row.summary);
      return !m || m[1] !== m[2];
    }
    default:
      return false;
  }
}

const savedTitle = (row: ChangeLogRow): string => {
  const title = row.data?.title;
  if (typeof title === 'string' && title) return title;
  return row.summary.replace(/ 저장 \(리비전 \d+\)$/, '');
};
const revNo = (row: ChangeLogRow): number | null => {
  const rev = row.data?.rev_no;
  if (typeof rev === 'number') return rev;
  const m = /리비전 (\d+)\)$/.exec(row.summary);
  return m ? Number(m[1]) : null;
};

interface SaveGroup { row: EssentialChangeRow; oldestAt: number; fromRev: number | null; toRev: number | null; titleChanged: boolean }

function describe(group: SaveGroup): EssentialChangeRow {
  const { row, fromRev, toRev, titleChanged } = group;
  const count = row.count ?? 1;
  const rev = toRev === null ? '' : fromRev !== null && fromRev !== toRev ? `리비전 ${fromRev}–${toRev}` : `리비전 ${toRev}`;
  const detail = [rev, count > 1 ? `저장 ${count}회` : ''].filter(Boolean).join(' · ');
  return {
    ...row,
    label: titleChanged ? '제목 변경' : '내용 수정',
    summary: `${savedTitle(row)}${detail ? ` (${detail})` : ''}`,
  };
}

/**
 * 최신순 행에서 필수 변경만 고르고, 같은 사람·같은 기획서의 연속 저장(SAVE_GROUP_MS 안)을 한 줄로 묶는다.
 * 묶은 줄은 가장 최근 저장의 시각·링크를 쓴다.
 */
export function essentialChanges(rows: ChangeLogRow[], limit = 15): EssentialChangeRow[] {
  const sorted = [...rows].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id - a.id);
  const out: (EssentialChangeRow | SaveGroup)[] = [];
  const open = new Map<string, SaveGroup>();
  for (const row of sorted) {
    if (!isEssentialChange(row)) continue;
    if (row.action !== 'save_revision' || row.document_id === null) { out.push(row); continue; }
    const at = Date.parse(row.at);
    const key = `${row.actor_id ?? ''}|${row.document_id}`;
    const group = open.get(key);
    const rev = revNo(row);
    if (group && group.oldestAt - at <= SAVE_GROUP_MS) {
      group.oldestAt = at;
      group.row.count = (group.row.count ?? 1) + 1;
      if (rev !== null) group.fromRev = group.fromRev === null ? rev : Math.min(group.fromRev, rev);
      group.titleChanged ||= row.data?.title_changed === true;
      continue;
    }
    const next: SaveGroup = { row: { ...row, count: 1 }, oldestAt: at, fromRev: rev, toRev: rev, titleChanged: row.data?.title_changed === true };
    open.set(key, next);
    out.push(next);
  }
  return out.map((entry) => 'oldestAt' in entry ? describe(entry) : entry).slice(0, limit);
}
