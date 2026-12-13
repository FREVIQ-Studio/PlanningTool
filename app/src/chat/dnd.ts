// 방해 금지인 상대에게 걸 때 묻기. 내 알림·벨을 막는 일은 notify/gate.ts가 한다.
import type { CallInfo } from './protocol';
import { chat, errorReason, errorText } from './transport';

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
