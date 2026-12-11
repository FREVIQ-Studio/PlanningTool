// v0.3 관리자 사용자 삭제: DB에서 관리자 확인·접근 차단·담당 정리(admin_begin_delete_user) → Auth 계정 삭제 → 완료 기록.
// Auth 삭제가 실패해도 대상자는 이미 차단된 상태다. 같은 요청을 다시 보내면 이어서 Auth 삭제를 시도한다.

export interface DeleteDeps {
  getCaller(token: string): Promise<{ id: string } | null>;
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
  deleteAuthUser(userId: string): Promise<{ error: { message: string; status?: number } | null }>;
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

export async function handleDelete(req: Request, deps: DeleteDeps): Promise<Response> {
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

  const incomplete = () => json(500, { message: '사용자 접근은 차단했지만 계정 삭제를 끝내지 못했습니다. 잠시 뒤 다시 삭제하세요.' });
  try {
    const caller = await deps.getCaller(token);
    if (!caller) return json(401, { message: '로그인이 만료되었습니다. 다시 로그인하세요.' });
    // 관리자 판정은 DB 한 곳에서만 한다(자기 자신·마지막 관리자 금지 포함)
    const begin = await deps.rpc('admin_begin_delete_user', { p_actor: caller.id, p_target: userId, p_reason: reason });
    if (begin.error) {
      const status = statusOf(begin.error.code);
      return status === 500 ? json(500, { message: '사용자 삭제를 시작하지 못했습니다.' }) : json(status, { message: begin.error.message, code: begin.error.code });
    }
    const removed = await deps.deleteAuthUser(userId);
    // 이미 없는 Auth 계정(재시도)은 성공으로 본다
    if (removed.error && removed.error.status !== 404) return incomplete();
    const complete = await deps.rpc('admin_complete_delete_user', { p_actor: caller.id, p_target: userId });
    if (complete.error) return incomplete();
    return json(200, { deleted: true });
  } catch {
    return incomplete();
  }
}
