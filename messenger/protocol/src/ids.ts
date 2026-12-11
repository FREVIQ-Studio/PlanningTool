// 식별자·순번·커서 (설계 6.2, 7.4, 7.5)
import { z } from 'zod';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Supabase profiles.id */
export const UserId = z.string().regex(UUID_RE);
export type UserId = z.infer<typeof UserId>;

/** 정수 ID는 JSON number(안전 정수)로 주고받는다. */
const posInt = () => z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const nonNegInt = () => z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const ChannelId = posInt();
export type ChannelId = number;
/** 전역 증가 ID. 답글의 순서는 이 값이다. */
export const MessageId = posInt();
export type MessageId = number;
/** 채널 안 최상위 메시지 순번. 답글에는 없다(null). 0은 "아직 없음". */
export const Seq = nonNegInt();
export type Seq = number;
/** events.id. 전체 변경 순서. 0은 "아직 적용한 것 없음". */
export const EventId = nonNegInt();
export type EventId = number;
/** files.id (uuid). 업로드 요청 ID에서 만든다(설계 7.6). */
export const FileId = z.string().regex(UUID_RE);
export type FileId = string;
/** x-pt-request-id. UUID. */
export const RequestId = z.string().regex(UUID_RE);
export type RequestId = string;
export const SessionId = z.string().min(1).max(64);
export type SessionId = string;
/** workspace.instance_epoch. 복구할 때마다 바뀐다(설계 7.5). 내용 없는 불투명 문자열이다. */
export const Epoch = z.string().min(1).max(64);
export type Epoch = string;

/** 이어 받기 커서 (설계 7.4): 실제로 적용을 끝낸 이벤트의 id로만 올린다. */
export const ResumeCursor = z.object({ epoch: Epoch, last_event_id: EventId });
export type ResumeCursor = z.infer<typeof ResumeCursor>;

/** 목록 페이지 커서(검색·inbox 등). 서버가 만든 불투명 문자열이다. */
export const PageCursor = z.string().min(1).max(512);
export type PageCursor = string;

/** ISO 8601 UTC 시각 문자열 (예: 2026-12-11T05:02:00.000Z) */
export const Timestamp = z.iso.datetime({ offset: true });
export type Timestamp = string;
