// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { ChangeLogRow } from '../lib/types';
import { ESSENTIAL_ACTIONS, essentialChanges, isEssentialChange } from './essentialChanges';
import { ChangeList } from '../pages/HistoryPage';

let seq = 0;
const T0 = Date.parse('2026-12-10T10:00:00Z');
function row(action: string, entity: string, over: Partial<ChangeLogRow> = {}, minutesAgo = 0): ChangeLogRow {
  seq += 1;
  return {
    id: seq, at: new Date(T0 - minutesAgo * 60000).toISOString(), actor_id: 'u1', actor_name: '민수',
    entity_type: entity, entity_id: String(seq), build_id: null, document_id: null,
    action, summary: `${action} ${seq}`, reason: null, data: null, ...over,
  };
}
const save = (doc: number, rev: number, minutesAgo: number, over: Partial<ChangeLogRow> = {}) =>
  row('save_revision', 'revision', { document_id: doc, summary: `캐릭터 이동 저장 (리비전 ${rev})`, data: { rev_no: rev, title: '캐릭터 이동', title_changed: false }, ...over }, minutesAgo);

describe('isEssentialChange', () => {
  it('남김: 문서 생성·확정·복원·삭제, 빌드·항목 상태, 담당자·마감, 이슈 생성', () => {
    for (const r of [
      row('create', 'document'), row('publish', 'revision'), row('restore', 'document'), row('delete', 'document'),
      row('create', 'build'), row('status', 'build'), row('complete', 'build'), row('reopen', 'build'), row('carry_over', 'build'),
      row('create', 'item'), row('status', 'item'), row('repin', 'item'), row('assign_build', 'item'),
      row('set_doc_plan', 'document'), row('review_decide', 'revision'),
      row('issue_create', 'issue'), row('issue_reassign', 'issue'), row('issue_delete', 'issue'), row('issue_build', 'issue'),
      save(1, 2, 0),
    ]) expect(isEssentialChange(r), r.action).toBe(true);
  });

  it('뺌: 댓글·답글·해결·삭제, 확인 체크·요청, 검토 요청, 첨부, 순서 변경, 관리 작업', () => {
    for (const r of [
      row('comment', 'comment'), row('comment_resolve', 'comment'), row('comment_delete', 'comment'),
      row('ack', 'revision'), row('ack', 'item', { data: { requested: true } }),
      row('review_request', 'revision'), row('review_cancel', 'revision'),
      row('create', 'attachment'), row('create', 'category'), row('delete', 'category'), row('update', 'category'),
      row('move', 'document'), row('move', 'item'), row('move', 'category'), row('reorder', 'document'), row('reorder', 'build'),
      row('approve_user', 'profile'), row('set_role', 'profile'), row('update', 'profile'), row('update', 'settings'),
      row('feature_toggle', 'settings'), row('purge_orphans', 'settings'), row('lease_take_over', 'lease'),
      row('cli_login', 'profile'), row('set_ai_grants', 'profile'), row('set_delegate', 'profile'),
      row('assign_doc', 'item'), row('unassign_doc', 'item'),
      row('issue_link_spec', 'issue'), row('issue_unlink_spec', 'issue'), row('issue_repin_spec', 'issue'), row('issue_dependency', 'issue'),
    ]) expect(isEssentialChange(r), `${r.entity_type}/${r.action}`).toBe(false);
  });

  it('서버 선거름 목록 밖의 동작은 남지 않는다', () => {
    const actions = new Set<string>(ESSENTIAL_ACTIONS);
    for (const a of ['comment', 'ack', 'move', 'reorder', 'review_request']) expect(actions.has(a)).toBe(false);
  });

  it('이슈 이동은 상태·담당자가 바뀔 때만, 이슈 수정은 제목·상태·담당자·마감·우선순위가 바뀔 때만', () => {
    const before = { status: 'todo', sort_key: '1', assignee_id: null };
    expect(isEssentialChange(row('issue_move', 'issue', { data: { before, after: { ...before, sort_key: '2' } } }))).toBe(false);
    expect(isEssentialChange(row('issue_move', 'issue', { data: { before, after: { ...before, status: 'doing' } } }))).toBe(true);
    expect(isEssentialChange(row('issue_move', 'issue', { summary: 'ISSUE-3 이동: todo → todo' }))).toBe(false);
    expect(isEssentialChange(row('issue_move', 'issue', { summary: 'ISSUE-3 이동: todo → done' }))).toBe(true);
    const issue = { title: 'A', status: 'todo', assignee_id: null, due_date: null, priority: 'normal', description_length: 3, item_id: 5 };
    expect(isEssentialChange(row('issue_update', 'issue', { data: { before: issue, after: { ...issue, description_length: 9 } } }))).toBe(false);
    expect(isEssentialChange(row('issue_update', 'issue', { data: { before: { item_id: 5 }, after: { item_id: null } } }))).toBe(false);
    expect(isEssentialChange(row('issue_update', 'issue', { data: { before: issue, after: { ...issue, due_date: '2026-12-20' } } }))).toBe(true);
    expect(isEssentialChange(row('issue_update', 'issue', { data: { before: issue, after: { ...issue, title: 'B' } } }))).toBe(true);
  });

  it('기획서 정보 변경은 폴더 이동일 때만, 항목 수정은 제목·범위 메모가 바뀔 때만', () => {
    expect(isEssentialChange(row('update', 'document', { data: { before: { parent_id: 1, discipline: 'design' }, after: { parent_id: 1, discipline: 'art' } } }))).toBe(false);
    expect(isEssentialChange(row('update', 'document', { data: { before: { parent_id: 1, discipline: 'design' }, after: { parent_id: 2, discipline: 'design' } } }))).toBe(true);
    const item = { title: 'A', scope_note: 'x', kind: 'feature', category_id: 1 };
    expect(isEssentialChange(row('update', 'item', { data: { before: item, after: { ...item, category_id: 2 } } }))).toBe(false);
    expect(isEssentialChange(row('update', 'item', { data: { before: item, after: { ...item, scope_note: 'y' } } }))).toBe(true);
  });
});

describe('essentialChanges', () => {
  it('같은 사람이 30분 안에 이어 저장한 같은 기획서는 한 줄로 묶는다', () => {
    const rows = [save(1, 5, 0), row('comment', 'comment', {}, 1), save(1, 4, 10), save(1, 3, 25), save(1, 2, 70)];
    const out = essentialChanges(rows);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: rows[0].id, count: 3, label: '내용 수정', summary: '캐릭터 이동 (리비전 3–5 · 저장 3회)' });
    expect(out[1]).toMatchObject({ count: 1, label: '내용 수정', summary: '캐릭터 이동 (리비전 2)' });
  });

  it('다른 사람·다른 기획서의 저장은 묶지 않고, 제목이 바뀐 묶음은 제목 변경으로 보인다', () => {
    const out = essentialChanges([
      save(1, 3, 0, { data: { rev_no: 3, title: '새 제목', title_changed: true } }),
      save(1, 2, 5),
      save(1, 9, 6, { actor_id: 'u2', actor_name: '지원' }),
      save(2, 4, 7),
    ]);
    expect(out.map((r) => r.summary)).toEqual(['새 제목 (리비전 2–3 · 저장 2회)', '캐릭터 이동 (리비전 9)', '캐릭터 이동 (리비전 4)']);
    expect(out[0].label).toBe('제목 변경');
  });

  it('필수 변경만 최신순으로 limit까지 돌려준다', () => {
    const rows = [row('publish', 'revision', {}, 3), row('ack', 'revision', {}, 2), row('create', 'document', {}, 5), row('comment', 'comment', {}, 1)];
    expect(essentialChanges(rows).map((r) => r.action)).toEqual(['publish', 'create']);
    expect(essentialChanges(rows, 1)).toHaveLength(1);
  });

  it('목록에 묶은 저장의 배지(내용 수정)와 요약이 보이고 댓글은 없다', () => {
    const rows = essentialChanges([save(1, 5, 0), save(1, 4, 3), row('comment', 'comment', { summary: '댓글: 좋아요' }, 4), row('publish', 'revision', { summary: '캐릭터 이동 v2 확정', document_id: 1 }, 6)]);
    render(<MemoryRouter><ChangeList rows={rows} /></MemoryRouter>);
    expect(screen.getByText('내용 수정')).toBeTruthy();
    expect(screen.getByText('캐릭터 이동 (리비전 4–5 · 저장 2회)')).toBeTruthy();
    expect(screen.getByText('확정')).toBeTruthy();
    expect(screen.queryByText('댓글: 좋아요')).toBeNull();
  });
});
