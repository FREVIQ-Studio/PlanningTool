import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DirectoryClaims, SIGN_CONTEXT as PROTOCOL_CONTEXT, SignedBlob, TICKET_TTL_SECONDS as PROTOCOL_TTL, TicketClaims, signInput } from '../../../messenger/protocol/src/index';
import { SIGN_CONTEXT, TICKET_TTL_SECONDS, createSigner, handleTicket, parsePrivateKey, type TicketDeps } from './handler.ts';

const ME = '0f8fad5b-d9cb-469f-a165-70867728950e';
const AUD = 'folio-messenger:test';
const member = {
  id: ME, display_name: '김기획', role: 'editor', status: 'active', job: 'planning', is_ai: false, temp_password: false,
  delegate_id: null, effective_role: null, chat_caps: [],
};

const keys = generateKeyPairSync('ed25519');
const pkcs8Pem = keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const seed = (keys.privateKey.export({ format: 'jwk' }) as { d: string }).d;

async function deps(over: Partial<TicketDeps> = {}) {
  const calls: Array<[string, unknown]> = [];
  const d: TicketDeps = {
    signer: await createSigner(pkcs8Pem, 'k1'),
    aud: AUD,
    now: () => 1_800_000_000_000,
    jti: () => 'jti-0123456789abcdef',
    getCaller: async () => ({ id: ME }),
    rpc: async (fn, args) => {
      calls.push([fn, args]);
      return { data: { actor: ME, dir_issued_at: 1_800_000_000_123, members: [member] }, error: null };
    },
    ...over,
  };
  return { d, calls };
}
const post = (auth = 'Bearer t') => new Request('http://x/fn', { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: '{}' });

function verifyBlob(b: { kid: string; payload: string; sig: string }, context: string): unknown {
  const ok = verify(null, Buffer.from(signInput(context, b.kid, b.payload), 'utf8'), keys.publicKey, Buffer.from(b.sig, 'base64url'));
  expect(ok).toBe(true);
  return JSON.parse(Buffer.from(b.payload, 'base64url').toString('utf8'));
}

describe('messenger-ticket', () => {
  it('keeps the signing constants in step with the protocol contract', () => {
    expect(SIGN_CONTEXT).toEqual(PROTOCOL_CONTEXT);
    expect(TICKET_TTL_SECONDS).toBe(PROTOCOL_TTL);
  });

  it('checks the caller, then signs a ticket and a directory that the protocol accepts', async () => {
    const { d, calls } = await deps();
    const res = await handleTicket(post(), d);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(calls).toEqual([['app_messenger_ticket_check', { p_actor: ME }]]);
    const t = TicketClaims.parse(verifyBlob(SignedBlob.parse(body.ticket), SIGN_CONTEXT.ticket));
    expect(t).toEqual({ sub: ME, aud: AUD, iat: 1_800_000_000, exp: 1_800_000_060, jti: 'jti-0123456789abcdef' });
    const dir = DirectoryClaims.parse(verifyBlob(SignedBlob.parse(body.directory), SIGN_CONTEXT.directory));
    expect(dir).toEqual({ aud: AUD, dir_issued_at: 1_800_000_000_123, members: [member] });
  });

  it('a ticket signature does not verify as a directory (context separation)', async () => {
    const { d } = await deps();
    const body = await (await handleTicket(post(), d)).json();
    const b = body.ticket;
    const ok = verify(null, Buffer.from(signInput(SIGN_CONTEXT.directory, b.kid, b.payload)), keys.publicKey, Buffer.from(b.sig, 'base64url'));
    expect(ok).toBe(false);
  });

  it('accepts a raw 32-byte seed and rejects other key shapes', async () => {
    expect(parsePrivateKey(seed)).toHaveLength(48);
    const s = await createSigner(seed, 'k2');
    const blob = await s.sign(SIGN_CONTEXT.ticket, { a: 1 });
    expect(verifyBlob(blob, SIGN_CONTEXT.ticket)).toEqual({ a: 1 });
    expect(() => parsePrivateKey('AAAA')).toThrow();
    await expect(createSigner(pkcs8Pem, 'bad kid')).rejects.toThrow();
  });

  it('401 without a token or with an expired one, and never signs', async () => {
    const { d, calls } = await deps({ getCaller: async () => null });
    expect((await handleTicket(post(''), d)).status).toBe(401);
    expect((await handleTicket(post(), d)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('passes through 403 and 429 from the check, hides other errors', async () => {
    for (const [code, status] of [['PT403', 403], ['PT429', 429], ['XX000', 500]] as const) {
      const { d } = await deps({ rpc: async () => ({ data: null, error: { code, message: code === 'XX000' ? 'internal detail' : '거부' } }) });
      const res = await handleTicket(post(), d);
      expect(res.status).toBe(status);
      const body = await res.json();
      expect(body.message).not.toContain('internal detail');
      expect(body).not.toHaveProperty('ticket');
    }
  });

  it('refuses a check result for someone else', async () => {
    const { d } = await deps({ rpc: async () => ({ data: { actor: '11111111-1111-4111-8111-111111111111', dir_issued_at: 1, members: [] }, error: null }) });
    expect((await handleTicket(post(), d)).status).toBe(500);
  });

  it('only POST, with CORS preflight', async () => {
    const { d } = await deps();
    expect((await handleTicket(new Request('http://x/fn', { method: 'OPTIONS' }), d)).status).toBe(204);
    expect((await handleTicket(new Request('http://x/fn', { method: 'GET' }), d)).status).toBe(405);
  });
});
