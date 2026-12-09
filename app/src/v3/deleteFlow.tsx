// v0.3 삭제: 연관(링크·참조·이슈·확정본·빌드 고정)이 있어도 확인 한 번 후 지운다.
// 확인 창에는 연관만 안내한다. 권한 규칙은 서버(*_v2 RPC)가 판단한다.
import { useCallback, type ReactNode } from 'react';
import { rpc } from '../lib/api';
import { fetchDeleteImpact } from '../lib/queries/v3';
import type { DeleteImpact, DeleteTarget } from '../lib/types';
import { useAsk, useRun } from '../components/ui';

const n = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;

export function impactLines(type: DeleteTarget, i: DeleteImpact | null): string[] {
  if (!i) return [];
  const out: string[] = [];
  if (type === 'document') {
    if (n(i.items)) out.push(`빌드 항목 ${n(i.items)}개에 연결되어 있습니다. 진행 중인 항목의 연결은 끊고, 완료·보관 빌드의 고정 기록(${n(i.frozen_items)}개)은 "삭제된 기획서"로 남습니다.`);
    if (n(i.issue_links)) out.push(`이슈 ${n(i.issue_links)}개의 기획서 연결을 지웁니다.`);
    if (n(i.children)) out.push(`하위 기획서 ${n(i.children)}개는 지우지 않고 한 단계 위로 옮깁니다.`);
    if (n(i.published_versions)) out.push(`확정본 ${n(i.published_versions)}개 버전이 있습니다. 리비전 기록은 남고 관리자가 복원할 수 있습니다.`);
    if (n(i.backlinks)) out.push(`다른 기획서 ${n(i.backlinks)}개가 이 문서를 참조합니다. 그 링크는 "열 수 없음"으로 표시됩니다.`);
    if (n(i.comments)) out.push(`댓글 ${n(i.comments)}개는 읽기 전용으로 남습니다.`);
  } else if (type === 'item') {
    if (n(i.issues)) out.push(`연결 이슈 ${n(i.issues)}개는 지우지 않고 항목 연결만 해제합니다.`);
    if (n(i.carried)) out.push('이관 기록이 있습니다. 이관된 항목의 출처 표시를 끊습니다.');
    if (n(i.pinned)) out.push('고정된 확정본 연결이 함께 사라집니다(기획서는 남습니다).');
    if (n(i.acks)) out.push(`열람 확인 ${n(i.acks)}건은 항목 연결 없이 남습니다.`);
    if (n(i.comments)) out.push(`댓글 ${n(i.comments)}개는 읽기 전용으로 남습니다.`);
  } else if (type === 'build') {
    if (i.status === 'done' || i.status === 'archived') out.push('완료·보관된 빌드입니다. 기록이 함께 사라집니다.');
    if (n(i.items)) out.push(`반영 항목 ${n(i.items)}개와 카테고리 ${n(i.categories)}개를 함께 지웁니다.`);
    if (n(i.issues)) out.push(`이슈 ${n(i.issues)}개는 지우지 않고 백로그로 옮깁니다.`);
    if (n(i.carried)) out.push(`다른 빌드로 이관된 항목 ${n(i.carried)}개의 출처 표시를 끊습니다.`);
    if (n(i.events)) out.push(`캘린더 일정 ${n(i.events)}개의 빌드 연결을 해제합니다.`);
  } else if (type === 'category') {
    if (n(i.items)) out.push(`항목 ${n(i.items)}개는 "카테고리 없음"으로 옮깁니다.`);
  } else if (type === 'issue') {
    if (n(i.spec_links)) out.push(`기획서 연결 ${n(i.spec_links)}개가 함께 숨겨집니다.`);
    if (n(i.comments)) out.push(`댓글 ${n(i.comments)}개는 읽기 전용으로 남습니다.`);
  }
  return out;
}

const RPC: Record<DeleteTarget, { fn: string; reason: boolean }> = {
  document: { fn: 'delete_document_v2', reason: true },
  item: { fn: 'delete_item_v2', reason: true },
  build: { fn: 'delete_build_v2', reason: true },
  category: { fn: 'delete_category_v2', reason: false },
  issue: { fn: 'delete_issue_v2', reason: true },
};

const LABEL: Record<DeleteTarget, string> = { document: '기획서', item: '반영 항목', build: '빌드', category: '카테고리', issue: '이슈' };

// 확인 → 삭제. 성공하면 true.
export function useConfirmDelete() {
  const ask = useAsk();
  const run = useRun();
  return useCallback(async (type: DeleteTarget, id: number, title: string, note?: ReactNode): Promise<boolean> => {
    let impact: DeleteImpact | null = null;
    try { impact = await fetchDeleteImpact(type, id); } catch { /* 안내 없이 진행 */ }
    const lines = impactLines(type, impact);
    const spec = RPC[type];
    const r = await ask({
      title: `${LABEL[type]} "${title}" 삭제`,
      danger: true,
      confirm: '삭제',
      message: <div className="v3-delete-impact">
        {lines.length ? <><p>연관된 내용이 있지만 삭제할 수 있습니다.</p><ul>{lines.map((l) => <li key={l}>{l}</li>)}</ul></>
          : <p>연관된 내용이 없습니다.</p>}
        {note}
      </div>,
      fields: spec.reason ? [{ name: 'reason', label: '삭제 사유', type: 'textarea', required: true }] : [],
    });
    if (!r) return false;
    const args: Record<string, unknown> = { p_id: id };
    if (spec.reason) args.p_reason = String(r.reason);
    const res = await run(() => rpc(spec.fn, args), '삭제했습니다.');
    return res !== undefined;
  }, [ask, run]);
}
