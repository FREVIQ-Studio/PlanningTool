import { describe, expect, it } from 'vitest';
import { handleReset, makeTempPassword, type ResetDeps } from './handler.ts';

const USER = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ADMIN = '1f8fad5b-d9cb-469f-a165-70867728950e';

function deps(over: Partial<ResetDeps> = {}) {
  const calls: string[] = [];
  const d: ResetDeps = {
    getCaller: async () => ({ id: ADMIN }),
    rpc: async (fn) => { calls.push(fn); return { data: ADMIN, error: null }; },
    setPassword: async () => { calls.push('setPassword'); return { error: null }; },
    tempPassword: () => 'TEMPpassword2345',
    ...over,
  };
  return { d, calls };
}

const post = (body: unknown) => new Request('http://x/fn', {
  method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('admin-reset-password', () => {
  it('OPTIONS는 본문 없는 204와 CORS 헤더', async () => {
    const res = await handleReset(new Request('http://x/fn', { method: 'OPTIONS' }), deps().d);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('시작 → 비밀번호 변경 → 완료 순서로 실행한다', async () => {
    const { d, calls } = deps();
    const res = await handleReset(post({ user_id: USER, reason: '분실' }), d);
    expect(res.status).toBe(200);
    expect(calls).toEqual(['admin_begin_password_reset', 'setPassword', 'admin_complete_password_reset']);
    expect((await res.json()).temp_password).toBe('TEMPpassword2345');
  });

  it('Auth 변경이 실패하면 완료 대신 실패를 기록한다', async () => {
    const { d, calls } = deps({ setPassword: async () => ({ error: { message: 'auth down' } }) });
    const res = await handleReset(post({ user_id: USER, reason: '분실' }), d);
    expect(res.status).toBe(500);
    expect(calls).toEqual(['admin_begin_password_reset', 'admin_fail_password_reset']);
    expect(await res.text()).not.toContain('auth down');
  });

  it('확인 단계 거부는 비밀번호를 바꾸지 않는다', async () => {
    const calls: string[] = [];
    const { d } = deps({
      rpc: async (fn) => { calls.push(fn); return { data: null, error: { code: 'PT403', message: '관리자만' } }; },
      setPassword: async () => { calls.push('setPassword'); return { error: null }; },
    });
    const res = await handleReset(post({ user_id: USER, reason: '분실' }), d);
    expect(res.status).toBe(403);
    expect(calls).toEqual(['admin_begin_password_reset']);
  });

  it('기록 실패는 임시 비밀번호를 돌려주지 않는다', async () => {
    const { d } = deps({
      rpc: async (fn) => (fn === 'admin_complete_password_reset'
        ? { data: null, error: { code: '500', message: 'x' } } : { data: ADMIN, error: null }),
    });
    const res = await handleReset(post({ user_id: USER, reason: '분실' }), d);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('TEMPpassword2345');
  });

  it('Auth 결과가 불명확하면 pending을 보존하고 비밀번호를 공개하지 않는다', async () => {
    const { d, calls } = deps({ setPassword: async () => { throw new Error('timeout'); } });
    const response = await handleReset(post({ user_id: USER, reason: '분실' }), d);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('TEMPpassword2345');
    expect(calls).toEqual(['admin_begin_password_reset']);
  });

  it('사유·대상 검사', async () => {
    expect((await handleReset(post({ user_id: USER, reason: ' ' }), deps().d)).status).toBe(422);
    expect((await handleReset(post({ user_id: 'x', reason: 'a' }), deps().d)).status).toBe(400);
  });

  it('임시 비밀번호는 16자, 헷갈리는 글자 없음', () => {
    const p = makeTempPassword((n) => Uint32Array.from({ length: n }, (_, i) => i * 7));
    expect(p).toHaveLength(16);
    expect(p).not.toMatch(/[0O1lI]/);
  });
});
