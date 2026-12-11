// 시험용 messenger-ticket Edge Function 흉내 (설계 5.3). 실제 함수는 supabase/functions/messenger-ticket(다른 작업)이다.
// PGlite의 profiles·ai_grants로 명부를 만들고 Ed25519로 티켓·명부를 서명한다(protocol auth.ts 형식).
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { SIGN_CONTEXT, signInput, type DirectoryClaims, type SignedBlob, type TicketClaims } from '../../../messenger/protocol/src/index';

export interface TicketKeys { kid: string; privateKey: KeyObject; publicKey: KeyObject }

export function makeKeys(kid = 'k1'): TicketKeys {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { kid, privateKey, publicKey };
}

export function signBlob(keys: TicketKeys, context: string, claims: unknown): SignedBlob {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = sign(null, Buffer.from(signInput(context, keys.kid, payload), 'utf8'), keys.privateKey).toString('base64url');
  return { kid: keys.kid, payload, sig };
}

type Sql = (q: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export function ticketEdge(keys: TicketKeys, aud: string, stats: { issued: number } = { issued: 0 }) {
  let last = 0;
  return async ({ uid, sql }: { uid: string; sql: Sql }) => {
    const rows = (await sql(`select p.id, p.display_name, p.role, p.status, p.discipline, p.is_ai, p.must_change_password, p.delegate_of,
        d.role as delegate_role, d.status as delegate_status,
        coalesce((select array_agg(g.capability order by g.capability) from public.ai_grants g
          where g.ai_user = p.id and g.capability like 'chat.%' and (g.expires_at is null or g.expires_at > now())), '{}') as caps
      from public.profiles p left join public.profiles d on d.id = p.delegate_of`)).rows;
    const me = rows.find((r) => r.id === uid);
    if (!me || me.status !== 'active' || me.must_change_password) throw Object.assign(new Error('활성 사용자만 티켓을 받습니다.'), { status: 403, code: 'PT403' });
    if (me.is_ai && me.delegate_status !== 'active') throw Object.assign(new Error('위임자가 유효하지 않습니다.'), { status: 403, code: 'PT403' });
    stats.issued++;
    const now = Math.floor(Date.now() / 1000);
    const ticket: TicketClaims = { sub: uid, aud, iat: now, exp: now + 60, jti: randomUUID() };
    const directory: DirectoryClaims = {
      aud,
      dir_issued_at: (last = Math.max(last + 1, Date.now())), // 같은 밀리초에도 커지게
      members: rows.map((r) => ({
        id: String(r.id), display_name: String(r.display_name), role: r.role as never, status: r.status as never,
        job: (r.discipline as string | null) ?? null, is_ai: !!r.is_ai, temp_password: !!r.must_change_password,
        delegate_id: (r.delegate_of as string | null) ?? null,
        effective_role: r.is_ai ? ((r.delegate_role as never) ?? null) : null,
        chat_caps: r.is_ai ? (r.caps as string[]) : [],
      })),
    };
    return { ticket: signBlob(keys, SIGN_CONTEXT.ticket, ticket), directory: signBlob(keys, SIGN_CONTEXT.directory, directory) };
  };
}
