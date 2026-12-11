// 실제 Edge Function 서명 코드(supabase/functions/messenger-ticket/handler.ts)가 만든 티켓·명부를 실제 서버가 받는지 본다.
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSigner, handleTicket } from '../../../supabase/functions/messenger-ticket/handler';
import { TestServer, U, defaultMembers } from './helpers';

let s: TestServer;
const keys = generateKeyPairSync('ed25519');

beforeAll(async () => {
  const pub = (keys.publicKey.export({ format: 'jwk' }) as { x: string }).x;
  s = await TestServer.start({ config: { ticket_public_keys: [{ kid: 'edge1', key: pub }] } });
});
afterAll(async () => {
  await s.stop();
});

describe('edge function → messenger server', () => {
  it('a ticket and directory signed by the edge handler log in, and a replayed ticket is refused', async () => {
    const signer = await createSigner(keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), 'edge1');
    let dirAt = s.clock.now();
    const issue = async () => {
      const res = await handleTicket(new Request('http://x/fn', { method: 'POST', headers: { authorization: 'Bearer t' } }), {
        signer, aud: 'folio-messenger:test', now: () => s.clock.now(),
        getCaller: async () => ({ id: U.editor }),
        rpc: async () => ({ data: { actor: U.editor, dir_issued_at: ++dirAt, members: defaultMembers() }, error: null }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { ticket: unknown; directory: unknown };
    };
    const t = await issue();
    const body = { ...t, client: { kind: 'app', version: '0.6.0' } };
    const r = await s.call('authTicket', { body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.session_token).toMatch(/^fm_sess_/);
    const again = await s.call('authTicket', { body });
    expect(again.status).toBe(401);
  });
});
