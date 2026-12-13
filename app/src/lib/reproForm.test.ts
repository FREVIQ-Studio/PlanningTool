import { describe, expect, it } from 'vitest';
import { EMPTY_REPRO, numberSteps, reproMarkdown, withRepro } from './reproForm';

describe('언리얼 재현 양식', () => {
  it('아무 칸도 채우지 않으면 설명을 바꾸지 않는다', () => {
    expect(withRepro('원래 설명 ', EMPTY_REPRO)).toBe('원래 설명 ');
    expect(withRepro('', { ...EMPTY_REPRO, map: '  ' })).toBe('');
  });
  it('채운 칸만 넣고 자유 설명 뒤에 붙인다', () => {
    const md = withRepro('가끔 그럼', { ...EMPTY_REPRO, map: 'L_Arena_01', run: 'package', net: 'client', version: '0.4.2', steps: '방을 만든다\n문을 연다', actual: '호스트만 열림' });
    expect(md).toBe('가끔 그럼\n\n### 재현 정보\n\n- 맵: L_Arena_01\n- 실행 방식: 패키지\n- 네트워크: 클라이언트\n- 실행 파일 버전: 0.4.2'
      + '\n\n**재현 순서**\n\n1. 방을 만든다\n2. 문을 연다\n\n**실제 결과**\n\n호스트만 열림');
    expect(md).not.toContain('기대 결과');
  });
  it('이미 번호나 글머리를 붙인 순서도 다시 매긴다', () => {
    expect(numberSteps('1. 가\n\n- 나\n3) 다')).toBe('1. 가\n2. 나\n3. 다');
  });
  it('한 줄 칸의 줄바꿈은 한 줄로 편다', () => {
    expect(reproMarkdown({ ...EMPTY_REPRO, map: 'A\n# B' })).toContain('- 맵: A # B');
  });
});
