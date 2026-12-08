// Tauri 네이티브 기능. 브라우저(npm run web:dev)에서는 대체 구현을 쓴다.
import { invoke } from '@tauri-apps/api/core';

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// 세션 저장: Tauri에서는 Windows 자격 증명 관리자(keyring), 브라우저 개발 모드에서는 localStorage
export const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    if (isTauri) return (await invoke<string | null>('secure_get', { key })) ?? null;
    return localStorage.getItem(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    if (isTauri) await invoke('secure_set', { key, value });
    else localStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    if (isTauri) await invoke('secure_delete', { key });
    else localStorage.removeItem(key);
  },
};

// 첨부 캐시: 첨부는 불변이라 id로 저장하고 무효화하지 않는다. 사용자별 폴더.
const memCache = new Map<string, Blob>();
const attachmentGenerations = new Map<string, number>();
export const attachmentCache = {
  generation(userId: string) { return attachmentGenerations.get(userId) ?? 0; },
  async get(userId: string, attId: string): Promise<Blob | null> {
    const k = `${userId}/${attId}`;
    if (memCache.has(k)) return memCache.get(k)!;
    if (!isTauri) return null;
    const bytes = await invoke<number[] | null>('cache_get', { userId, attId });
    if (!bytes) return null;
    const blob = new Blob([new Uint8Array(bytes)]);
    memCache.set(k, blob);
    return blob;
  },
  async put(userId: string, attId: string, blob: Blob): Promise<void> {
    memCache.set(`${userId}/${attId}`, blob);
    if (!isTauri) return;
    const data = Array.from(new Uint8Array(await blob.arrayBuffer()));
    await invoke('cache_put', { userId, attId, data });
  },
  async clear(userId: string): Promise<void> {
    attachmentGenerations.set(userId, this.generation(userId) + 1);
    for (const k of memCache.keys()) if (k.startsWith(`${userId}/`)) memCache.delete(k);
    if (isTauri) await invoke('cache_clear', { userId });
  },
};

// 외부 링크는 https만 기본 브라우저로 연다
export async function openExternal(url: string): Promise<void> {
  if (!/^https:\/\//i.test(url)) return;
  if (isTauri) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export async function appVersion(): Promise<string> {
  if (isTauri) {
    const { getVersion } = await import('@tauri-apps/api/app');
    return getVersion();
  }
  return import.meta.env.VITE_APP_VERSION ?? '0.2.0';
}

// 딥링크 planningtool://open/<코드> — 앱 시작 때 한 번 듣기 시작해 큐에 쌓는다.
// 로그인 전에 받은 링크도 잃지 않고, 로그인 뒤 화면(Layout)이 구독하면 쌓인 것부터 넘긴다.
const pendingCodes: string[] = [];
const codeListeners = new Set<(code: string) => void>();
let deepLinkStarted = false;

function pushCode(code: string) {
  if (codeListeners.size === 0) { pendingCodes.push(code); return; }
  codeListeners.forEach((f) => f(code));
}

export function parseDeepLink(u: string): string | null {
  const m = /^planningtool:\/\/open\/(.+)$/i.exec(u.trim());
  return m ? decodeURIComponent(m[1]).replace(/\/$/, '') : null;
}

export async function startDeepLinks(): Promise<void> {
  if (!isTauri || deepLinkStarted) return;
  deepLinkStarted = true;
  const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
  const handle = (urls: string[] | null) => { for (const u of urls ?? []) { const c = parseDeepLink(u); if (c) pushCode(c); } };
  handle(await getCurrent());
  await onOpenUrl(handle);
}

// 구독: 해제 함수를 돌려준다
export async function listenDeepLinks(onCode: (code: string) => void): Promise<() => void> {
  codeListeners.add(onCode);
  while (pendingCodes.length) onCode(pendingCodes.shift()!);
  startDeepLinks().catch(() => {});
  return () => { codeListeners.delete(onCode); };
}

// 내보내기 파일 저장: 데스크톱은 다운로드 폴더에 저장 후 탐색기에서 보여 준다. 브라우저는 내려받기.
export async function saveExport(name: string, content: string, mime: string): Promise<string | null> {
  if (isTauri) {
    const path = await invoke<string>('save_export', { name, content });
    try {
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(path);
    } catch { /* 탐색기 열기 실패는 무시 */ }
    return path;
  }
  const u = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = u; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 10_000);
  return null;
}
