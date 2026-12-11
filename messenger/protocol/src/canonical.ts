// 입력 해시용 정규 JSON. cli/src/core/ids.ts canonical()과 같은 결과를 낸다.
// 객체 키를 정렬하고 undefined 값을 뺀다. 최상위 undefined는 'null'.
export function canonical(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

/**
 * x-pt-input-hash에 넣는 글 (설계 7.6). 해시는 sha256(hex, 소문자)이다: node.ts computeInputHash.
 *   `${op}\n${canonical({ params, query, body })}`
 * - op: ROUTES[*].op (예: messages.send)
 * - params: 경로 인자(숫자는 숫자로). query: 쓰기에는 보통 비어 있다. body: 보낸 JSON 본문(기본값을 채우기 전 값)
 * - 업로드(files.upload): body = { name, content_type, size, sha256 } (FileUploadHeaders)
 * 서버도 같은 방식으로 계산해 receipts에 저장하고 비교한다. Rust 전송 계층도 같은 글을 만든다(시험 벡터: test/vectors.test.ts).
 */
export function inputHashText(op: string, input: { params?: unknown; query?: unknown; body?: unknown }): string {
  return `${op}\n${canonical({ params: input.params ?? {}, query: input.query ?? {}, body: input.body ?? {} })}`;
}
