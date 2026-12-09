import { describe, expect, it } from 'vitest';
import { normalizePrefs, planToasts, type DesktopRow } from './desktopNotify';

const row = (id: number, kind: DesktopRow['kind'], extra: Partial<DesktopRow> = {}): DesktopRow => ({
  id, kind, at: '2026-12-09T00:00:00Z', action: 'comment', entity_type: 'comment', entity_id: id,
  summary: `알림 ${id}`, actor_name: '민재', by_ai: false, seen: false, path: `/docs/${id}`, ...extra,
});
const all = normalizePrefs({});

describe('normalizePrefs', () => {
  it('빈 설정은 모두 켬', () => {
    expect(all.enabled).toBe(true);
    expect(Object.values(all.kinds).every(Boolean)).toBe(true);
  });
  it('저장한 값만 끔', () => {
    const p = normalizePrefs({ enabled: true, kinds: { comment: false } });
    expect(p.kinds.comment).toBe(false);
    expect(p.kinds.mention).toBe(true);
    expect(normalizePrefs({ enabled: false }).enabled).toBe(false);
    expect(normalizePrefs('garbage').enabled).toBe(true);
  });
});

describe('planToasts', () => {
  it('실행 중 새 알림은 한 건씩, 종류 이름과 보낸 사람을 제목에', () => {
    const r = planToasts([row(12, 'mention'), row(11, 'assign')], { lastId: 10, prefs: all, startup: false });
    expect(r.lastId).toBe(12);
    expect(r.toasts.map((t) => t.title)).toEqual(['담당 지정 · 민재', '멘션 · 민재']);
    expect(r.toasts.map((t) => t.path)).toEqual(['/docs/11', '/docs/12']);
  });
  it('이미 처리한 알림과 읽은 알림은 다시 띄우지 않음', () => {
    const r = planToasts([row(12, 'mention', { seen: true }), row(10, 'mention'), row(9, 'comment')], { lastId: 10, prefs: all, startup: false });
    expect(r.toasts).toEqual([]);
    expect(r.lastId).toBe(12);
    // 같은 목록을 한 번 더 받아도(다음 폴링) 중복 없음
    const again = planToasts([row(13, 'comment'), row(12, 'mention')], { lastId: r.lastId, prefs: all, startup: false });
    expect(again.toasts.map((t) => t.path)).toEqual(['/docs/13']);
  });
  it('시작할 때 밀린 알림은 요약 1건으로, 누르면 알림함', () => {
    const r = planToasts([row(15, 'comment'), row(14, 'mention'), row(13, 'issue')], { lastId: 10, prefs: all, startup: true });
    expect(r.toasts).toHaveLength(1);
    expect(r.toasts[0]).toMatchObject({ title: '읽지 않은 알림 3건', body: '알림 15 외 2건', path: '/notifications' });
  });
  it('시작할 때 한 건이면 그대로 보여 줌', () => {
    const r = planToasts([row(11, 'mention')], { lastId: 10, prefs: all, startup: true });
    expect(r.toasts[0].path).toBe('/docs/11');
  });
  it('실행 중에도 한꺼번에 많이 오면 요약', () => {
    const rows = [14, 13, 12, 11].map((id) => row(id, 'comment'));
    expect(planToasts(rows, { lastId: 10, prefs: all, startup: false }).toasts).toHaveLength(1);
  });
  it('50건 이상이면 "이상"을 붙임', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(100 - i, 'comment'));
    expect(planToasts(rows, { lastId: 0, prefs: all, startup: true }).toasts[0].title).toBe('읽지 않은 알림 50건 이상');
  });
  it('끈 종류와 꺼진 알림은 띄우지 않고 처리 위치만 앞으로', () => {
    const prefs = normalizePrefs({ kinds: { comment: false } });
    const r = planToasts([row(12, 'comment'), row(11, 'mention')], { lastId: 10, prefs, startup: false });
    expect(r.toasts.map((t) => t.path)).toEqual(['/docs/11']);
    const off = planToasts([row(13, 'mention')], { lastId: 12, prefs: normalizePrefs({ enabled: false }), startup: false });
    expect(off).toEqual({ toasts: [], lastId: 13 });
  });
  it('종류가 없는(이전 서버) 알림은 확정·변경으로 본다', () => {
    const r = planToasts([row(11, undefined)], { lastId: 10, prefs: all, startup: false });
    expect(r.toasts[0].title).toBe('확정·변경 · 민재');
  });
});
