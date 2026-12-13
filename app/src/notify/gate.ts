// 알림을 막을지 정하는 곳은 여기 하나다(decideGate). 알림 창·소리·벨·통화 수신 창·앱 안 토스트가 모두 이 결과를 따른다.
// - 막는 까닭(화면 공유 중, 방해 금지, 조용한 시간)마다 무엇을 통과시키는지 한 줄로 적고, 여러 까닭이 겹치면 모두 통과시킨 것만 남긴다.
// - 새 까닭을 더할 때는 GateInput에 값을, causesOf에 한 줄을 더한다. Rust(popup.rs)는 결과만 받아 지킨다.
// - 안 읽은 수·트레이 점·알림함은 건드리지 않는다.

export interface GateInput {
  /** 내가 화면을 공유하는 중이고, 그동안 멈추기로 했다 */
  sharing: boolean;
  /** 메신저 상태를 방해 금지로 두었다 */
  dnd: boolean;
  /** 지금이 조용한 시간이면 그동안에도 받을 것, 아니면 null */
  quiet: { allowMentions: boolean; allowCalls: boolean } | null;
}

export type GateReason = 'sharing' | 'dnd' | 'quiet';

/** true면 통과 */
export interface Gate {
  /** 알림 창과 소리(앱 안 토스트 포함) */
  popup: boolean;
  /** 그중 @멘션 */
  mention: boolean;
  /** 전화 벨 소리 */
  ring: boolean;
  /** 전화 수신 창 */
  callWindow: boolean;
  /** 이미 떠 있는 알림도 내린다 */
  clear: boolean;
  reasons: GateReason[];
}

export const OPEN_GATE: Gate = { popup: true, mention: true, ring: true, callWindow: true, clear: false, reasons: [] };

type Cause = Omit<Gate, 'reasons'> & { reason: GateReason };

function causesOf(i: GateInput): Cause[] {
  const out: Cause[] = [];
  // 공유 화면에 보이거나 함께 나가는 것을 막는다. 전화는 놓치지 않게 수신 창만 소리 없이 띄운다
  if (i.sharing) out.push({ reason: 'sharing', popup: false, mention: false, ring: false, callWindow: true, clear: true });
  // 직접 켠 것이라 멘션과 전화도 막는다. 이미 떠 있는 알림은 그대로 둔다
  if (i.dnd) out.push({ reason: 'dnd', popup: false, mention: false, ring: false, callWindow: false, clear: false });
  if (i.quiet) out.push({ reason: 'quiet', popup: false, mention: i.quiet.allowMentions, ring: i.quiet.allowCalls, callWindow: i.quiet.allowCalls, clear: false });
  return out;
}

export function decideGate(i: GateInput): Gate {
  return causesOf(i).reduce<Gate>((g, c) => ({
    popup: g.popup && c.popup,
    mention: g.mention && c.mention,
    ring: g.ring && c.ring,
    callWindow: g.callWindow && c.callWindow,
    clear: g.clear || c.clear,
    reasons: [...g.reasons, c.reason],
  }), OPEN_GATE);
}

/** 이 알림을 지금 띄워도 되는가 */
export const gateAllows = (g: Gate, kind: 'mention' | 'other'): boolean => g.popup || (kind === 'mention' && g.mention);

export const sameGate = (a: Gate, b: Gate): boolean => a.popup === b.popup && a.mention === b.mention && a.ring === b.ring
  && a.callWindow === b.callWindow && a.clear === b.clear && a.reasons.join() === b.reasons.join();
