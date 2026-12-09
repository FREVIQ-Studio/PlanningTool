import { describe, expect, it } from 'vitest';
import { docCheckInfo, docCheckTitle, needsMyCheck, type DocCheckRow } from './docChecks';

const row = (user_id: string, display_name: string, stale = false): DocCheckRow =>
  ({ document_id: 7, user_id, display_name, checked_at: '2026-12-09T00:00:00Z', stale });

describe('기획서 확인 체크', () => {
  const map = new Map([[7, [row('me', '나'), row('a', '가'), row('b', '나비', true)]]]);

  it('내 상태와 팀원 명단을 나눈다', () => {
    const info = docCheckInfo(map, 7, 'me');
    expect(info.mine).toBe('checked');
    expect(info.fresh.map((r) => r.display_name)).toEqual(['나', '가']);
    expect(info.stale.map((r) => r.display_name)).toEqual(['나비']);
    expect(needsMyCheck(info)).toBe(false);
  });

  it('수정 뒤에는 다시 확인 필요, 없으면 확인 안 함', () => {
    expect(docCheckInfo(map, 7, 'b').mine).toBe('stale');
    expect(needsMyCheck(docCheckInfo(map, 7, 'b'))).toBe(true);
    expect(docCheckInfo(map, 7, 'zz').mine).toBe('none');
    expect(docCheckInfo(map, 8, 'me')).toEqual({ mine: 'none', fresh: [], stale: [] });
    expect(needsMyCheck(docCheckInfo(undefined, 7, 'me'))).toBe(true);
  });

  it('툴팁에 확인한 사람 이름과 수', () => {
    const t = docCheckTitle(docCheckInfo(map, 7, 'b'));
    expect(t).toContain('다시 확인');
    expect(t).toContain('확인 2명: 나, 가');
    expect(t).toContain('수정 전 확인 1명: 나비');
  });
});
