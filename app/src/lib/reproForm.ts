// 언리얼 재현 양식: 채운 칸만 이슈 설명(마크다운)으로 만든다. 앱(빠른 버그 신고·새 이슈)과 pt CLI가 같이 쓴다.
// 강제하지 않는 선택 양식이며, 프로젝트 파일이나 로그를 자동으로 읽지 않는다.
export type ReproRun = 'pie' | 'standalone' | 'package';
export type ReproNet = 'single' | 'host' | 'client' | 'server';

export const REPRO_RUN_LABEL: Record<ReproRun, string> = { pie: 'PIE(에디터)', standalone: '스탠드얼론', package: '패키지' };
export const REPRO_NET_LABEL: Record<ReproNet, string> = { single: '싱글', host: '호스트', client: '클라이언트', server: '전용 서버' };

export interface ReproForm {
  map: string;
  run: ReproRun | '';
  net: ReproNet | '';
  version: string;
  steps: string;
  expected: string;
  actual: string;
}

export const EMPTY_REPRO: ReproForm = { map: '', run: '', net: '', version: '', steps: '', expected: '', actual: '' };

export function reproFilled(f: ReproForm): boolean {
  return Object.values(f).some((v) => v.trim() !== '');
}

/** 재현 순서: 줄마다 번호를 붙인다. 이미 붙인 번호나 글머리는 떼고 다시 매긴다 */
export function numberSteps(text: string): string {
  return text.split(/\r?\n/).map((l) => l.trim().replace(/^(?:\d+[.)]|[-*•])\s+/, '')).filter(Boolean)
    .map((l, i) => `${i + 1}. ${l}`).join('\n');
}

const line = (v: string) => v.replace(/\s+/g, ' ').trim();

export function reproMarkdown(f: ReproForm): string {
  if (!reproFilled(f)) return '';
  const facts = [
    line(f.map) && `- 맵: ${line(f.map)}`,
    f.run && `- 실행 방식: ${REPRO_RUN_LABEL[f.run]}`,
    f.net && `- 네트워크: ${REPRO_NET_LABEL[f.net]}`,
    line(f.version) && `- 실행 파일 버전: ${line(f.version)}`,
  ].filter(Boolean).join('\n');
  const steps = numberSteps(f.steps);
  return [
    '### 재현 정보',
    facts,
    steps && `**재현 순서**\n\n${steps}`,
    f.expected.trim() && `**기대 결과**\n\n${f.expected.trim()}`,
    f.actual.trim() && `**실제 결과**\n\n${f.actual.trim()}`,
  ].filter(Boolean).join('\n\n');
}

/** 자유 설명 뒤에 재현 정보를 붙인다 */
export function withRepro(description: string, f: ReproForm): string {
  return [description.trim() ? description : '', reproMarkdown(f)].filter(Boolean).join('\n\n');
}
