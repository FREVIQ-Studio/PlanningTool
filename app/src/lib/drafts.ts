// 이 PC에 남은 저장 안 된 초안. 편집기가 계정·기획서·기준 리비전별로 localStorage에 남긴다.
// 다른 계정의 키는 읽지 않는다. 시나리오 집필 화면의 임시 원고(문서마다 하나)도 함께 찾는다.
import { projectScope } from './project';

export interface LocalDraft {
  key: string; kind: 'markdown' | 'canvas' | 'scenario'; docId: number; baseRev: number;
  title: string; body: string | null; // 값이 깨졌으면 null
  at: number | null;
}

const PREFIX = { markdown: 'draft:', canvas: 'canvas-draft:' } as const;
const MANUSCRIPT = (uid: string) => `folio:manuscript:${projectScope}:${uid}:`;
/** 집필 화면이 쓰는 임시 원고 키 */
export const manuscriptKey = (uid: string, docId: number) => MANUSCRIPT(uid) + docId;

export function parseDraft(uid: string, key: string, raw: string | null): LocalDraft | null {
  const scenario = uid ? /^([1-9]\d{0,14})$/.exec(key.startsWith(MANUSCRIPT(uid)) ? key.slice(MANUSCRIPT(uid).length) : '') : null;
  if (scenario) return read({ key, kind: 'scenario', docId: Number(scenario[1]), baseRev: 0, title: '', body: null, at: null }, raw);
  const kind = key.startsWith(`${PREFIX.markdown}${uid}:`) ? 'markdown' : key.startsWith(`${PREFIX.canvas}${uid}:`) ? 'canvas' : null;
  if (!uid || !kind) return null;
  const m = /^([1-9]\d{0,14}):(\d{1,9})(?::\d{1,16})?$/.exec(key.slice(PREFIX[kind].length + uid.length + 1));
  if (!m) return null;
  return read({ key, kind, docId: Number(m[1]), baseRev: Number(m[2]), title: '', body: null, at: null }, raw);
}

function read(out: LocalDraft, raw: string | null): LocalDraft {
  try {
    const v = JSON.parse(raw ?? '') as { title?: unknown; content?: unknown; json?: unknown; at?: unknown; base?: unknown } | null;
    const body = out.kind === 'canvas' ? v?.json : v?.content;
    if (out.kind === 'scenario' && Number.isInteger(v?.base)) out.baseRev = v!.base as number;
    if (typeof v?.title === 'string') out.title = v.title;
    if (typeof body === 'string') out.body = body;
    if (typeof v?.at === 'number') out.at = v.at;
  } catch { /* 읽을 수 없는 초안: 버리기만 할 수 있다 */ }
  return out;
}

export function listDrafts(uid: string | null | undefined, storage?: Storage): LocalDraft[] {
  if (!uid) return [];
  try {
    const s = storage ?? localStorage;
    return Array.from({ length: s.length }, (_, i) => s.key(i)).flatMap((k) => (k && parseDraft(uid, k, s.getItem(k))) || [])
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  } catch { return []; }
}

/** 같은 리비전에서 새로 고치기 시작할 때, 전에 남은 초안을 덮지 않게 다른 키로 옮긴다. 옮기지 못하면 false이고 원래 초안은 그대로다 */
export function setAsideDraft(key: string): boolean {
  try {
    const old = localStorage.getItem(key);
    if (old === null) return true;
    let to = Date.now();
    while (localStorage.getItem(`${key}:${to}`) !== null) to++;
    localStorage.setItem(`${key}:${to}`, old);
    localStorage.removeItem(key);
    return true;
  } catch { return false; }
}

/** 지운 뒤에도 남아 있으면 false */
export function removeDraft(key: string): boolean {
  try { localStorage.removeItem(key); return localStorage.getItem(key) === null; } catch { return false; }
}
