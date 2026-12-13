import { describe, expect, it } from 'vitest';
import { asTextAnchor, findAnchor, findQuote, makeAnchor, QUOTE_MAX } from './textAnchor';

const at = (text: string, q: string, from = 0) => { const i = text.indexOf(q, from); return makeAnchor(text, i, i + q.length)!; };
const got = (text: string, a: ReturnType<typeof at>) => { const h = findAnchor(text, a); return h && text.slice(h.start, h.end); };

describe('구절 위치', () => {
  it('저장한 구절을 다시 찾고, 빈칸·줄바꿈이 달라도 찾는다', () => {
    const a = at('보스 체력은\n3000이다.', '체력은\n3000');
    expect(a).toMatchObject({ quote: '체력은 3000', nth: 0 });
    expect(got('보스  체력은   3000이다.', a)).toBe('체력은   3000');
  });
  it('같은 구절이 여럿이면 고른 곳을 찾고, 앞에 글이 늘어도 앞뒤 글자로 맞춘다', () => {
    const text = '1단계 공격력 10 끝\n2단계 공격력 10 끝\n3단계 공격력 10 끝';
    const a = at(text, '공격력 10', text.indexOf('2단계'));
    expect(a.nth).toBe(1);
    expect(findAnchor(text, a)!.start).toBe(text.indexOf('공격력', text.indexOf('2단계')));
    const next = `0단계 공격력 10 끝\n${text}`;
    expect(findAnchor(next, a)!.start).toBe(next.indexOf('공격력', next.indexOf('2단계')));
    // 앞뒤가 완전히 같으면 순번
    expect(findAnchor('가 가 가', { type: 'text', quote: '가', nth: 2 })).toEqual({ start: 4, end: 5 });
  });
  it('구절이 사라지면 못 찾는다', () => expect(findAnchor('다른 글', at('체력은 3000', '3000'))).toBeNull());
  it('빈 구절과 너무 긴 구절은 만들지 않는다', () => {
    expect(makeAnchor('가   나', 1, 4)).toBeNull();
    expect(makeAnchor('가'.repeat(QUOTE_MAX + 1), 0, QUOTE_MAX + 1)).toBeNull();
  });
  it('캔버스 핀과 모르는 모양은 구절이 아니다', () => {
    for (const v of [null, { x: 1, y: 2 }, { type: 'range', quote: 'a' }, { type: 'text' }, 'x']) expect(asTextAnchor(v)).toBeNull();
    expect(asTextAnchor({ type: 'text', quote: 'a' })).toEqual({ type: 'text', quote: 'a', prefix: '', suffix: '', nth: 0 });
  });
  it('구절이 나오는 자리를 모두 센다', () => expect(findQuote('a b a  b', 'a b')).toHaveLength(2));
});
