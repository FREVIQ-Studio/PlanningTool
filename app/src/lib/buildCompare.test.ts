// v0.4.0 #7 빌드 비교·패치 노트
import { describe, expect, it } from 'vitest';
import { compareBuilds, notesBetween, patchNotesMarkdown } from './buildCompare';
import type { BuildItem } from './types';

const it_ = (p: Partial<BuildItem>) => ({ id: 0, title: '', discipline: 'dev', status: 'todo', document_id: null, pinned_version_no: null, carried_from_item_id: null,
  carried_to_item_id: null, is_outdated: false, latest_published_rev_id: null, latest_version_no: null, pinned_revision_id: null, ...p }) as BuildItem;

const base = [
  it_({ id: 1, title: '스킬', document_id: 3, pinned_version_no: 1, carried_to_item_id: 11, status: 'carried_over' }),
  it_({ id: 2, title: '인벤토리', document_id: 4, pinned_version_no: 2 }),
  it_({ id: 3, title: '로비 BGM', discipline: 'art3d' }),
  it_({ id: 4, title: '튜토리얼', document_id: 6, pinned_version_no: 1 }),
];
const target = [
  it_({ id: 11, title: '스킬', document_id: 3, pinned_version_no: 3, carried_from_item_id: 1 }),
  it_({ id: 12, title: '인벤토리', document_id: 4, pinned_version_no: 2, is_outdated: true, latest_published_rev_id: 90, latest_version_no: 3, pinned_revision_id: 80 }),
  it_({ id: 13, title: '길드', document_id: 7, pinned_version_no: 1 }),
];
const notes = [
  { document_id: 3, version_no: 1, publish_note: '초안', title: '' }, { document_id: 3, version_no: 2, publish_note: '쿨다운\n조정', title: '' },
  { document_id: 3, version_no: 3, publish_note: null, title: '' },
];

describe('빌드 비교', () => {
  it('이관·같은 기획서로 짝짓고 추가·제외·변경·유지를 나눈다', () => {
    const c = compareBuilds(base, target);
    expect(c.added.map((i) => i.id)).toEqual([13]);
    expect(c.removed.map((i) => i.id).sort()).toEqual([3, 4]);
    expect(c.changed.map((p) => [p.base.id, p.target.id, p.from, p.to])).toEqual([[1, 11, 1, 3]]);
    expect(c.same.map((p) => p.target.id)).toEqual([12]);
    expect(c.outdated.map((i) => i.id)).toEqual([12]);
  });
  it('버전 사이 확정 사유만 고른다', () => {
    expect(notesBetween(notes, 3, 1, 3).map((n) => n.version_no)).toEqual([2, 3]);
    expect(notesBetween(notes, 3, null, 1).map((n) => n.version_no)).toEqual([1]);
  });
  it('마크다운 패치 노트', () => {
    const md = patchNotesMarkdown('0.0.3', '0.0.4', compareBuilds(base, target), notes, new Date('2026-12-09T00:00:00Z'));
    expect(md).toContain('# Build 0.0.4 패치 노트');
    expect(md).toContain('기준: Build 0.0.3 · 작성 2026-12-09');
    expect(md).toContain('- [개발] 길드 — DOC-7@v1');
    expect(md).toContain('- [개발] 스킬: DOC-3 v1 → v3\n  - v2: 쿨다운 조정\n  - v3: (확정 사유 없음)');
    expect(md).toContain('## 제외 (2)');
  });
});
