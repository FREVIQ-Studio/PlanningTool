// 오프라인 읽기 캐시 (DESIGN 21.5). 서버에 연결할 수 없을 때 마지막으로 받은 빌드·기획서를 읽기 전용으로 보여 준다.
// - 사용자별로 격리: 사용자 id 폴더 + 사용자별 암호화 키(Windows 자격 증명 관리자). 로그아웃하면 둘 다 지운다.
// - AES-256-GCM(WebCrypto)으로 암호화해 저장한다. 키를 지우면 남은 파일도 읽을 수 없다.
// - 상한: 사용자당 20MB, 항목 400개, 14일이 지나면 쓰지 않는다. 넘치면 오래된 것부터 지운다.
// - 권한 회수는 오프라인 동안 반영되지 않는다(서버에 닿지 않으므로). 다시 연결되면 서버 결과로 덮는다.
import { invoke } from '@tauri-apps/api/core';
import { attachmentCache, isTauri, secureStorage } from './native';
import { projectScope } from './project';
import type { MyProfile } from './types';

export const OFFLINE_LIMIT_BYTES = 20 * 1024 * 1024;
export const OFFLINE_MAX_ENTRIES = 400;
export const OFFLINE_TTL_MS = 14 * 24 * 3600 * 1000;

export interface OfflineBackend {
  get(uid: string, name: string): Promise<Uint8Array | null>;
  put(uid: string, name: string, data: Uint8Array): Promise<void>;
  remove(uid: string, name: string): Promise<void>;
  clear(uid: string): Promise<void>;
}
export interface KeyStore {
  get(k: string): Promise<string | null>;
  set(k: string, v: string): Promise<void>;
  remove(k: string): Promise<void>;
}
interface IndexEntry { name: string; key: string; size: number; at: number }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sha(s: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...h.slice(0, 12)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function createOfflineCache(backend: OfflineBackend, keys: KeyStore, now: () => number = Date.now) {
  const keyCache = new Map<string, CryptoKey>();

  async function userKey(uid: string, create: boolean): Promise<CryptoKey | null> {
    if (!UUID.test(uid)) throw new Error('잘못된 사용자 id');
    if (keyCache.has(uid)) return keyCache.get(uid)!;
    let raw = await keys.get(`offline-key-${uid}`);
    if (!raw) {
      if (!create) return null;
      raw = b64(crypto.getRandomValues(new Uint8Array(32)));
      await keys.set(`offline-key-${uid}`, raw);
    }
    const k = await crypto.subtle.importKey('raw', unb64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
    keyCache.set(uid, k);
    return k;
  }
  async function seal(k: CryptoKey, value: unknown): Promise<Uint8Array> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(value))));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv); out.set(ct, 12);
    return out;
  }
  async function open<T>(k: CryptoKey, data: Uint8Array): Promise<T> {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, k, data.slice(12));
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  }
  async function readIndex(uid: string, k: CryptoKey): Promise<IndexEntry[]> {
    const raw = await backend.get(uid, 'index');
    if (!raw) return [];
    try { return await open<IndexEntry[]>(k, raw); } catch { return []; }
  }

  // 같은 사용자에 대한 쓰기를 한 줄로 세운다 (색인 경쟁 방지)
  const queues = new Map<string, Promise<unknown>>();
  const generations = new Map<string, number>();
  const generation = (uid: string) => generations.get(uid) ?? 0;
  const serial = <T,>(uid: string, fn: () => Promise<T>): Promise<T> => {
    const p = (queues.get(uid) ?? Promise.resolve()).then(fn, fn);
    queues.set(uid, p.catch(() => {}));
    return p;
  };

  return {
    async save(uid: string, key: string, value: unknown): Promise<void> {
      const started = generation(uid);
      return serial(uid, async () => {
        if (generation(uid) !== started) return;
        const k = (await userKey(uid, true))!;
        const name = await sha(key);
        const data = await seal(k, { key, value });
        let idx = (await readIndex(uid, k)).filter((e) => e.name !== name);
        idx.push({ name, key, size: data.length, at: now() });
        // 상한: 오래된 것부터 지운다
        idx.sort((a, b) => b.at - a.at);
        let total = 0;
        const keep: IndexEntry[] = [];
        for (const e of idx) {
          if (keep.length < OFFLINE_MAX_ENTRIES && total + e.size <= OFFLINE_LIMIT_BYTES && now() - e.at < OFFLINE_TTL_MS) {
            keep.push(e); total += e.size;
          }
        }
        if (!keep.some((e) => e.name === name)) return; // 하나만으로 상한을 넘으면 저장하지 않는다
        if (generation(uid) !== started) return;
        const retained = new Set(keep.map((e) => e.name));
        for (const entry of idx) {
          if (!retained.has(entry.name)) await backend.remove(uid, entry.name).catch(() => {});
        }
        idx = keep;
        await backend.put(uid, name, data);
        await backend.put(uid, 'index', await seal(k, idx));
      });
    },
    async load<T>(uid: string, key: string): Promise<{ value: T; savedAt: number } | null> {
      const started = generation(uid);
      return serial(uid, async () => {
      if (generation(uid) !== started) return null;
      const k = await userKey(uid, false);
      if (!k) return null;
      const idx = await readIndex(uid, k);
      const name = await sha(key);
      const e = idx.find((x) => x.name === name);
      if (!e || now() - e.at >= OFFLINE_TTL_MS) return null;
      const raw = await backend.get(uid, name);
      if (!raw) return null;
      try {
        const v = await open<{ key: string; value: T }>(k, raw);
        return generation(uid) === started && v.key === key ? { value: v.value, savedAt: e.at } : null;
      } catch {
        return null;
      }
      });
    },
    async clear(uid: string): Promise<void> {
      if (!UUID.test(uid)) return;
      generations.set(uid, generation(uid) + 1);
      await serial(uid, async () => {
        keyCache.delete(uid);
        await Promise.all([backend.clear(uid), keys.remove(`offline-key-${uid}`)]);
      });
    },
    async stats(uid: string): Promise<{ entries: number; bytes: number }> {
      const k = await userKey(uid, false);
      if (!k) return { entries: 0, bytes: 0 };
      const idx = await readIndex(uid, k);
      return { entries: idx.length, bytes: idx.reduce((a, e) => a + e.size, 0) };
    },
  };
}

// 데스크톱: 사용자별 폴더(app_cache_dir/offline/<uid>/). 브라우저 개발 모드: 메모리만 (새로 고치면 사라짐)
const mem = new Map<string, Uint8Array>();
const backend: OfflineBackend = isTauri ? {
  get: async (uid, name) => { const b = await invoke<number[] | null>('offline_get', { userId: uid, name }); return b ? new Uint8Array(b) : null; },
  put: async (uid, name, data) => { await invoke('offline_put', { userId: uid, name, data: Array.from(data) }); },
  remove: async (uid, name) => { await invoke('offline_remove', { userId: uid, name }); },
  clear: async (uid) => { await invoke('offline_clear', { userId: uid }); },
} : {
  get: async (uid, name) => mem.get(`${uid}/${name}`) ?? null,
  put: async (uid, name, data) => { mem.set(`${uid}/${name}`, data); },
  remove: async (uid, name) => { mem.delete(`${uid}/${name}`); },
  clear: async (uid) => { for (const k of [...mem.keys()]) if (k.startsWith(`${uid}/`)) mem.delete(k); },
};

export const offlineCache = createOfflineCache(backend, {
  get: secureStorage.getItem,
  set: secureStorage.setItem,
  remove: secureStorage.removeItem,
});


// 실제 조회는 인증된 세션과 일치하는 프로젝트 캐시만 사용할 수 있다.
let scope: { uid: string; ready: boolean } | null = null;
let offlineSince: number | null = null;
const listeners = new Set<() => void>();
const revoked = new Set<(uid: string) => void>();
const key = (name: string) => `${projectScope}:${name}`;
const identityKey = () => sha(`offline-identity:${projectScope}`);

export const offlineState = () => offlineSince;
export function onOfflineState(fn: () => void) {
  listeners.add(fn);
  window.addEventListener('offline', fn);
  window.addEventListener('online', fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('offline', fn);
    window.removeEventListener('online', fn);
  };
}
export const isOffline = () => offlineSince !== null || (typeof navigator !== 'undefined' && navigator.onLine === false);
export function setOffline(at: number | null) {
  if (offlineSince === at) return;
  offlineSince = at;
  listeners.forEach((fn) => fn());
}
export function setOfflineUser(uid: string | null) {
  if (scope?.uid === uid) return;
  scope = uid ? { uid, ready: false } : null;
  setOffline(null);
}

export function isNetworkError(error: unknown): boolean {
  const e = error as { name?: string; status?: number; message?: string; code?: string } | null;
  return e?.status === 0 || [502, 503, 504].includes(e?.status ?? -1)
    || e?.name === 'AuthRetryableFetchError' || e?.name === 'TimeoutError'
    || /서버에 연결할 수 없습니다|Failed to fetch|NetworkError|fetch failed|Load failed|timed? ?out|project.*(?:paused|inactive)/i.test(e?.message ?? String(error));
}
export function isAccessError(error: unknown): boolean {
  const e = error as { status?: number; code?: string } | null;
  return [401, 403].includes(e?.status ?? 0) || ['PT401', 'PT403', '42501', 'PGRST301', 'PGRST303'].includes(e?.code ?? '');
}
export function onOfflineRevoked(fn: (uid: string) => void) {
  revoked.add(fn);
  return () => { revoked.delete(fn); };
}
export async function clearOfflineUser(uid: string, revoke = false) {
  if (scope?.uid === uid) setOfflineUser(null);
  if (revoke) revoked.forEach((fn) => fn(uid));
  await Promise.allSettled([
    offlineCache.clear(uid),
    attachmentCache.clear(uid),
    identityKey().then(async (name) => {
      if (await secureStorage.getItem(name) === uid) await secureStorage.removeItem(name);
    }),
  ]);
}

export async function rememberOfflineProfile(profile: MyProfile) {
  const active = scope;
  if (!active || active.uid !== profile.id) return;
  active.ready = true;
  const name = await identityKey();
  if (scope !== active) return;
  await offlineCache.save(profile.id, key('profile'), profile);
  if (scope === active) await secureStorage.setItem(name, profile.id);
}

export async function restoreOfflineProfile(expectedUid?: string) {
  const started = scope;
  const uid = expectedUid ?? await secureStorage.getItem(await identityKey());
  if (!uid || !UUID.test(uid)) return null;
  const hit = await offlineCache.load<MyProfile>(uid, key('profile'));
  if (scope !== started || !hit || hit.value.id !== uid || hit.value.status !== 'active' || hit.value.must_change_password) return null;
  setOfflineUser(uid);
  scope!.ready = true;
  setOffline(hit.savedAt);
  return hit;
}

export async function withOffline<T>(name: string, fn: () => Promise<T>, snapshot: (value: T) => T | undefined = (value) => value): Promise<T> {
  const active = scope;
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('서버에 연결할 수 없습니다.');
    }
    const value = await fn();
    if (active && scope === active && active.ready) {
      const cached = snapshot(value);
      if (cached !== undefined) void offlineCache.save(active.uid, key(name), cached).catch(() => {});
    }
    return value;
  } catch (error) {
    if (!active || scope !== active) throw error;
    if (isAccessError(error)) {
      await clearOfflineUser(active.uid, true);
      throw error;
    }
    if (!active.ready || !isNetworkError(error)) throw error;
    const hit = await offlineCache.load<T>(active.uid, key(name)).catch(() => null);
    if (scope !== active || !hit) throw error;
    setOffline(offlineSince === null ? hit.savedAt : Math.min(offlineSince, hit.savedAt));
    return hit.value;
  }
}
