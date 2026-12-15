// 스레드 알림 받기·끄기(답글을 쓰지 않아도). 서버에는 "이 스레드를 구독했는가"만 묻는 주소가 없어 이렇게 안다:
//  - 답글이 있는 글: 내 스레드 목록(구독한 것만, 마지막 답글 최신순)에서 찾는다. 그 글보다 오래된 줄이 나오면 구독하지 않은 것이다.
//  - 답글이 아직 없는 글: 목록에 나오지 않는다. 이 PC에서 고른 값을 기억하고, 없으면 내 글은 켜짐(첫 답글 때 서버가 구독시킨다), 남의 글은 꺼짐.
// DM은 구독과 상관없이 모든 메시지를 알리므로 보이지 않는다.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ChatController } from './controller';
import type { Message } from './protocol';
import { isPublicChannel } from './quote';

const MAX_PAGES = 5;
const KEEP = 200;
type State = { map: Record<number, boolean>; seq: Record<number, number>; subs: Set<() => void> };
const states = new WeakMap<ChatController, State>();
const stateOf = (ctl: ChatController): State => {
  let s = states.get(ctl);
  if (!s) states.set(ctl, s = { map: {}, seq: {}, subs: new Set() });
  return s;
};
const put = (ctl: ChatController, rootId: number, on: boolean) => {
  const s = stateOf(ctl);
  s.map = { ...s.map, [rootId]: on };
  s.subs.forEach((f) => f());
};

const storeKey = (ctl: ChatController) => `folio.chat.thread-notify.${ctl.store.get().me?.id ?? ''}`;
function remembered(ctl: ChatController): [number, boolean][] {
  try { const v = JSON.parse(localStorage.getItem(storeKey(ctl)) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
function remember(ctl: ChatController, rootId: number, on: boolean): void {
  try { localStorage.setItem(storeKey(ctl), JSON.stringify([...remembered(ctl).filter(([id]) => id !== rootId), [rootId, on]].slice(-KEEP))); } catch { /* 저장소를 못 쓰면 이번 실행 동안만 */ }
}

/** 지금 구독 중인가. 목록을 끝까지 보지 못하면 모른다(null) */
export async function readThreadNotify(ctl: ChatController, root: Message): Promise<boolean | null> {
  if (!root.reply_count) {
    const mine = remembered(ctl).find(([id]) => id === root.id);
    return mine ? mine[1] : root.user_id === ctl.store.get().me?.id;
  }
  const at = Date.parse(root.last_reply_at ?? root.created_at);
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r = await ctl.threads(cursor);
    if (r.threads.some((t) => t.root.id === root.id)) return true;
    const last = r.threads[r.threads.length - 1];
    if (!r.next_cursor || !last || Date.parse(last.root.last_reply_at ?? last.root.created_at) < at) return false;
    cursor = r.next_cursor;
  }
  return null;
}

/** 이 대화에서 스레드 알림을 고를 수 있는가(참여한 채널의 뿌리 메시지) */
export function canThreadNotify(ctl: ChatController, root: Message | undefined): root is Message {
  const c = root && ctl.store.get().channels[root.channel_id];
  return !!c?.me && !c.archived_at && (c.kind === 'private' || isPublicChannel(c)) && root!.thread_root_id === null && !root!.deleted_at;
}

/** on: undefined=확인하는 중, null=알 수 없음 */
export function useThreadNotify(ctl: ChatController, root: Message): { on: boolean | null | undefined; set: (on: boolean) => Promise<void> } {
  const s = stateOf(ctl);
  const known = useSyncExternalStore(useCallback((f) => { s.subs.add(f); return () => { s.subs.delete(f); }; }, [s]), () => s.map[root.id]);
  const [unknown, setUnknown] = useState(false);
  // 답글이 늘면 다시 본다: 내가 답글을 쓰거나 멘션되면 서버가 구독시킨다
  useEffect(() => {
    let off = false;
    const seq = s.seq[root.id] = (s.seq[root.id] ?? 0) + 1;
    readThreadNotify(ctl, root).then((v) => {
      if (s.seq[root.id] !== seq) return;   // 그 사이 직접 바꿨거나 다시 물었다
      if (v !== null) put(ctl, root.id, v);
      else if (!off) setUnknown(true);
    }).catch(() => { if (!off) setUnknown(true); });
    return () => { off = true; };
  }, [ctl, s, root.id, root.reply_count]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = async (on: boolean) => {
    s.seq[root.id] = (s.seq[root.id] ?? 0) + 1;
    const v = await ctl.setThreadNotify(root.id, on);
    remember(ctl, root.id, v);
    s.seq[root.id] = (s.seq[root.id] ?? 0) + 1;
    put(ctl, root.id, v);
  };
  return { on: known ?? (unknown ? null : undefined), set };
}

/** 바꾼 뒤 한 줄 안내. 채널·계정 알림이 꺼져 있으면 켜도 오지 않는다고 알린다 */
export function threadNotifyText(ctl: ChatController, root: Message, on: boolean): string {
  if (!on) return '이 스레드의 답글 알림을 껐습니다. 나를 멘션한 답글은 계속 알립니다.';
  const { channels, prefs } = ctl.store.get();
  const me = channels[root.channel_id]?.me;
  if (me?.muted || me?.notify_level === 'none') return '이 스레드를 구독했습니다. 지금은 채널 알림이 꺼져 있어 알림 창은 뜨지 않습니다.';
  if (prefs && (!prefs.enabled || !prefs.thread_reply)) return '이 스레드를 구독했습니다. 지금은 설정에서 스레드 답글 알림이 꺼져 있어 알림 창은 뜨지 않습니다.';
  return '이 스레드에 새 답글이 오면 알립니다.';
}
