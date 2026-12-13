import { it, expect } from 'vitest';
import { aiSuggestions, analyze, edit, empty, impact, proposals, restore, serialize } from './engine';
const a = {
  id: 3,
  rev: 2,
  title: '인물',
  content: '# NPC: 다온 (별칭: 단)\n체력: 120\n소속: 해단\n# 세력: 해단',
};
const b = { id: 4, rev: 7, title: '퀘스트', content: '# 퀘스트: 귀환\n단 체력: 90\n다온 소속: 별단' };
it('서술형 설정과 숫자를 키·값 기획서와 대조', () => {
  const docs = [a, { ...b, content: '다온의 체력은 100이다.\n다온의 소속은 별단이다.' }];
  expect(analyze(docs, proposals(docs)).pairs.map((p) => p.b.value)).toEqual(['100', '별단']);
});
it('별칭과 설정 수치를 양쪽 리비전으로 추적', () => {
  const docs = [a, b],
    entries = proposals(docs),
    net = analyze(docs, entries);
  expect(entries.map((e) => e.name)).toEqual(['다온', '해단', '귀환']);
  expect(net.pairs.map((p) => [p.a.field, p.a.ref.line, p.b.ref.rev])).toEqual([
    ['체력', 2, 7],
    ['소속', 3, 7],
  ]);
  expect(net.edges.get('귀환')?.get('다온')?.line).toBe(2);
  expect(analyze([a, { ...b, rev: 8 }], entries).pairs[0].id).not.toEqual(net.pairs[0].id);
});
it('표 비교와 코드 제외', () => {
  const content = '| 이름 | 공격력 |\n|---|---|\n| 검 | 80 |\n~~~\nNPC: 거짓\n~~~';
  const docs = [
    { ...a, content },
    { ...b, content: content.replace('80', '50') },
  ];
  expect(proposals(docs).map((x) => x.name)).toEqual(['검']);
  expect(analyze(docs, []).pairs[0].a.subject).toBe('검');
});
it('변경 전후와 의존 문단', () => {
  const before = { ...a, rev: 1, content: a.content.replace('120', '90') };
  const report = impact(before, a, [b], proposals([a, b]));
  expect(report.removed[0].text).toBe('체력: 90');
  expect(report.affected[0].dependencies[0].docId).toBe(4);
  expect(report.affected[0].neighbors).toContain('귀환');
  expect(() => impact(a, b, [], [])).toThrow();
});
it('사용자가 병합·잠금 후 위키를 다시 읽고 외부 수정 감지', () => {
  const entries = proposals([a, b]);
  const result = edit(
    { entries, reviews: {} },
    { ...entries[0], locked: true, sources: [{ docId: 3, rev: 2, line: 1 }] },
    entries[0],
    entries[1],
  );
  expect(result.entries[0].aliases).toContain('해단');
  expect(() => edit(result, entries[1], result.entries[0])).toThrow();
  expect(restore(serialize(result))).toEqual(result);
  expect(restore(serialize(empty()).trim())).toEqual(empty());
  expect(() => restore('수동 변경' + serialize(result))).toThrow();
});
it('AI가 잠금·근거를 지정하거나 원문에 없는 이름을 삽입할 수 없음', () => {
  const e = { ...proposals([a])[0], locked: true, sources: [{ docId: 100 }] };
  const result = aiSuggestions(JSON.stringify([e, { ...e, name: '외부' }]), a);
  expect(result).toHaveLength(1);
  expect(result[0].locked).toBe(false);
  expect(result[0]).not.toHaveProperty('sources');
  expect(() => aiSuggestions('<html>', a)).toThrow();
});
