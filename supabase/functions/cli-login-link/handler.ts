// CLI 앱 연동 로그인 (DESIGN-ai-cli 6.2): 앱에 로그인한 본인에게만 1회용 매직 링크 해시를 발급한다.
// 순서: 호출자 토큰 확인 → app_cli_login_check(활성 사람 계정·시간당 10회·기록) → 본인 이메일로 magiclink 생성.
// 해시는 앱이 127.0.0.1의 CLI로만 넘기고, CLI가 /auth/v1/verify로 세션을 받는다. 메일은 보내지 않는다.

export interface LinkDeps {
  getCaller(token: string): Promise<{ id: string } | null>;
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
  generateMagicLink(email: string): Promise<{ hashedToken: string | null; error: { message: string } | null }>;
}

export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS_HEADERS },
  });
}

export async function handleLink(req: Request, deps: LinkDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return json(405, { message: 'POST만 허용합니다.' });
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return json(401, { message: '로그인이 필요합니다.' });
  try {
    const caller = await deps.getCaller(token);
    if (!caller) return json(401, { message: '로그인이 만료되었습니다. 앱에서 다시 로그인하세요.' });
    const check = await deps.rpc('app_cli_login_check', { p_actor: caller.id });
    if (check.error) {
      const code = check.error.code ?? '';
      const status = /^PT(?:403|404|429)$/.test(code) ? Number(code.slice(2)) : 500;
      return json(status, { message: status === 500 ? 'CLI 로그인 승인을 처리하지 못했습니다.' : check.error.message, code });
    }
    if (typeof check.data !== 'string' || !check.data.includes('@')) return json(500, { message: 'CLI 로그인 승인을 처리하지 못했습니다.' });
    const link = await deps.generateMagicLink(check.data);
    if (link.error || !link.hashedToken) return json(500, { message: '로그인 링크를 만들지 못했습니다.' });
    return json(200, { token_hash: link.hashedToken });
  } catch {
    return json(500, { message: 'CLI 로그인 승인을 처리하지 못했습니다.' });
  }
}
