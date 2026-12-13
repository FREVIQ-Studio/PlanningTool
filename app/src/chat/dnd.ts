// 방해 금지: 알림 막기 호출부는 useDndGate 하나다(CallHost가 부른다).
// - 알림 창과 소리는 Rust popup::show_with가 막는다. 여기서는 끝나는 시각만 알려 준다.
// - 벨과 통화 창은 돌려준 값으로 CallHost가 막는다.
// - 조용한 시간·화면 공유 중 숨기기의 공통 판단(notify/gate.ts)이 들어오면 여기 값을 그 판단의 입력으로 넘기고 notify_set_dnd를 없앤다.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CallInfo } from './protocol';
import type { ChatController } from './controller';
import { dndOf } from './presence';
import { chat, errorReason, errorText } from './transport';

const MAX_TIMER = 2 ** 31 - 1;

export function useDndGate(ctl: ChatController): boolean {
  const [, tick] = useState(0);
  const data = useSyncExternalStore(ctl.store.subscribe, ctl.store.get, ctl.store.get);
  const { on, until } = dndOf(data);
  useEffect(() => {
    void invoke('notify_set_dnd', { on, until }).catch(() => {});
    if (!on || until === null) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.min(until - Date.now() + 50, MAX_TIMER));
    return () => clearTimeout(t);
  }, [on, until]);
  // 로그아웃하면 푼다
  useEffect(() => () => { void invoke('notify_set_dnd', { on: false, until: null }).catch(() => {}); }, []);
  return on;
}

type Ask = (o: { title: string; message: string; confirm?: string }) => Promise<boolean>;

/** 전화 걸기. 상대가 방해 금지 중이면 알리고, 그래도 걸겠다고 하면 다시 건다. 그만두면 call: null */
export async function startCall(channelId: number, ask: Ask, note: (text: string) => void, nameOf: (id: string) => string, request = chat.request): Promise<{ call: CallInfo | null }> {
  const o = { params: { channel_id: channelId } };
  try {
    const r = await request('callStart', o);
    const dnd = r.call?.dnd_ids ?? [];
    if (dnd.length) note(`${dnd.map(nameOf).join(', ')}님은 방해 금지 중이라 벨이 울리지 않습니다.`);
    return r;
  } catch (e) {
    if (errorReason(e) !== 'callee_dnd') throw e;
    const go = await ask({
      title: '방해 금지 중', confirm: '그래도 걸기',
      message: `${errorText(e)} 지금 걸면 상대에게 벨이 울리지 않고 부재중 기록만 남습니다.`,
    });
    return go ? request('callStart', { ...o, body: { force: true } }) : { call: null };
  }
}
