import { describe, expect, it } from 'vitest';
import { handleLink, type LinkDeps } from './handler.ts';

const ME = '0f8fad5b-d9cb-469f-a165-70867728950e';

function deps(over: Partial<LinkDeps> = {}) {
  const calls: Array<[string, unknown]> = [];
  const d: LinkDeps = {
    getCaller: async () => ({ id: ME }),
    rpc: async (fn, args) => { calls.push([fn, args]); return { data: 'me@team.test', error: null }; },
    generateMagicLink: async (email) => { calls.push(['link', email]); return { hashedToken: 'hash_abcdefghijklmnop', error: null }; },
    ...over,
  };
  return { d, calls };
}
const post = (auth = 'Bearer t') => new Request('http://x/fn', { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: '{}' });

describe('cli-login-link', () => {
  it('호출자 본인 확인 → 검사 → 본인 이메일 링크 순서', async () => {
    const { d, calls } = deps();
    const res = await handleLink(post(), d);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token_hash: 'hash_abcdefghijklmnop' });
    expect(calls).toEqual([['app_cli_login_check', { p_actor: ME }], ['link', 'me@team.test']]);
  });
  it('토큰이 없거나 만료면 401, 링크를 만들지 않는다', async () => {
    const { d, calls } = deps({ getCaller: async () => null });
    expect((await handleLink(post(''), d)).status).toBe(401);
    expect((await handleLink(post(), d)).status).toBe(401);
    expect(calls).toEqual([]);
  });
  it('검사가 거절하면 그 상태 코드로 돌려주고 링크를 만들지 않는다', async () => {
    for (const code of ['PT403', 'PT429']) {
      const { d, calls } = deps({ rpc: async () => ({ data: null, error: { code, message: '거절' } }) });
      const res = await handleLink(post(), d);
      expect(res.status).toBe(Number(code.slice(2)));
      expect(calls.some(([k]) => k === 'link')).toBe(false);
    }
  });
  it('내부 오류 메시지는 감춘다', async () => {
    const { d } = deps({ rpc: async () => ({ data: null, error: { code: 'XX000', message: 'secret detail' } }) });
    const res = await handleLink(post(), d);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret detail');
  });
  it('GET은 405, OPTIONS는 204', async () => {
    expect((await handleLink(new Request('http://x/fn'), deps().d)).status).toBe(405);
    expect((await handleLink(new Request('http://x/fn', { method: 'OPTIONS' }), deps().d)).status).toBe(204);
  });
});
