// 관리자 비밀번호 재설정 (DESIGN 5.5)
// 요청: POST { user_id: uuid, reason: string }  (Authorization: Bearer <관리자 사용자 JWT>)
// 응답: { temp_password, display_name }  — 임시 비밀번호는 이 응답에서만 한 번 보인다. 어디에도 저장·기록하지 않는다.
//
// service 키는 Supabase가 이 함수 실행 환경에 주입하는 SUPABASE_SERVICE_ROLE_KEY만 쓴다.
// 저장소·앱·설치 파일에는 service 키가 없다.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
    },
  });
}

// 헷갈리는 글자(0/O, 1/l/I)를 뺀 16자 임시 비밀번호
function tempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const buf = new Uint32Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return json(204, null);
  if (req.method !== 'POST') return json(405, { message: 'POST만 허용합니다.' });

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) return json(500, { message: '함수 실행 환경 변수가 없습니다.' });

  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return json(401, { message: '로그인이 필요합니다.' });

  let body: { user_id?: string; reason?: string };
  try {
    body = await req.json();
  } catch {
    return json(400, { message: '요청 형식이 올바르지 않습니다.' });
  }
  const userId = String(body.user_id ?? '').toLowerCase();
  const reason = String(body.reason ?? '').trim();
  if (!UUID.test(userId)) return json(400, { message: '대상 사용자가 올바르지 않습니다.' });
  if (!reason) return json(422, { message: '사유를 입력해야 합니다.' });

  // 1) 호출자 확인 (토큰 검증은 Auth 서버가 한다)
  const userClient = createClient(url, anonKey, { auth: { persistSession: false } });
  const { data: who, error: whoErr } = await userClient.auth.getUser(token);
  if (whoErr || !who?.user) return json(401, { message: '로그인이 만료되었습니다. 다시 로그인하세요.' });

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  // 2) 관리자 확인·사유 검사·이력 기록 (DB 함수가 활성 관리자인지, 자기 자신·승인 대기자가 아닌지 검사)
  const { data: name, error: markErr } = await admin.rpc('admin_mark_password_reset', {
    p_user_id: userId,
    p_actor: who.user.id,
    p_reason: reason,
  });
  if (markErr) {
    const status = markErr.code === 'PT403' ? 403 : markErr.code === 'PT404' ? 404 : markErr.code === 'PT422' ? 422 : 500;
    return json(status, { message: markErr.message, code: markErr.code });
  }

  // 3) 임시 비밀번호 설정
  const password = tempPassword();
  const { error: updErr } = await admin.auth.admin.updateUserById(userId, { password });
  if (updErr) {
    // must_change_password는 이미 true. 다시 시도하면 된다.
    return json(500, { message: '비밀번호를 바꾸지 못했습니다. 다시 시도하세요.' });
  }

  return json(200, { temp_password: password, display_name: name });
});
