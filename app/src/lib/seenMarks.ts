// v0.3.4 목록의 N(새로 생김)·U(최근 바뀜) 표시를 사용자가 열어 본 뒤 지운다.
// 열어 본 시각은 계정에 저장한다(entity_views, mark_entity_seen) — 다른 PC·재시작 뒤에도 유지, 다른 사람과는 따로.
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { rpc, select } from './api';

export type SeenType = 'item' | 'document';
export const RECENT_MS = 3 * 24 * 3600 * 1000;
type SeenMap = Record<string, string>;
const seenKey = (type: SeenType, id: number) => `${type}:${id}`;

// 최근 3일 안에 생겼거나 바뀌었고, 그 뒤로 열어 보지 않았으면 N/U
export function recentMarkFor(created: string, updated: string, seenAt?: string | null, now = Date.now()): 'N' | 'U' | null {
  const limit = now - RECENT_MS;
  const seen = seenAt ? Date.parse(seenAt) : -Infinity;
  const c = Date.parse(created);
  const u = Date.parse(updated);
  if (c > limit && c > seen) return 'N';
  if (u > limit && u > seen) return 'U';
  return null;
}

export function useSeenMap() {
  const { profile, offline } = useAuth();
  const uid = profile?.id;
  return useQuery({
    queryKey: ['entity-views', uid], enabled: !!uid && !offline, staleTime: 60_000,
    queryFn: async () => {
      const since = new Date(Date.now() - RECENT_MS).toISOString();
      const rows = await select<{ entity_type: SeenType; entity_id: number; seen_at: string }[]>((s) =>
        s.from('entity_views').select('entity_type,entity_id,seen_at').gte('seen_at', since));
      const map: SeenMap = {};
      for (const r of rows) map[seenKey(r.entity_type, r.entity_id)] = r.seen_at;
      return map;
    },
  }).data;
}

export function seenAtOf(map: SeenMap | undefined, type: SeenType, id: number): string | undefined {
  return map?.[seenKey(type, id)];
}

// 화면을 열면 확인 기록을 남긴다. 목록 표시는 바로 지우고(낙관적), 서버 시각으로 맞춘다.
// stamp(대상의 updated_at)이 바뀌면 열어 둔 채 바뀐 내용도 본 것으로 다시 기록한다.
export function useMarkSeen(type: SeenType, id: number | null | undefined, stamp?: string | null, enabled = true) {
  const { profile, offline } = useAuth();
  const qc = useQueryClient();
  const uid = profile?.id;
  useEffect(() => {
    if (!uid || !id || !enabled || offline || !Number.isSafeInteger(id) || id <= 0) return;
    const key = ['entity-views', uid];
    qc.setQueryData<SeenMap>(key, (m) => ({ ...(m ?? {}), [seenKey(type, id)]: new Date().toISOString() }));
    void rpc<string>('mark_entity_seen', { p_type: type, p_id: id })
      .then((at) => { if (at) qc.setQueryData<SeenMap>(key, (m) => ({ ...(m ?? {}), [seenKey(type, id)]: at })); })
      .catch(() => { /* 기록하지 못해도 화면은 그대로 둔다. 다음에 열 때 다시 기록한다. */ });
  }, [uid, type, id, stamp, enabled, offline, qc]);
}
