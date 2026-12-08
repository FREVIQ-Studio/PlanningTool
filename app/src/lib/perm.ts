import type { Build, Role, UserStatus } from './types';

// 빌드 쓰기 가능 여부 (DB의 lock_build_for_write와 같은 규칙. 최종 판단은 서버)
// - 완료·보관 빌드: 아무도 못 씀 (관리자는 먼저 되돌림)
// - 한 번 완료된 뒤 되돌린 빌드: 관리자만
export function canWriteBuild(b: Pick<Build, 'status' | 'first_done_at'> | null | undefined, canEdit: boolean, isAdmin: boolean): boolean {
  if (!b || !canEdit) return false;
  if (b.status === 'done' || b.status === 'archived') return false;
  if (b.first_done_at && !isAdmin) return false;
  return true;
}

const RANK: Record<Role, number> = { ai_drafter: 0, viewer: 1, editor: 2, admin: 3 };

// 화면 권한 (서버가 최종 판단). 최소 버전보다 낮은 앱은 관리자도 쓰기 불가 (DESIGN-v2 B12)
export function permissions(profile: { role: Role; status: UserStatus } | null, outdated: boolean) {
  const active = !!profile && profile.status === 'active';
  const rank = active ? RANK[profile!.role] : -1;
  const isAdminRole = active && profile!.role === 'admin';
  const isHuman = active && profile!.role !== 'ai_drafter';
  return {
    isAdminRole,                                // 관리자 화면 열람
    isAdmin: isAdminRole && !outdated,          // 관리자 쓰기
    canEdit: rank >= RANK.editor && !outdated,  // 작성자 이상 쓰기
    canParticipate: isHuman && !outdated,       // 댓글·열람 확인 (사람 회원)
    isAi: active && profile!.role === 'ai_drafter',
    hasRole: (min: Role) => rank >= RANK[min],
  };
}
