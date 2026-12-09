// v0.4.0 #3 기획서 → 이슈 넘기기, 열람 확인 명단
import { describe, expect, it } from 'vitest';
import { buildHandoffPayload, handoffDescription, type HandoffRow } from './SpecHandoff';
import { groupRoster } from './AckRoster';

const row = (p: Partial<HandoffRow>): HandoffRow => ({ discipline: 'dev', on: true, title: '', assignee_id: '', due_date: '', ...p });

describe('넘기기', () => {
  it('설명에 기준 확정본 DOC-x@vN을 넣는다', () => {
    expect(handoffDescription(3, 2, '전투', 'dev')).toMatch(/^기준: DOC-3@v2 전투\n직군: 개발/);
  });
  it('켜진 직군만 보내고 빈 제목은 기본 제목, 빌드가 없으면 항목도 뺀다', () => {
    const p = buildHandoffPayload({ id: 3, title: '전투' }, { id: 20, version_no: 2 }, [
      row({ discipline: 'dev', title: ' 스킬 구현 ', assignee_id: 'u1', due_date: '2026-12-20' }),
      row({ discipline: 'art3d' }), row({ discipline: 'planning', on: false }),
    ], null, 9);
    expect(p.revision_id).toBe(20);
    expect(p.item_id).toBeNull();
    expect(p.issues).toHaveLength(2);
    expect(p.issues[0]).toMatchObject({ title: '스킬 구현', discipline: 'dev', assignee_id: 'u1', due_date: '2026-12-20' });
    expect(p.issues[1]).toMatchObject({ title: '[3D 아트] 전투 v2', assignee_id: null, due_date: null });
  });
});

describe('열람 명단', () => {
  it('직군별로 확인/미확인을 나눈다', () => {
    const g = groupRoster([
      { user_id: 'a', display_name: '가', discipline: 'dev', acked_at: '2026-12-01T00:00:00Z' },
      { user_id: 'b', display_name: '나', discipline: 'dev', acked_at: null },
      { user_id: 'c', display_name: '다', discipline: null, acked_at: null },
    ]);
    expect(g.map((x) => [x.label, x.done.length, x.waiting.length])).toEqual([['개발', 1, 1], ['직군 미지정', 0, 1]]);
  });
});
