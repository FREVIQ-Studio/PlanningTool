// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createOfflineCache, isAccessError, isNetworkError, OFFLINE_TTL_MS, clearOfflineUser, rememberOfflineProfile,
  restoreOfflineProfile, setOfflineUser, withOffline, type KeyStore, type OfflineBackend } from './offline';

const U1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
const U2 = '1f8fad5b-d9cb-469f-a165-70867728950e';

function fakes() {
  const files = new Map<string, Uint8Array>();
  const keys = new Map<string, string>();
  const backend: OfflineBackend = {
    get: async (u, n) => files.get(`${u}/${n}`) ?? null,
    put: async (u, n, d) => { files.set(`${u}/${n}`, d); },
    remove: async (u, n) => { files.delete(`${u}/${n}`); },
    clear: async (u) => { for (const k of [...files.keys()]) if (k.startsWith(`${u}/`)) files.delete(k); },
  };
  const ks: KeyStore = { get: async (k) => keys.get(k) ?? null, set: async (k, v) => { keys.set(k, v); }, remove: async (k) => { keys.delete(k); } };
  return { files, keys, backend, ks };
}

describe('오프라인 읽기 캐시', () => {
  it('저장한 값을 다시 읽고, 파일에는 평문이 없다', async () => {
    const f = fakes();
    const c = createOfflineCache(f.backend, f.ks);
    await c.save(U1, 'documents', [{ title: '비밀 기획 괴이 반응' }]);
    expect((await c.load(U1, 'documents'))?.value).toEqual([{ title: '비밀 기획 괴이 반응' }]);
    const all = [...f.files.values()].map((b) => new TextDecoder().decode(b)).join('');
    expect(all).not.toContain('괴이');
    expect(all).not.toContain('documents');
  });

  it('사용자별로 격리된다 (다른 사용자는 읽지 못함)', async () => {
    const f = fakes();
    const c = createOfflineCache(f.backend, f.ks);
    await c.save(U1, 'builds', [1]);
    expect(await c.load(U2, 'builds')).toBeNull();
    // 파일을 다른 사용자 폴더로 옮겨도 키가 달라 풀 수 없다
    for (const [k, v] of [...f.files]) f.files.set(k.replace(U1, U2), v);
    await c.save(U2, 'x', 1);
    expect(await c.load(U2, 'builds')).toBeNull();
  });

  it('로그아웃(clear)하면 파일과 키가 모두 사라진다', async () => {
    const f = fakes();
    const c = createOfflineCache(f.backend, f.ks);
    await c.save(U1, 'builds', [1]);
    await c.clear(U1);
    expect([...f.files.keys()].some((k) => k.startsWith(U1))).toBe(false);
    expect(f.keys.size).toBe(0);
    expect(await c.load(U1, 'builds')).toBeNull();
  });

  it('14일이 지나면 쓰지 않는다', async () => {
    const f = fakes();
    let t = 1_000_000;
    const c = createOfflineCache(f.backend, f.ks, () => t);
    await c.save(U1, 'home', { a: 1 });
    t += OFFLINE_TTL_MS + 1;
    expect(await c.load(U1, 'home')).toBeNull();
  });

  it('로그아웃 중인 기록은 취소되고 같은 계정이 다시 들어오면 새로 저장할 수 있다', async () => {
    const f = fakes();
    const c = createOfflineCache(f.backend, f.ks);
    await Promise.all([c.save(U1, 'home', 'old'), c.clear(U1)]);
    expect(f.files.size).toBe(0);
    expect(f.keys.size).toBe(0);
    await c.save(U1, 'home', 'new');
    expect((await c.load(U1, 'home'))?.value).toBe('new');
  });

  it('401/403은 폴백 조건이 아니고 정지 또는 네트워크 실패만 캐시를 사용할 수 있다', () => {
    expect(isAccessError({ status: 401 })).toBe(true);
    expect(isAccessError({ code: 'PT403' })).toBe(true);
    expect(isNetworkError({ status: 401 })).toBe(false);
    expect(isNetworkError({ status: 403 })).toBe(false);
    expect(isNetworkError({ status: 503 })).toBe(true);
    expect(isNetworkError(new Error('Failed to fetch'))).toBe(true);
  });

  it('콜드 시작은 마지막 승인 프로필을 복구하고 401 이후에는 캐시를 다시 열 수 없다', async () => {
    const local = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    });
    try {
      setOfflineUser(U1);
      await rememberOfflineProfile({ id: U1, display_name: '테스트 사용자', role: 'viewer', discipline: null,
        status: 'active', must_change_password: false });
      await withOffline('test-builds', async () => ['Build 1']);
      setOfflineUser(null);
      expect((await restoreOfflineProfile())?.value.id).toBe(U1);
      expect(await withOffline('test-builds', async () => { throw { status: 503 }; })).toEqual(['Build 1']);
      await expect(withOffline('test-builds', async () => { throw { status: 401 }; })).rejects.toMatchObject({ status: 401 });
      expect(await restoreOfflineProfile()).toBeNull();
    } finally {
      await clearOfflineUser(U1);
      vi.unstubAllGlobals();
    }
  });

  it('용량 상한을 넘으면 오래된 항목부터 지운다', async () => {
    const f = fakes();
    let t = 1;
    const c = createOfflineCache(f.backend, f.ks, () => t++);
    const big = 'x'.repeat(7 * 1024 * 1024);
    await c.save(U1, 'a', big);
    await c.save(U1, 'b', big);
    await c.save(U1, 'c', big); // 21MB > 20MB → a 삭제
    expect(await c.load(U1, 'a')).toBeNull();
    expect((await c.load(U1, 'c'))?.value).toBe(big);
    expect((await c.stats(U1)).entries).toBe(2);
  });
});
