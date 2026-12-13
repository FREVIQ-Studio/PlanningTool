// 상태: 자리 비움·방해 금지·한 줄 상태. 화면과 시험이 함께 쓰는 순수 함수.
// - 접속 여부(data.online)와 상태(data.statuses)는 따로 온다. 상태를 모르는 옛 서버면 statuses가 없고 이 기능을 숨긴다.
// - 만료는 서버가 지우지만 연결이 끊긴 동안에도 맞도록 여기서도 시각을 본다.
import type { ChannelView, PresenceMode, PresenceStatus } from './protocol';
import type { ChatData } from './store';

export type Presence = 'online' | 'away' | 'dnd' | 'offline';
export const PRESENCE_LABEL: Record<Presence, string> = { online: '온라인', away: '자리 비움', dnd: '방해 금지', offline: '오프라인' };
export type Statuses = Record<string, PresenceStatus>;

const isEmpty = (s: PresenceStatus) => s.mode === 'auto' && !s.text && !s.idle;

/** user.status 프레임을 적용한다. full이면 전체를 바꾼다 */
export function mergeStatuses(cur: Statuses | undefined, d: { full: boolean; statuses: PresenceStatus[] }): Statuses {
  const next: Statuses = d.full ? {} : { ...cur };
  for (const s of d.statuses) { if (isEmpty(s)) delete next[s.user_id]; else next[s.user_id] = s; }
  return next;
}

/** 지금 유효한 상태. 만료됐으면 자동 자리 비움만 남는다 */
export function statusOf(d: Pick<ChatData, 'statuses'>, userId: string | undefined, now = Date.now()): PresenceStatus | null {
  const s = userId ? d.statuses?.[userId] : undefined;
  if (!s) return null;
  if (s.expires_at !== null && Date.parse(s.expires_at) <= now) return s.idle ? { ...s, mode: 'auto', text: '', expires_at: null } : null;
  return s;
}

export function presenceOf(d: Pick<ChatData, 'statuses' | 'online' | 'me'>, userId: string, now = Date.now()): Presence {
  if (!d.online[userId] && userId !== d.me?.id) return 'offline';
  const s = statusOf(d, userId, now);
  if (s?.mode === 'dnd') return 'dnd';
  return s && (s.mode === 'away' || s.idle) ? 'away' : 'online';
}

export interface DmPresence { presence: Presence; text: string }
/** DM 목록·머리에 보일 상태. 그룹 DM은 누가 접속해 있는지만 본다 */
export function dmPresence(d: Pick<ChatData, 'statuses' | 'online' | 'me'>, c: ChannelView, now = Date.now()): DmPresence {
  const others = c.dm_user_ids.filter((u) => u !== d.me?.id);
  if (others.length !== 1) return { presence: others.some((u) => d.online[u]) ? 'online' : 'offline', text: '' };
  return { presence: presenceOf(d, others[0], now), text: statusOf(d, others[0], now)?.text ?? '' };
}

// ── 만료 고르기 ───────────────────────────────────
export type ExpiryChoice = '30m' | '1h' | '4h' | 'today' | 'none' | 'keep';
export const EXPIRY_CHOICES: { value: Exclude<ExpiryChoice, 'keep'>; label: string }[] = [
  { value: '30m', label: '30분 뒤' },
  { value: '1h', label: '1시간 뒤' },
  { value: '4h', label: '4시간 뒤' },
  { value: 'today', label: '오늘이 끝나면' },
  { value: 'none', label: '지우지 않음' },
];

export function expiryAt(c: ExpiryChoice, current: string | null, now = Date.now()): string | null {
  if (c === 'keep') return current;
  if (c === 'none') return null;
  if (c === 'today') { const d = new Date(now); d.setHours(24, 0, 0, 0); return d.toISOString(); }
  return new Date(now + { '30m': 30, '1h': 60, '4h': 240 }[c] * 60_000).toISOString();
}

/** "15:20까지", 다른 날이면 "12월 14일까지"(자정이면 "오늘까지") */
export function untilText(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const at = new Date(iso);
  const end = new Date(now); end.setHours(24, 0, 0, 0);
  if (at.getTime() === end.getTime()) return '오늘까지';
  const time = at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  return at.getTime() < end.getTime() ? `${time}까지` : `${at.getMonth() + 1}월 ${at.getDate()}일 ${time}까지`;
}

/** 방해 금지 중인가와 끝나는 시각(ms). null이면 끌 때까지 */
export function dndOf(d: Pick<ChatData, 'statuses' | 'me'>, now = Date.now()): { on: boolean; until: number | null } {
  const s = statusOf(d, d.me?.id, now);
  return s?.mode === 'dnd' ? { on: true, until: s.expires_at === null ? null : Date.parse(s.expires_at) } : { on: false, until: null };
}

export const MODE_CHOICES: { value: PresenceMode; presence: Presence; label: string; hint: string }[] = [
  { value: 'auto', presence: 'online', label: '온라인', hint: '10분 동안 입력이 없으면 자리 비움으로 바뀝니다.' },
  { value: 'away', presence: 'away', label: '자리 비움', hint: '입력이 있어도 자리 비움으로 보입니다.' },
  { value: 'dnd', presence: 'dnd', label: '방해 금지', hint: '알림 창·소리·전화 벨을 막습니다. 안 읽은 수는 그대로 쌓입니다.' },
];
