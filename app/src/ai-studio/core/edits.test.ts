import { it, expect } from 'vitest';
import { applyBatch, lostReferences, revert, mergeText, type Operation } from './edits';
import { newBook, validated, decodeBook } from '../../scenario/model';

const doc = (content: string) => ({ title: '항구', content });
const batch = (content: string, ...ops: Operation[]) => applyBatch(doc(content), { id: 1, ops });
it('applies Markdown sections, prefix, suffix, delete, title and append atomically', () => {
  const content = '## 배경\n\n안개\n\n### 바람\n\n쌀쌀함\n\n## 규칙\n\n등대와 배';
  const s = batch(
    content,
    { op: 'section', before: '배경', after: '> [!TIP]\n> [[항구]]\n\n- 파도\n\n<details>접기</details>' },
    { op: 'insertBefore', before: '등대', after: '파란 ' },
    { op: 'insertAfter', before: '등대', after: ' 불빛' },
    { op: 'delete', before: '와 배' },
    { op: 'append', after: '|a|b|\n|-|-|\n|1|2|\n\n~~~js\nrun()\n~~~' },
    { op: 'title', after: '새 제목' },
  );
  expect(s.title).toBe('새 제목');
  expect(s.content).toContain('## 규칙\n\n파란 등대 불빛');
  expect(s.content).toContain('[[항구]]');
  expect(s.content).not.toContain('바람');
  expect(s.changes).toHaveLength(6);
  expect(batch('', { op: 'append', after: '# 제목' }).content).toBe('# 제목');
  expect(() =>
    batch(content, { op: 'append', after: '파도' }, { op: 'delete', before: '없는 문구' }),
  ).toThrow();
});
it('guards references including repeated image IDs and links', () => {
  const s = '![지도](att:map) [[항구]] DOC-77';
  expect(lostReferences(s, s + ' 추가')).toBe(false);
  for (const removed of ['![지도](att:map)', '[[항구]]', 'DOC-77'])
    expect(lostReferences(s, s.replace(removed, ''))).toBe(true);
  expect(lostReferences(s + s, s)).toBe(true);
});
it('preserves concurrent changes outside a batch but refuses overlaps', () => {
  expect(mergeText('검정 A 검정', '흰색 A 흰색', '새 글 검정 A 검정!')).toBe('새 글 흰색 A 흰색!');
  expect(() => mergeText('검정', '흰색', '빨강')).toThrow(/겹쳐/);
  expect(mergeText('등대', '등대 파도', '큰 등대')).toBe('큰 등대 파도');
});
it('edits structured chapters, scenes, notes and order with stable identifiers', () => {
  const b = newBook(),
    initial = validated(b);
  const scene = { chapter: 1, scene: 1 };
  const result = batch(
    initial,
    { op: 'chapterTitle', chapter: 1, after: '시작' },
    { op: 'sceneTitle', ...scene, after: '새벽' },
    { op: 'bookMemo', after: '공통' },
    { op: 'chapterMemo', chapter: 1, after: '회차' },
    { op: 'sceneMemo', ...scene, after: '메모' },
    { op: 'body', ...scene, after: '문단1\n\n문단2' },
    { op: 'addScene', chapter: 1, title: '둘', after: '본론' },
    { op: 'moveScene', chapter: 1, scene: 2, to: 1 },
    { op: 'addChapter', title: '둘째' },
    { op: 'moveChapter', chapter: 2, to: 1 },
  );
  const changed = decodeBook(result.content)!;
  expect(changed.chapters[1].scenes[1]).toMatchObject({
    id: b.chapters[0].scenes[0].id,
    title: '새벽',
    body: '문단1\n\n문단2',
    memo: '메모',
  });
  const del = batch(
    result.content,
    { op: 'deleteScene', chapter: 2, scene: 1 },
    { op: 'deleteChapter', chapter: 1 },
  );
  expect(del.deletion).toContain('장면');
  expect(revert(del, result, del).content).toBe(result.content);
  const later = decodeBook(del.content)!;
  later.chapters[0].scenes[0].memo = '다른 편집';
  expect(decodeBook(revert(del, result, doc(validated(later))).content)?.chapters[1].scenes[1].memo).toBe(
    '다른 편집',
  );
});
it('can update the last paragraph beyond the old read limit', () => {
  const source = '오래된 기록\n'.repeat(32000) + '마지막 단락';
  expect(batch(source, { op: 'replace', before: '마지막 단락', after: '끝' }).content.endsWith('끝')).toBe(
    true,
  );
});
