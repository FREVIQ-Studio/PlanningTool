// 알림 창 카드(popup.rs Card와 같은 모양)와 보이는 글자 (0.6.3)
export interface PopupCard {
  id: number;
  /** mention · dm · reply(스레드 답글) · message(채널) · folio(Folio 알림함) · info(안내) */
  kind: 'mention' | 'dm' | 'reply' | 'message' | 'folio' | 'info' | string;
  title: string;
  body: string;
  path: string | null;
  author: string | null;
  /** "#기획", "DM", "#기획 · 스레드" */
  channel: string | null;
  /** 메신저 메시지면 있다(빠른 답장·읽음 처리) */
  chat: { channel_id: number; message_id: number; thread_root_id: number | null } | null;
  /** 설정 화면 미리 보기 */
  test: boolean;
  at_ms: number;
}

export const SHOW_MS = 6000;
export const MAX_CARDS = 5;

export const POPUP_STYLES = [
  { id: 'glass', label: '글래스', hint: '반투명한 유리 느낌, 위쪽 1px 하이라이트. 닫기 단추는 마우스를 올리면 보입니다.' },
  { id: 'soft', label: '소프트 모던', hint: '넉넉한 여백의 단단한 카드. 알림 창에서 바로 답장하거나 읽음 처리할 수 있습니다.' },
  { id: 'minimal', label: '미니멀 슬릭', hint: '어두운 카드에 종류별 은은한 빛, 아래쪽 2px 막대가 남은 시간을 보여 줍니다.' },
] as const;
export type PopupStyle = (typeof POPUP_STYLES)[number]['id'];
export const DEFAULT_STYLE: PopupStyle = 'glass';
export const isPopupStyle = (v: unknown): v is PopupStyle => POPUP_STYLES.some((s) => s.id === v);

/** 종류 이름(배지 설명·알림 창 머리). 모르는 종류는 Folio */
export function cardLabel(kind: string): string {
  switch (kind) {
    case 'mention': return '멘션';
    case 'dm': return '1:1 메시지';
    case 'reply': return '스레드 답글';
    case 'message': return '새 메시지';
    case 'folio': return 'Folio 알림';
    default: return 'Folio';
  }
}

/** 이름 옆 알약: 채널이 있으면 채널, 없으면 종류 */
export function cardPill(c: Pick<PopupCard, 'kind' | 'channel'>): string {
  if (c.channel) return c.channel;
  return c.kind === 'mention' || c.kind === 'dm' || c.kind === 'reply' || c.kind === 'message' ? '메신저' : cardLabel(c.kind);
}

/** 빠른 답장·읽음 처리를 보일 카드 */
export const canAct = (c: Pick<PopupCard, 'chat' | 'test'>): boolean => !!c.chat || c.test;

export function relTime(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return '방금';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}분 전`;
  return `${Math.round(m / 60)}시간 전`;
}

/** 이름마다 같은 색(0~359) */
export function avatarHue(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h % 360;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 본문을 글자와 @멘션으로 나눈다(멘션은 칩으로 보인다). 모두 글자로 넣으니 HTML은 해석하지 않는다.
 *  서버 미리보기는 멘션을 "@" 없이 이름만 남기므로, 멘션 알림이면 내 이름(me)도 "@이름" 칩으로 보인다 */
export function splitMentions(body: string, me?: string | null): { text: string; mention: boolean }[] {
  const out: { text: string; mention: boolean }[] = [];
  const name = me?.trim() ? `|${escapeRe(me.trim())}(?![\\p{L}\\p{N}])` : '';
  const re = new RegExp(`(^|[\\s(])(@[^\\s@()[\\]{}<>,.!?;:'"\`]{1,40}${name})`, 'gu');
  let last = 0;
  for (const m of body.matchAll(re)) {
    const start = m.index! + m[1].length;
    if (start > last) out.push({ text: body.slice(last, start), mention: false });
    out.push({ text: m[2].startsWith('@') ? m[2] : `@${m[2]}`, mention: true });
    last = start + m[2].length;
  }
  if (last < body.length) out.push({ text: body.slice(last), mention: false });
  return out;
}

const DEPTH = [
  { scale: 1, opacity: 1 },
  { scale: 0.97, opacity: 0.86 },
  { scale: 0.94, opacity: 0.72 },
  { scale: 0.91, opacity: 0.58 },
  { scale: 0.88, opacity: 0.44 },
];
/** 쌓인 카드의 깊이(맨 아래 최신 0). 위로 갈수록 작고 흐리다(마우스를 올리면 흐림은 걷힌다) */
export function depthOf(indexFromBottom: number): { scale: number; opacity: number } {
  return DEPTH[Math.min(Math.max(0, indexFromBottom), DEPTH.length - 1)];
}
