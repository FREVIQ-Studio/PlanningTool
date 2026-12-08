import { describe, expect, it } from 'vitest';
import { diffTables, looksLikeSheet, parseMarkdownTables, parseTsv, rowsToCsv, tsvToMarkdown } from './tables';

describe('시트 붙여넣기 → 마크다운 표', () => {
  const sheet = '무기\t피해량\t비고\n권총\t12\t기본\n산탄총\t40\t"근거리\n전용"\n';
  it('탭 구분 글자를 표로 알아본다', () => {
    expect(looksLikeSheet(sheet)).toBe(true);
    expect(looksLikeSheet('그냥 한 줄')).toBe(false);
  });
  it('큰따옴표 안의 줄바꿈을 한 칸으로', () => {
    expect(parseTsv(sheet)[2]).toEqual(['산탄총', '40', '근거리\n전용']);
  });
  it('숫자 열은 오른쪽 정렬, 파이프는 이스케이프', () => {
    const { markdown } = tsvToMarkdown('이름\t값\na|b\t1,200\n');
    expect(markdown).toBe('| 이름 | 값 |\n| --- | ---: |\n| a\\|b | 1,200 |');
  });
  it('너무 큰 표는 잘라 알린다', () => {
    const rows = Array.from({ length: 600 }, (_, i) => `r${i}\t${i}`).join('\n');
    const r = tsvToMarkdown(`a\tb\n${rows}`);
    expect(r.truncated).toBe(true);
    expect(r.markdown.split('\n').length).toBe(502);
  });
  it('500자를 넘는 칸을 자르면 알린다', () => {
    const table = tsvToMarkdown('이름\t설명\n항목\t' + '가'.repeat(501));
    expect(table.truncated).toBe(true);
    expect(table.markdown).toContain('가'.repeat(500));
    expect(table.markdown).not.toContain('가'.repeat(501));
  });
});

describe('CSV 내보내기', () => {
  it('쉼표·따옴표를 감싸고 수식 주입을 막는다', () => {
    expect(rowsToCsv([['a,b', 'say "hi"'], ['=1+1', '-5', '@x']])).toBe('"a,b","say ""hi"""\r\n\'=1+1,-5,\'@x');
  });
});

describe('표 비교', () => {
  const v1 = '## 무기 수치\n\n| 무기 | 피해량 | 사거리 |\n|---|---|---|\n| 권총 | 12 | 20 |\n| 소총 | 25 | 60 |\n';
  const v2 = '## 무기 수치\n\n| 무기 | 피해량 | 사거리 |\n|---|---|---|\n| 권총 | 14 | 20 |\n| 산탄총 | 40 | 8 |\n';
  it('표 이름은 바로 위 제목', () => {
    expect(parseMarkdownTables(v1)[0].name).toBe('무기 수치');
  });
  it('첫 열을 키로 칸 단위 변경을 찾는다', () => {
    const [d] = diffTables(parseMarkdownTables(v1), parseMarkdownTables(v2));
    expect(d.status).toBe('changed');
    const byKey = Object.fromEntries(d.rows.map((r) => [r.key, r]));
    expect(byKey['권총'].status).toBe('changed');
    expect(byKey['권총'].cells[1]).toEqual({ before: '12', after: '14', changed: true });
    expect(byKey['산탄총'].status).toBe('added');
    expect(byKey['소총'].status).toBe('removed');
  });
  it('코드 블록 안의 표 모양은 무시', () => {
    expect(parseMarkdownTables('```\n| a | b |\n|---|---|\n| 1 | 2 |\n```')).toHaveLength(0);
  });
  it('첫 열이 중복되거나 실제 키에 접미사가 있어도 모든 행을 비교한다', () => {
    const a = [{ name: '표', header: ['이름', '값'], rows: [['A', '1'], ['A', '2'], ['A#2', '3']] }];
    const b = [{ ...a[0], rows: [['A', '1'], ['A', '5'], ['A#2', '3']] }];
    const [result] = diffTables(a, b);
    expect(result.duplicateKeys).toEqual(['A']);
    expect(result.rows.map(({ key, status }) => [key, status])).toEqual([['A', 'same'], ['A#3', 'changed'], ['A#2', 'same']]);
  });
});
