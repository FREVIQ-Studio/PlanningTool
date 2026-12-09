// v0.4.0 #8 UE5 DataTable 검증·내보내기
import { describe, expect, it } from 'vitest';
import { dataTableFileName, parseColumn, toDataTableCsv, toDataTableJson, validateDataTable } from './dataTable';
import { parseMarkdownTables } from './tables';

const md = `## Skills
| Name | Damage*:int[0..999] | Cooldown:float | Passive:bool | Desc |
| --- | --- | --- | --- | --- |
| Fireball | 120 | 1.5 | false | =불, "화염" |
| fireball | 2000 | x | maybe | |
| | | 2 | true | 빈 이름 |
| Ice Bolt | 80 | .5 | 1 | -냉기 |
`;

describe('열 머리 문법', () => {
  it('이름·필수·형식·범위', () => {
    expect(parseColumn('Damage*:int[0..999]')).toMatchObject({ name: 'Damage', required: true, type: 'int', min: 0, max: 999 });
    expect(parseColumn('Speed:float[..10]')).toMatchObject({ name: 'Speed', type: 'float', min: null, max: 10 });
    expect(parseColumn('Desc')).toMatchObject({ name: 'Desc', type: 'string', required: false });
  });
});

describe('검증', () => {
  const t = validateDataTable(parseMarkdownTables(md)[0]);
  const msgs = t.issues.map((i) => `${i.level}:${i.row ?? '-'}:${i.column ?? '-'}`);
  it('행 키 중복(대소문자 무시)·빈 키·필수·정수 범위·숫자·bool', () => {
    expect(msgs).toContain('error:2:Name');       // fireball 중복
    expect(msgs).toContain('error:2:Damage');     // 2000 범위 밖
    expect(msgs).toContain('error:2:Cooldown');   // x
    expect(msgs).toContain('error:2:Passive');    // maybe
    expect(msgs).toContain('error:3:Name');       // 빈 이름
    expect(msgs).toContain('error:3:Damage');     // 필수 빈 값
    expect(msgs).toContain('warn:4:Name');        // 공백이 든 행 이름
    expect(msgs.filter((m) => m.includes(':1:'))).toEqual([]);
  });
  it('첫 열이 Name이 아니면 오류', () => {
    const bad = validateDataTable({ name: 't', header: ['Key', 'A'], rows: [['a', '1']] });
    expect(bad.issues[0]).toMatchObject({ level: 'error', column: 'Key' });
  });
});

describe('내보내기', () => {
  const t = validateDataTable(parseMarkdownTables(md)[0]);
  it('JSON은 객체 배열이고 숫자·bool은 값 형식으로 넣는다', () => {
    const rows = JSON.parse(toDataTableJson(t));
    expect(rows[0]).toEqual({ Name: 'Fireball', Damage: 120, Cooldown: 1.5, Passive: false, Desc: '=불, "화염"' });
    expect(rows[3]).toMatchObject({ Name: 'Ice Bolt', Cooldown: 0.5, Passive: true, Desc: '-냉기' });
  });
  it('CSV는 수식 방지 접두어 없이 쓰고 필요한 칸만 따옴표로 감싼다', () => {
    const csv = toDataTableCsv(t).split('\r\n');
    expect(csv[0]).toBe('Name,Damage,Cooldown,Passive,Desc');
    expect(csv[1]).toBe('Fireball,120,1.5,false,"=불, ""화염"""');
    expect(csv[4]).toBe('Ice Bolt,80,.5,1,-냉기');
  });
  it('파일 이름에 원본 확정 버전', () => {
    expect(dataTableFileName('Skills', 3, 2, 'json')).toBe('DT_Skills_DOC-3_v2.json');
    expect(dataTableFileName('스킬 표 (2)', 3, 2, 'csv')).toBe('DT_스킬_표_2_DOC-3_v2.csv');
  });
});
