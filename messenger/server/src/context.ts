// 서버 한 개의 공유 상태. 처리기·허브·작업이 이것을 받는다.
import type { CallEndReason, CallInfo, Role, PresenceStatus } from '@folio/messenger-protocol';
import type { ResolvedConfig } from './config';
import type { Db } from './db/db';
import type { Logger } from './util/logger';
import type { KeyRing } from './auth/signed';
import type { Limiter } from './ratelimit';

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/** 이벤트를 받는 쪽(허브). 커밋 뒤에만 부른다 */
export interface EventSink {
  publish(eventIds: number[]): void;
  /** 세션을 끊는다(폐기·만료·비활성화) */
  closeSessions(sessionIds: string[], code: number, reason: string): void;
  isOnline(userId: string): boolean;
  /** 지금 접속한 사용자(앱 연결 기준, 30초 유예 포함) */
  onlineUserIds(): string[];
  stats(): { authed: number; unauthed: number };
  /** 음성 채널 참여자가 바뀌었다(일시 이벤트, 채널을 볼 수 있는 사람에게) */
  voiceState?(channelId: number, userIds: string[]): void;
  /** DM 통화 상태가 바뀌었다(0.7.1, 일시 이벤트, 그 DM 구성원에게). call이 null이면 끝났다 */
  callState?(channelId: number, call: CallInfo | null, reason: CallEndReason | null): void;
  /** 접속해 있지만 입력이 없는 사용자(자동 자리 비움) */
  idleUserIds?(): string[];
  /** 상태가 바뀌었다(일시 이벤트, 모두에게) */
  userStatus?(statuses: PresenceStatus[]): void;
}

export interface AppContext {
  config: ResolvedConfig;
  db: Db;
  log: Logger;
  clock: Clock;
  keys: KeyRing;
  limiter: Limiter;
  sink: EventSink;
  version: string;
  startedAt: number;
  /** 최근 24시간 5xx 수(운영 상태) */
  errors: number[];
}

export interface SessionRow {
  id: string;
  user_id: string;
  kind: 'app' | 'cli' | 'mcp';
  agent: string | null;
  client_version: string | null;
  created_at: number;
  last_used_at: number;
  reverified_at: number;
  revoked_at: number | null;
}

/** 요청 때마다 users에서 읽은 행위자(설계 11.2-1). 세션에 복사해 두지 않는다 */
export interface Actor {
  id: string;
  displayName: string;
  role: Role;
  /** 권한 판정에 쓰는 역할. 사람은 role, AI는 위임자 기준 실효 역할(없으면 viewer) */
  effectiveRole: Exclude<Role, 'ai_drafter'>;
  isAi: boolean;
  caps: Set<string>;
  session: SessionRow;
  /** 사람 admin이고 마지막 재확인 30분 안(설계 5.4) */
  adminWindow: boolean;
  /** 이 요청을 보낸 앱이 안다고 알린 기능(CLIENT_FEATURES). 알리지 않았으면 빈 집합 */
  clientFeatures: ReadonlySet<string>;
}
