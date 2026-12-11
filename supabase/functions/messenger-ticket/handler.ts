// 메신저 티켓·명부 발급 (docs/design/messenger-design.md 4.3, 5.3; 계약은 messenger/protocol/src/auth.ts)
// 순서: 호출자 토큰 확인 → app_messenger_ticket_check(활성·위임자·시간당 60회, 명부) → Ed25519로 티켓·명부 서명.
// 서명 형식: payload = base64url(JSON), sig = base64url(Ed25519(`${context}.${kid}.${payload}`)).
// 개인 키는 함수 환경 변수에만 있고 응답·오류·로그에 나오지 않는다. 이 파일은 Deno와 Node(시험) 모두에서 돈다.

export const SIGN_CONTEXT = {
  ticket: 'folio-messenger/ticket/v1',
  directory: 'folio-messenger/directory/v1',
} as const;
export const TICKET_TTL_SECONDS = 60;

export interface SignedBlob {
  kid: string;
  payload: string;
  sig: string;
}

export interface Signer {
  kid: string;
  sign(context: string, claims: unknown): Promise<SignedBlob>;
}

export interface TicketDeps {
  getCaller(token: string): Promise<{ id: string } | null>;
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
  signer: Signer;
  aud: string;
  now?: () => number;
  jti?: () => string;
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

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64decode(s: string): Uint8Array<ArrayBuffer> {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const bin = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// Ed25519 PKCS#8 머리(RFC 8410): 32바이트 시드 앞에 붙인다
const PKCS8_ED25519_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

/** 개인 키 읽기: PKCS#8 PEM, PKCS#8 DER base64, 또는 32바이트 시드 base64/base64url */
export function parsePrivateKey(raw: string): Uint8Array<ArrayBuffer> {
  const text = raw.trim();
  const pem = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(text);
  const bytes = b64decode(pem ? pem[1]! : text);
  if (bytes.length === 32) {
    const out = new Uint8Array(PKCS8_ED25519_PREFIX.length + 32);
    out.set(PKCS8_ED25519_PREFIX);
    out.set(bytes, PKCS8_ED25519_PREFIX.length);
    return out;
  }
  if (bytes.length === 48) return bytes;
  throw new Error('MESSENGER_TICKET_PRIVATE_KEY는 Ed25519 PKCS#8 또는 32바이트 시드여야 합니다.');
}

export async function createSigner(privateKey: string, kid: string): Promise<Signer> {
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(kid)) throw new Error('MESSENGER_TICKET_KID 형식이 올바르지 않습니다.');
  const key = await crypto.subtle.importKey('pkcs8', parsePrivateKey(privateKey), { name: 'Ed25519' }, false, ['sign']);
  const enc = new TextEncoder();
  return {
    kid,
    async sign(context, claims) {
      const payload = b64url(enc.encode(JSON.stringify(claims)));
      const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, enc.encode(`${context}.${kid}.${payload}`)));
      return { kid, payload, sig: b64url(sig) };
    },
  };
}

interface CheckResult {
  actor: string;
  dir_issued_at: number;
  members: unknown[];
}

function isCheckResult(v: unknown, caller: string): v is CheckResult {
  const r = v as CheckResult | null;
  return !!r && typeof r === 'object' && r.actor === caller && Number.isSafeInteger(r.dir_issued_at) && Array.isArray(r.members);
}

export async function handleTicket(req: Request, deps: TicketDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return json(405, { message: 'POST만 허용합니다.' });
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return json(401, { message: '로그인이 필요합니다.' });
  try {
    const caller = await deps.getCaller(token);
    if (!caller) return json(401, { message: '로그인이 만료되었습니다. 다시 로그인하세요.' });
    const check = await deps.rpc('app_messenger_ticket_check', { p_actor: caller.id });
    if (check.error) {
      const code = check.error.code ?? '';
      const status = /^PT(?:403|404|429)$/.test(code) ? Number(code.slice(2)) : 500;
      return json(status, { message: status === 500 ? '메신저 티켓을 발급하지 못했습니다.' : check.error.message, code });
    }
    if (!isCheckResult(check.data, caller.id)) return json(500, { message: '메신저 티켓을 발급하지 못했습니다.' });
    const iat = Math.floor((deps.now ?? Date.now)() / 1000);
    const ticket = await deps.signer.sign(SIGN_CONTEXT.ticket, {
      sub: caller.id, aud: deps.aud, iat, exp: iat + TICKET_TTL_SECONDS, jti: (deps.jti ?? (() => crypto.randomUUID()))(),
    });
    const directory = await deps.signer.sign(SIGN_CONTEXT.directory, {
      aud: deps.aud, dir_issued_at: check.data.dir_issued_at, members: check.data.members,
    });
    return json(200, { ticket, directory });
  } catch {
    return json(500, { message: '메신저 티켓을 발급하지 못했습니다.' });
  }
}
