// 관리자 사용자 삭제 (v0.3)
// 요청: POST { user_id: uuid, reason: string }  (Authorization: Bearer <관리자 사용자 JWT>)
// 응답: { deleted: true }
//
// service 키는 Supabase가 이 함수 실행 환경에 주입하는 SUPABASE_SERVICE_ROLE_KEY만 쓴다.
// 저장소·앱·설치 파일에는 service 키가 없다. 처리 순서는 handler.ts 참고.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { CORS_HEADERS, handleDelete } from './handler.ts';

Deno.serve(async (req) => {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) {
    return new Response(JSON.stringify({ message: '함수 실행 환경 변수가 없습니다.' }), {
      status: 500, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS },
    });
  }
  const userClient = createClient(url, anonKey, { auth: { persistSession: false } });
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  return handleDelete(req, {
    getCaller: async (token) => {
      const { data, error } = await userClient.auth.getUser(token);
      return error || !data?.user ? null : { id: data.user.id };
    },
    rpc: async (fn, args) => {
      const { data, error } = await admin.rpc(fn, args);
      return { data, error: error ? { code: error.code, message: error.message } : null };
    },
    deleteAuthUser: async (userId) => {
      const { error } = await admin.auth.admin.deleteUser(userId);
      return { error: error ? { message: error.message, status: (error as { status?: number }).status } : null };
    },
  });
});
