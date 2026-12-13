// 기획서 즐겨찾기. 이 PC에 계정별로 저장한다(서버에 올리지 않아 다른 PC와 맞춰지지 않는다).
import { useSyncExternalStore } from 'react';
import { NavLink } from 'react-router';
import { Star } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useDocuments } from '../lib/queries';
import './docSide.css';

const key = (uid: string) => `doc-favs:${uid}`;
const NONE: number[] = [];
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; ids: number[] }>();

export function readFavorites(uid: string | null | undefined): number[] {
  if (!uid) return NONE;
  let raw: string | null = null;
  try { raw = localStorage.getItem(key(uid)); } catch { return cache.get(uid)?.ids ?? NONE; }
  const hit = cache.get(uid);
  if (hit && hit.raw === raw) return hit.ids;
  let ids = NONE;
  try { const v: unknown = JSON.parse(raw ?? '[]'); if (Array.isArray(v)) ids = v.filter((n): n is number => Number.isSafeInteger(n) && n > 0); } catch { /* 깨진 값은 비운다 */ }
  cache.set(uid, { raw, ids });
  return ids;
}

export function toggleFavorite(uid: string, id: number) {
  const now = readFavorites(uid);
  const ids = now.includes(id) ? now.filter((n) => n !== id) : [...now, id];
  const raw = JSON.stringify(ids);
  try { localStorage.setItem(key(uid), raw); cache.set(uid, { raw, ids }); } catch { cache.set(uid, { raw: null, ids }); }
  listeners.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  window.addEventListener('storage', f);
  return () => { listeners.delete(f); window.removeEventListener('storage', f); };
};
export function useFavorites(): number[] {
  const uid = useAuth().profile?.id;
  return useSyncExternalStore(subscribe, () => readFavorites(uid));
}

export function FavoriteButton({ docId, title, text }: { docId: number; title: string; text?: boolean }) {
  const uid = useAuth().profile?.id;
  const on = useFavorites().includes(docId);
  const label = on ? '즐겨찾기에서 빼기' : '즐겨찾기에 넣기';
  return <button type="button" className={`doc-fav${text ? '' : ' doc-fav-icon'}`} aria-pressed={on} aria-label={`${title} ${label}`} title={label}
    disabled={!uid} onClick={() => uid && toggleFavorite(uid, docId)}><Star size={15} aria-hidden fill={on ? 'currentColor' : 'none'} />{text && ' 즐겨찾기'}</button>;
}

/** 사이드바 묶음. 고른 순서대로, 삭제된 기획서는 빼고 보여 준다 */
export function FavoriteDocs() {
  const favs = useFavorites();
  const docs = useDocuments().data ?? [];
  const rows = favs.flatMap((id) => docs.find((d) => d.id === id && !d.deleted_at) ?? []);
  if (!rows.length) return null;
  return <><div className="side-sep">즐겨찾기</div>
    <div className="doc-fav-list">{rows.map((d) => <NavLink key={d.id} to={`/docs/${d.id}`} title={d.title}><Star size={12} aria-hidden fill="currentColor" /><span>{d.title}</span></NavLink>)}</div></>;
}
