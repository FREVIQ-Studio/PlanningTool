// 탭 안의 보기(0.7.1). 위쪽 빠른 도구에 따로 있던 미배정·내 할 일·내 이슈를 그 기능이 속한 탭 안으로 옮겼다.
// 탭 화면 맨 위에 "보기" 줄로 보이고, 탭 바에서는 그 보기에 있어도 해당 탭이 켜진 것으로 보인다.
import { Link, useLocation } from 'react-router';

export interface SubView { to: string; label: string; match: (path: string, search: URLSearchParams) => boolean }
export interface SubViewGroup { tab: string; label: string; views: SubView[] }

export const SUB_VIEWS: SubViewGroup[] = [
  { tab: '/', label: '홈 보기', views: [
    { to: '/', label: '개요', match: (p) => p === '/' },
    { to: '/my-tasks', label: '내 할 일·검토함', match: (p) => p === '/my-tasks' },
  ] },
  { tab: '/builds', label: '빌드 보기', views: [
    { to: '/builds', label: '빌드 목록', match: (p) => p === '/builds' },
    { to: '/unassigned', label: '미배정', match: (p) => p === '/unassigned' },
  ] },
  { tab: '/docs', label: '기획서 보기', views: [
    { to: '/docs', label: '라이브러리', match: (p) => p === '/docs' },
    { to: '/drafts', label: '저장 안 된 초안', match: (p) => p === '/drafts' },
  ] },
  { tab: '/issues', label: '보드 보기', views: [
    { to: '/issues', label: '전체 이슈', match: (p, s) => p === '/issues' && s.get('assignee') !== 'me' },
    { to: '/issues?assignee=me', label: '내 이슈', match: (p, s) => p === '/issues' && s.get('assignee') === 'me' },
  ] },
];

const norm = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path);

/** 지금 주소가 어느 탭의 보기인지. 보기 줄이 없는 화면이면 null */
export function subViewGroupAt(pathname: string, search: string): SubViewGroup | null {
  const p = norm(pathname);
  const s = new URLSearchParams(search);
  return SUB_VIEWS.find((g) => g.views.some((v) => v.match(p, s))) ?? null;
}

/** 탭 바 강조: 탭 주소 자체가 아니어도 그 탭의 보기에 있으면 켠다 */
export function tabOwnsPath(tab: string, pathname: string, search: string): boolean {
  return subViewGroupAt(pathname, search)?.tab === tab;
}

export function SubViewBar() {
  const { pathname, search } = useLocation();
  const group = subViewGroupAt(pathname, search);
  if (!group) return null;
  const s = new URLSearchParams(search);
  const p = norm(pathname);
  return <div className="shell-subviews"><nav className="ui-segmented" aria-label={group.label}>
    {group.views.map((v) => {
      const on = v.match(p, s);
      return <Link key={v.to} to={v.to} aria-current={on ? 'page' : undefined} className={on ? 'active' : undefined}>{v.label}</Link>;
    })}
  </nav></div>;
}
