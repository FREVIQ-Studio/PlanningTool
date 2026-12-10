// v0.5.5 입력창 자리표시 글자에 넣을 대상 이름("DOC-12 캐릭터 이동"). 길면 줄여 한 줄에 들어가게 한다.
export function shortName(name: string | null | undefined, fallback: string, max = 28): string {
  const n = (name ?? '').replace(/\s+/g, ' ').trim();
  if (!n) return fallback;
  return n.length > max ? `${n.slice(0, max - 1)}…` : n;
}
