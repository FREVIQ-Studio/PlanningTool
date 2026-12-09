// seed:dev는 로컬 Supabase(npx supabase start)에서만 돈다. 개발 프로젝트가 곧 팀 서버라서 원격에는 넣지 않는다.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function hostOf(value) {
  try { return new URL(value).hostname.toLowerCase(); } catch { return null; }
}

export function isLocalUrl(value) {
  const host = hostOf(value);
  return !!host && LOCAL_HOSTS.has(host);
}

// 거부 사유를 돌려준다(통과하면 null). 값 자체는 출력하지 않는다.
export function seedTargetError(env) {
  for (const key of ['SUPABASE_DB_URL', 'VITE_SUPABASE_URL']) {
    if (!env[key]) return `${key}이(가) 비어 있습니다.`;
    if (!isLocalUrl(env[key])) {
      return `${key}이(가) 로컬 Supabase가 아닙니다. seed:dev는 로컬(127.0.0.1/localhost)에서만 실행합니다. `
        + '개발 프로젝트는 팀 서버이므로 예시 데이터를 넣지 않습니다.';
    }
  }
  return null;
}
