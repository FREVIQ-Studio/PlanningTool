// 비밀 키 탐지 (DESIGN 8장). 값 자체는 절대 출력하지 않고 위치만 알린다.
// - sb_secret_… (새 secret 키) → 실패
// - JWT(eyJ…3마디)의 payload role이 service_role → 실패 (레거시 service 키)
// - sb_publishable_…, anon JWT, URL → 통과
const SECRET = /sb_secret_[A-Za-z0-9_-]{10,}/g;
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
  for (const m of text.matchAll(JWT)) {
    try {
      const payload = JSON.parse(b64urlDecode(m[1]));
      if (payload?.role === 'service_role') hits.push({ kind: 'service_role JWT', index: m.index });
    } catch { /* JWT가 아님 */ }
  }
  return hits;
}

export function findBridgeSecrets(text) {
  const hits = [...text.matchAll(/service_role|SUPABASE_DB_URL|sb_secret_/ig)]
    .map((match) => ({ index: match.index, kind: 'AI 브리지 관리자 자격 증명' }));
  return [...hits, ...findSecrets(text).filter((hit) => !hits.some((match) => match.index === hit.index))];
}
