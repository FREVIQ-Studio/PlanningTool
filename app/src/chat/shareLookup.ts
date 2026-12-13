// 공유 코드 카드의 제목·상태 조회 (설계 9.2).
// 보는 사람의 Supabase 권한으로 앱이 조회한다(메신저 서버는 제목을 모른다). 볼 수 없으면 코드 글자만 보인다.
// 화면에 보이는 코드를 종류별로 잠깐(40ms) 모아 한 번에 묻고, 5분 동안 다시 묻지 않는다.
import { select } from '../lib/api';
import type { ShareTarget } from '../lib/shareCode';
import { getActiveController } from './session';
import { channelTitle } from './store';

export interface ShareInfo { title: string; status?: string | null; extra?: string | null }
type Kind = ShareTarget['kind'];

const TTL = 5 * 60 * 1000;
const cache = new Map<string, { at: number; info: ShareInfo | null }>();
const waiting = new Map<Kind, Map<string, ((v: ShareInfo | null) => void)[]>>();
const timers = new Map<Kind, ReturnType<typeof setTimeout>>();

const keyOf = (t: ShareTarget) => (t.kind === 'build' ? `build:${t.name}` : `${t.kind}:${t.id}`);
const idOf = (t: ShareTarget) => (t.kind === 'build' ? t.name : String(t.id));

type Fetcher = (kind: Kind, ids: string[]) => Promise<Map<string, ShareInfo>>;

export const fetchShareInfo: Fetcher = async (kind, ids) => {
  const out = new Map<string, ShareInfo>();
  if (kind === 'doc') {
    const rows = await select<{ id: number; title: string; publish_state?: string | null; latest_published_rev_no?: number | null }[]>((s) =>
      s.from('v_documents').select('id,title,publish_state,latest_published_rev_no').in('id', ids.map(Number)));
    for (const r of rows) out.set(String(r.id), { title: r.title, status: r.publish_state ?? null, extra: r.latest_published_rev_no ? `확정 v${r.latest_published_rev_no}` : null });
  } else if (kind === 'item') {
    const rows = await select<{ id: number; title: string; status: string }[]>((s) => s.from('v_build_items').select('id,title,status').in('id', ids.map(Number)));
    for (const r of rows) out.set(String(r.id), { title: r.title, status: r.status });
  } else if (kind === 'issue') {
    const rows = await select<{ id: number; title: string; status: string }[]>((s) => s.from('v_issues').select('id,title,status').in('id', ids.map(Number)));
    for (const r of rows) out.set(String(r.id), { title: r.title, status: r.status });
  } else if (kind === 'msg') {
    // 원문은 보는 사람의 메신저 권한으로 묻는다. 본문은 카드에 싣지 않는다(DM·비공개 채널)
    const ctl = getActiveController();
    await Promise.all(ids.map(async (id) => {
      const m = await ctl?.getMessage(Number(id)).catch(() => null);
      const d = ctl?.store.get();
      if (!m || m.deleted_at || !d) return;
      const c = d.channels[m.channel_id];
      const who = (m.user_id && d.users[m.user_id]?.display_name) || '알 수 없는 사용자';
      out.set(id, { title: `${who}님의 메시지`, extra: c ? `${c.kind === 'public' || c.kind === 'private' ? '#' : ''}${channelTitle(c, d.users, d.me?.id)}` : null });
    }));
  } else if (kind === 'chat') {
    // 메신저 채널 이름은 지금 붙어 있는 메신저가 안다. 들어가지 않은 채널은 코드만 보인다
    const d = getActiveController()?.store.get();
    for (const id of ids) {
      const c = d?.channels[Number(id)];
      if (d && c) out.set(id, { title: `${c.kind === 'public' || c.kind === 'private' ? '#' : ''}${channelTitle(c, d.users, d.me?.id)}` });
    }
  } else {
    const rows = await select<{ name: string; title: string; status: string }[]>((s) => s.from('builds').select('name,title,status').in('name', ids));
    for (const r of rows) out.set(r.name, { title: r.title || `빌드 ${r.name}`, status: r.status });
  }
  return out;
};

let fetcher: Fetcher = fetchShareInfo;
/** 시험용 */
export function setShareFetcher(f: Fetcher | null): void {
  fetcher = f ?? fetchShareInfo;
  cache.clear();
}

export function cachedShareInfo(t: ShareTarget): ShareInfo | null | undefined {
  const hit = cache.get(keyOf(t));
  return hit && Date.now() - hit.at < TTL ? hit.info : undefined;
}

export function lookupShare(t: ShareTarget): Promise<ShareInfo | null> {
  const hit = cachedShareInfo(t);
  if (hit !== undefined) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const byId = waiting.get(t.kind) ?? new Map();
    waiting.set(t.kind, byId);
    const id = idOf(t);
    byId.set(id, [...(byId.get(id) ?? []), resolve]);
    if (timers.has(t.kind)) return;
    timers.set(t.kind, setTimeout(() => {
      timers.delete(t.kind);
      const batch = waiting.get(t.kind) ?? new Map();
      waiting.delete(t.kind);
      const ids = [...batch.keys()];
      fetcher(t.kind, ids).then((found) => {
        for (const i of ids) {
          const info = found.get(i) ?? null;
          cache.set(t.kind === 'build' ? `build:${i}` : `${t.kind}:${i}`, { at: Date.now(), info });
          for (const r of batch.get(i) ?? []) r(info);
        }
      }).catch(() => {
        for (const i of ids) for (const r of batch.get(i) ?? []) r(null);
      });
    }, 40));
  });
}
