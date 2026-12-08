import type { Build } from './types';

// 빌드 쓰기 가능 여부 (DB의 lock_build_for_write와 같은 규칙. 최종 판단은 서버)
// - 완료·보관 빌드: 아무도 못 씀 (관리자는 먼저 되돌림)
// - 한 번 완료된 뒤 되돌린 빌드: 관리자만
export function canWriteBuild(b: Pick<Build, 'status' | 'first_done_at'> | null | undefined, canEdit: boolean, isAdmin: boolean): boolean {
  if (!b || !canEdit) return false;
  if (b.status === 'done' || b.status === 'archived') return false;
  if (b.first_done_at && !isAdmin) return false;
  return true;
}
