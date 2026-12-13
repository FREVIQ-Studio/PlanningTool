import { describe, it, expect } from 'vitest';
import {
  newBook,
  decodeBook,
  isScenario,
  newChapter,
  validated,
  scenarioChoice,
  readable,
  inspectBook,
} from './model';
import { parseDocument, serialize, empty } from '../ai-studio/story/model';

describe('시나리오 문서', () => {
  it('keeps one copy of the prose, round-trips offsets and separates side notes', () => {
    const b = newBook();
    const s = b.chapters[0].scenes[0];
    s.body = '\n### 장면 2\n\n💡 서윤은 유리항구에서 나침반을 꺼냈다.\n<!-- folio-index:v1 -->\n';
    s.lines = [{ speaker: '서윤', text: '여기였구나.' }];
    b.chapters.push(newChapter(2));
    b.chapters[1].memo = '두 번째 회차의 메모';
    b.wiki = [{ kind: '인물', name: '서윤', note: '항해사' }];
    b.hints = [{ id: 'h', title: '단서', status: '등록', setup: s.id, payoff: '', memo: '' }];
    b.quests = [{ id: 'q', title: '열쇠', requires: '', scene: s.id, branches: [] }];
    const encoded = validated(b);
    expect(decodeBook(encoded)).toEqual(b);
    expect(readable(encoded)).toContain(s.body);
    expect(readable(encoded)).not.toContain('항해사');
    expect(readable(encoded)).toContain('서윤 — 여기였구나.');
    expect(encoded.split('나침반')).toHaveLength(2);
  });
  it('does not infer type from heading or legacy studio data', () => {
    const legacy = serialize({
      ...parseDocument('# 시나리오'),
      story: { ...empty(), scenes: newBook().chapters[0].scenes },
    });
    expect(isScenario(legacy)).toBe(false);
    expect(readable(legacy)).toBe(legacy);
    expect(isScenario('# 시나리오')).toBe(false);
    expect(isScenario(scenarioChoice.initialContent())).toBe(true);
  });
  it('rejects corruption and duplicate identifiers', () => {
    const b = newBook();
    const s = validated(b);
    expect(decodeBook(s.replace('장면 1', '장면 2'))).toBeNull();
    expect(decodeBook(s.slice(0, -10))).toBeNull();
    b.chapters.push(b.chapters[0]);
    expect(() => validated(b)).toThrow();
  });
  it('prioritizes current chapter and returns source offsets without writing suggestions', () => {
    const b = newBook();
    b.chapters[0].scenes[0].body = '서윤은 돌아왔다.';
    const c = newChapter(2);
    b.chapters.push(c);
    const s = c.scenes[0];
    s.body = '먼 밤이었다.  서윤은 유리항구에서 나침반을 꺼냈다.';
    const { suggestions, edges } = inspectBook(b, c.id);
    expect(suggestions.map((s) => s.kind)).toEqual(['인물', '장소', '사물']);
    expect(edges[0].source.scene).toBe(s.id);
    const r = suggestions[0].source;
    expect(s.body.slice(r.offset, r.offset + r.text.length)).toBe(r.text);
    expect(b.wiki).toHaveLength(0);
  });
});
