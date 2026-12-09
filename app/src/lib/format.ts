import type { BuildStatus, Discipline, ItemKind, ItemStatus, ProfileDiscipline, PublishState, Role, UserStatus } from './types';

export const BUILD_STATUS: Record<BuildStatus, string> = { planned: '예정', active: '개발 중', done: '완료', archived: '보관' };
export const ITEM_STATUS: Record<ItemStatus, string> = {
  todo: '진행 전', in_progress: '진행 중', done: '반영 완료', dropped: '제외', carried_over: '이관됨',
};
export const DISCIPLINE: Record<Discipline, string> = { planning: '기획', dev: '개발', art3d: '3D 아트', common: '공통' };
export const PROFILE_DISCIPLINE: Record<ProfileDiscipline, string> = { planning: '기획', dev: '개발', art3d: '3D 아트' };
export const KIND: Record<ItemKind, string> = { feature: '기능', resource: '리소스' };
export const ROLE: Record<Role, string> = { admin: '관리자', editor: '작성자', viewer: '열람자', ai_drafter: 'AI 초안 작성' };
export const USER_STATUS: Record<UserStatus, string> = { pending: '승인 대기', active: '활성', disabled: '비활성' };
export const PUBLISH_STATE: Record<PublishState, string> = {
  draft: '확정 전 초안', published: '확정', published_with_changes: '확정 + 작성 중 변경',
};

const dtf = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const df = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });

export function fmtDateTime(s: string | null | undefined): string {
  return s ? dtf.format(new Date(s)) : '';
}
export function fmtDate(s: string | null | undefined): string {
  if (!s) return '';
  return df.format(new Date(s.length === 10 ? `${s}T00:00:00` : s));
}
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
// 최근 3일 안에 생겼거나 바뀌었는지 (사이드바 N/U 표시)
export function recentMark(created: string, updated: string): 'N' | 'U' | null {
  const limit = Date.now() - 3 * 24 * 3600 * 1000;
  if (new Date(created).getTime() > limit) return 'N';
  if (new Date(updated).getTime() > limit) return 'U';
  return null;
}

// 앱 버전 비교 (x.y.z). a < b 이면 음수
export function compareVersion(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

// 빌드 최신순 정렬 (숫자 기준, 같은 번호면 접미사 있는 쪽이 최신)
export function sortBuildsDesc<T extends { ver_major: number; ver_minor: number; ver_patch: number; ver_suffix: string | null; created_at: string; id: number }>(bs: T[]): T[] {
  return [...bs].sort((a, b) =>
    b.ver_major - a.ver_major || b.ver_minor - a.ver_minor || b.ver_patch - a.ver_patch
    || Number(b.ver_suffix !== null) - Number(a.ver_suffix !== null)
    || b.created_at.localeCompare(a.created_at) || b.id - a.id);
}

// latest가 current보다 새 버전인가 (문자열 비교는 0.10.0 < 0.2.0이 되어 틀린다)
export function hasNewerVersion(current: string, latest: string | null | undefined): boolean {
  return !!latest && compareVersion(latest, current) > 0;
}

// 새 비밀번호 최소 길이 (DESIGN 5.2). 이미 쓰던 8자 비밀번호로는 계속 로그인할 수 있다.
export const PASSWORD_MIN = 10;
