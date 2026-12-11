// 비밀 키 탐지 (DESIGN 8장). 값 자체는 절대 출력하지 않고 위치만 알린다.
// - sb_secret_… (새 secret 키) → 실패
// - JWT(eyJ…3마디)의 payload role이 service_role → 실패 (레거시 service 키)
// - fm_sess_… 메신저 세션 토큰(실제 값 모양) → 실패 (messenger-design 9.3)
// - PEM 개인 키 본문(메신저 티켓 서명 키, TLS 키 등) → 실패
// - sb_publishable_…, anon JWT, URL, 정규식 안의 접두어 → 통과
const SECRET = /sb_secret_[A-Za-z0-9_-]{10,}/g;
const FM_SESSION = /fm_sess_[A-Za-z0-9_-]{20,}/g;
const PRIVATE_PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{40,}/g;
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;

function b64urlDecode(s) {
  try {
    return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

export function findSecrets(text) {
  const hits = [];
  for (const m of text.matchAll(SECRET)) hits.push({ kind: 'sb_secret 키', index: m.index });
  for (const m of text.matchAll(FM_SESSION)) hits.push({ kind: '메신저 세션 토큰', index: m.index });
  for (const m of text.matchAll(PRIVATE_PEM)) hits.push({ kind: 'PEM 개인 키', index: m.index });
  for (const m of text.matchAll(JWT)) {
    try {
      const payload = JSON.parse(b64urlDecode(m[1]));
      if (payload?.role === 'service_role') hits.push({ kind: 'service_role JWT', index: m.index });
    } catch { /* JWT가 아님 */ }
  }
  return hits;
}

// CLI(cli/**)는 사용자 세션과 공개 키만 쓴다. 관리자 자격 증명의 이름이나 실제 키 값이 나오면 실패한다.
// (sb_secret_ 접두어 자체는 출력 가림 정규식에 쓰이므로 실제 값 형태만 findSecrets로 잡는다)
export function findCliSecrets(text) {
  const hits = [...text.matchAll(/service_role|SUPABASE_DB_URL|SERVICE_ROLE_KEY/ig)]
    .map((match) => ({ index: match.index, kind: 'CLI 관리자 자격 증명' }));
  return [...hits, ...findSecrets(text).filter((hit) => !hits.some((match) => match.index === hit.index))];
}
