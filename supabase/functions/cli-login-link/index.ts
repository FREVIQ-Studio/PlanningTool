// CLI 앱 연동 로그인 링크 (DESIGN-ai-cli 6.2)
// 요청: POST {}  (Authorization: Bearer <앱 사용자 JWT>)
// 응답: { token_hash } — 호출자 본인의 1회용 magiclink 해시. 처리 순서는 handler.ts 참고.
// service 키는 Supabase가 주입하는 SUPABASE_SERVICE_ROLE_KEY만 쓴다.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { CORS_HEADERS, handleLink } from './handler.ts';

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

  return handleLink(req, {
    getCaller: async (token) => {
      const { data, error } = await userClient.auth.getUser(token);
      return error || !data?.user ? null : { id: data.user.id };
    },
    rpc: async (fn, args) => {
      const { data, error } = await admin.rpc(fn, args);
      return { data, error: error ? { code: error.code, message: error.message } : null };
    },
    generateMagicLink: async (email) => {
      const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
      return { hashedToken: data?.properties?.hashed_token ?? null, error: error ? { message: error.message } : null };
    },
  });
});
