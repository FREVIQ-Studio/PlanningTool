// 기획서 화면 판단 로직 (DESIGN-v2 B5, B9). 화면 컴포넌트와 분리해 테스트한다.
import type { PublishState } from './types';

export interface DocViewState {
  version?: number;          // /docs/:id/v/:ver 로 특정 확정 버전을 보는 중
  tab: 'published' | 'draft' | 'info' | 'history' | 'qa';
  viewedRevNo?: number;      // 화면에 실제로 표시된 초안 리비전 번호
}

// 확정 버튼의 대상. 사람이 지금 화면에서 보고 있는 최신 초안일 때만 돌려준다.
export function publishTarget(
  d: { head_rev_no: number; publish_state: PublishState; deleted_at: string | null; latest_version_no: number | null },
  v: DocViewState,
): { revNo: number; nextVersion: number } | null {
  if (d.deleted_at || d.publish_state === 'published') return null;
  if (v.version || v.tab !== 'draft') return null;
  if (v.viewedRevNo !== d.head_rev_no) return null;
  return { revNo: d.head_rev_no, nextVersion: (d.latest_version_no ?? 0) + 1 };
}

export type EditorGate = 'loading' | 'error' | 'deleted' | 'ready';

// 편집기 진입 판단: 오류·삭제를 로딩보다 먼저 본다 (조회 실패 시 무한 로딩 방지)
export function editorGate(s: {
  docLoading: boolean; docError: unknown; doc: { deleted_at: string | null } | undefined | null;
  headLoading: boolean; base: number | null;
}): EditorGate {
  if (s.docError) return 'error';
  if (s.docLoading) return 'loading';
  if (!s.doc) return 'error';
  if (s.doc.deleted_at) return 'deleted';
  if (s.headLoading || s.base === null) return 'loading';
  return 'ready';
}
