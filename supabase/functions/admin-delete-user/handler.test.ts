import { describe, expect, it } from 'vitest';
import { handleDelete, type DeleteDeps } from './handler.ts';

const USER = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ADMIN = '1f8fad5b-d9cb-469f-a165-70867728950e';

function deps(over: Partial<DeleteDeps> = {}) {
  const calls: string[] = [];
  const d: DeleteDeps = {
    getCaller: async () => ({ id: ADMIN }),
    rpc: async (fn) => { calls.push(fn); return { data: { user_id: USER }, error: null }; },
    deleteAuthUser: async () => { calls.push('deleteAuthUser'); return { error: null }; },
    ...over,
  };
  return { d, calls };
}

const post = (body: unknown, auth = 'Bearer t') => new Request('http://x/fn', {
  method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('admin-delete-user', () => {
  it('OPTIONS는 본문 없는 204', async () => {
    const res = await handleDelete(new Request('http://x/fn', { method: 'OPTIONS' }), deps().d);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  it('토큰이 없으면 401', async () => {
    const res = await handleDelete(post({ user_id: USER, reason: '퇴사' }, ''), deps().d);
    expect(res.status).toBe(401);
  });

  it('DB 시작 → Auth 삭제 → 완료 순서', async () => {
    const { d, calls } = deps();
    const res = await handleDelete(post({ user_id: USER, reason: '퇴사' }), d);
    expect(res.status).toBe(200);
    expect(calls).toEqual(['admin_begin_delete_user', 'deleteAuthUser', 'admin_complete_delete_user']);
  });

  it('관리자 거부(자기 자신·마지막 관리자 포함)는 Auth를 건드리지 않는다', async () => {
    const calls: string[] = [];
    const { d } = deps({
      rpc: async (fn) => { calls.push(fn); return { data: null, error: { code: 'PT422', message: '자기 자신은 삭제할 수 없습니다.' } }; },
      deleteAuthUser: async () => { calls.push('deleteAuthUser'); return { error: null }; },
    });
    const res = await handleDelete(post({ user_id: USER, reason: '퇴사' }), d);
    expect(res.status).toBe(422);
    expect(calls).toEqual(['admin_begin_delete_user']);
  });

  it('Auth 삭제 실패는 완료를 기록하지 않고 500, 내부 메시지는 숨긴다', async () => {
    const { d, calls } = deps({ deleteAuthUser: async () => ({ error: { message: 'secret internal', status: 500 } }) });
    const res = await handleDelete(post({ user_id: USER, reason: '퇴사' }), d);
    expect(res.status).toBe(500);
    expect(calls).toEqual(['admin_begin_delete_user']);
    expect(await res.text()).not.toContain('secret internal');
  });

  it('이미 지워진 Auth 계정(404)은 재시도 성공으로 본다', async () => {
    const { d, calls } = deps({ deleteAuthUser: async () => ({ error: { message: 'User not found', status: 404 } }) });
    const res = await handleDelete(post({ user_id: USER, reason: '퇴사' }), d);
    expect(res.status).toBe(200);
    expect(calls).toEqual(['admin_begin_delete_user', 'admin_complete_delete_user']);
  });

  it('잘못된 대상·사유 없음은 거부', async () => {
    expect((await handleDelete(post({ user_id: 'x', reason: '퇴사' }), deps().d)).status).toBe(400);
    expect((await handleDelete(post({ user_id: USER, reason: ' ' }), deps().d)).status).toBe(422);
  });
});
