// DESIGN-v2 B4: 접근 차단 및 시작 기록 → Auth 변경 → 완료 또는 실패 기록.

export interface ResetDeps {
  getCaller(token: string): Promise<{ id: string } | null>;
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
  setPassword(userId: string, password: string): Promise<{ error: { message: string } | null }>;
  tempPassword(): string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

function statusOf(code: string | undefined): number {
  return code && /^PT(?:403|404|409|422|429)$/.test(code) ? Number(code.slice(2)) : 500;
}

// 헷갈리는 글자(0/O, 1/l/I)를 뺀 16자 임시 비밀번호
export function makeTempPassword(random: (n: number) => Uint32Array): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(random(16), (n) => chars[n % chars.length]).join('');
}

export async function handleReset(req: Request, deps: ResetDeps): Promise<Response> {
  // 사전 요청(preflight): 204에는 본문을 붙이지 않는다
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return json(405, { message: 'POST만 허용합니다.' });

  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return json(401, { message: '로그인이 필요합니다.' });

  let body: { user_id?: string; reason?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return json(400, { message: '요청 형식이 올바르지 않습니다.' });
  }
  const userId = typeof body?.user_id === 'string' ? body.user_id.toLowerCase() : '';
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!UUID.test(userId)) return json(400, { message: '대상 사용자가 올바르지 않습니다.' });
  if (!reason) return json(422, { message: '사유를 입력해야 합니다.' });

  const incomplete = () => json(500, { message: '재설정 완료를 확인할 수 없습니다. 대상자의 접근은 차단된 상태일 수 있습니다. 15분 뒤 다시 시도하세요.' });
  try {
    const caller = await deps.getCaller(token);
    if (!caller) return json(401, { message: '로그인이 만료되었습니다. 다시 로그인하세요.' });
    const begin = await deps.rpc('admin_begin_password_reset', { p_target: userId, p_actor: caller.id, p_reason: reason });
    if (begin.error) {
      const status = statusOf(begin.error.code);
      return status === 500 ? incomplete() : json(status, { message: begin.error.message, code: begin.error.code });
    }
    if (typeof begin.data !== 'string' || !UUID.test(begin.data)) return incomplete();
    const args = { p_reset_id: begin.data };
    const password = deps.tempPassword();
    const update = await deps.setPassword(userId, password);
    if (update.error) {
      const failed = await deps.rpc('admin_fail_password_reset', { ...args, p_error: 'auth_rejected' });
      return failed.error ? incomplete() : json(500, { message: 'Auth가 비밀번호 변경을 거부했습니다. 대상자는 로그인 후 새 비밀번호를 설정해야 합니다.' });
    }
    const complete = await deps.rpc('admin_complete_password_reset', args);
    if (complete.error) return incomplete();
    return json(200, { temp_password: password });
  } catch {
    return incomplete();
  }
}
