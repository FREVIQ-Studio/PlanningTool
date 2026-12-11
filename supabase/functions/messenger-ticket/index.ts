// 메신저 티켓·명부 발급 (docs/design/messenger-design.md 4.3, 5.3)
// 요청: POST {}  (Authorization: Bearer <앱·pt 사용자 JWT>)
// 응답: { ticket: SignedBlob, directory: SignedBlob } — 클라이언트가 그대로 메신저 /v1/auth/ticket·reverify에 낸다.
// 환경 변수: MESSENGER_TICKET_PRIVATE_KEY(Ed25519 개인 키, 비밀), MESSENGER_TICKET_KID, MESSENGER_AUD(메신저 서버 설정 aud와 같게).
// service 키는 Supabase가 주입하는 SUPABASE_SERVICE_ROLE_KEY만 쓴다.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { CORS_HEADERS, createSigner, handleTicket, type Signer } from './handler.ts';

let signer: Promise<Signer> | null = null;

function fail(message: string): Response {
  return new Response(JSON.stringify({ message }), {
    status: 500, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });
}

Deno.serve(async (req) => {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const privateKey = Deno.env.get('MESSENGER_TICKET_PRIVATE_KEY');
  const kid = Deno.env.get('MESSENGER_TICKET_KID');
  const aud = Deno.env.get('MESSENGER_AUD');
  if (!url || !anonKey || !serviceKey || !privateKey || !kid || !aud) return fail('함수 실행 환경 변수가 없습니다.');
  try {
    signer ??= createSigner(privateKey, kid);
    await signer;
  } catch {
    signer = null;
    return fail('메신저 서명 키를 읽지 못했습니다.'); // 키 내용은 남기지 않는다
  }
  const userClient = createClient(url, anonKey, { auth: { persistSession: false } });
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  return handleTicket(req, {
    signer: await signer,
    aud,
    getCaller: async (token) => {
      const { data, error } = await userClient.auth.getUser(token);
      return error || !data?.user ? null : { id: data.user.id };
    },
    rpc: async (fn, args) => {
      const { data, error } = await admin.rpc(fn, args);
      return { data, error: error ? { code: error.code, message: error.message } : null };
    },
  });
});
