// 직군 표시(이름·순서·숨김)를 관리자 설정으로 바꾼다. 코드 값(dev, art3d, common, planning)은 그대로다.
// DISCIPLINE·PROFILE_DISCIPLINE 표를 제자리에서 고쳐서, 이 표를 읽는 기존 화면이 그대로 새 이름을 쓴다.
import { DISCIPLINE, PROFILE_DISCIPLINE } from '../lib/format';
import { useDisciplineSettings } from '../lib/queries/v3';
import type { Discipline, DisciplineSetting } from '../lib/types';

const DEFAULT_DISCIPLINE = { ...DISCIPLINE };
const DEFAULT_PROFILE_DISCIPLINE = { ...PROFILE_DISCIPLINE };
export const hiddenDisciplines = new Set<string>();

function rebuild<K extends string>(target: Record<K, string>, defaults: Record<K, string>, rows: DisciplineSetting[]) {
  const keys = Object.keys(defaults) as K[];
  const order = (k: K) => rows.find((r) => r.code === k)?.sort_order ?? 1000 + keys.indexOf(k);
  const sorted = [...keys].sort((a, b) => order(a) - order(b));
  for (const k of keys) delete target[k];
  for (const k of sorted) target[k] = rows.find((r) => r.code === k)?.label || defaults[k];
}

let applied: DisciplineSetting[] | null = null;
export function applyDisciplineSettings(rows: DisciplineSetting[]) {
  if (rows === applied) return;
  applied = rows;
  rebuild(DISCIPLINE, DEFAULT_DISCIPLINE, rows);
  rebuild(PROFILE_DISCIPLINE, DEFAULT_PROFILE_DISCIPLINE, rows);
  hiddenDisciplines.clear();
  for (const r of rows) if (r.hidden) hiddenDisciplines.add(r.code);
}

// 레이아웃에서 부른다. 설정이 오면 표를 고치고 레이아웃이 다시 그려지면서 화면에 반영된다.
// 이전 DB(표 없음)면 오류를 무시하고 기본 이름을 쓴다.
export function useDisciplineSync(enabled: boolean) {
  const q = useDisciplineSettings(enabled);
  if (q.data) applyDisciplineSettings(q.data);
}

// 새로 고를 수 있는 기획서 직군 (숨긴 직군은 지금 값일 때만 보인다)
export function disciplineChoices(current?: Discipline | null): [Discipline, string][] {
  return (Object.entries(DISCIPLINE) as [Discipline, string][]).filter(([k]) => !hiddenDisciplines.has(k) || k === current);
}
