// 오류 본문·오류 코드·닫기 코드 (설계 7.1, 7.5, 7.6, 11.3)
//
// 본문: { "code": "PT409", "message": "…", "details": { "reason": "request_id_reused", … } }
// Folio(PostgREST)와 달리 details는 JSON 문자열이 아니라 객체다.
import { z } from 'zod';
import { Timestamp } from './ids';

/** HTTP 상태와 PT 코드. pt의 fromServer(cli/src/core/errors.ts)가 이미 아는 코드를 쓴다. PT500·PT503은 그 기본 처리(INTERNAL)로 간다. */
export const ERROR_CODES = {
  PT401: 401, // 세션 없음·만료·재확인 필요
  PT403: 403, // 권한 없음(볼 수 있는 대상에 대한 금지 동작)
  PT404: 404, // 없음, 또는 볼 수 없음(설계 11.2-4: 존재를 숨긴다)
  PT409: 409, // 충돌(요청 ID 재사용, 진행 중, 이름 충돌)
  PT422: 422, // 입력 오류: 스키마 위반(reason validation)과 규칙 위반(본문 길이, 파일 형식 등). pt는 INVALID
  PT426: 426, // 클라이언트·프로토콜 버전이 낮음
  PT429: 429, // 한도 초과. details.retry_at
  PT500: 500, // 서버 내부 오류
  PT503: 503, // 일시 사용 불가(재시작·유지 보수)
  PT507: 507, // 저장 공간 한도(파일 저장소·디스크)
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;
export const ErrorCodeSchema = z.enum(Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]]);

/** details.reason 값. 한 버전 안에서는 더하기만 한다. 클라이언트는 모르는 값을 일반 오류로 다룬다. */
export const ERROR_REASONS = [
  // 422 입력
  'validation', // 스키마 위반. details.issues
  'body_too_long', // 본문 8,000자 초과
  'body_too_large', // 요청 본문 크기 초과(인증 전 16KB 등)
  'name_invalid',
  'too_many_reactions', // 메시지당 이모지 50종
  'pin_limit', // 채널당 고정 50개
  'saved_limit', // 저장함 1,000개
  'not_pinnable', // 시스템 메시지는 고정할 수 없다
  'channel_limit', // 채널 500개
  'file_type_blocked', // 실행 파일 확장자·이중 확장자
  'file_type_mismatch', // 앞부분 바이트가 선언한 형식과 다름
  'file_too_large', // 25MB
  'image_too_large', // 한 변 16,384px
  'file_hash_mismatch',
  'thread_root_invalid', // 다른 채널, 답글의 답글, 삭제된 뿌리
  'file_not_attachable', // 남의 파일·이미 붙은 파일·ready 아님(설계 6.2 조건 3)
  'channel_archived',
  'dm_target_invalid',
  'channel_is_voice', // 음성 채널에는 메시지를 쓸 수 없다(0.7.0 ~ 서버 0.4.0). 그 뒤 서버는 쓰지 않는다
  'post_title_required', // 포스트형 채널의 새 글에는 제목이 필요하다
  'post_title_too_long', // 제목 100자 초과
  'title_not_allowed', // 포스트형 채널의 글이 아닌데 제목을 줬다
  'not_voice_channel', // 음성 입장은 음성 채널에서만
  'not_dm_channel', // 통화는 DM·그룹 DM에서만(0.7.1)
  'no_call', // DM 음성 입장은 진행 중인 통화가 있을 때만(0.7.1)
  'call_not_found', // 받을 통화가 없다(이미 끝났다)
  'callee_dnd', // 받을 사람이 모두 방해 금지 중이다. force로 다시 걸면 벨 없이 남긴다. details.user_ids·until
  'no_one_to_call', // 통화를 걸 상대가 없다
  // 401 인증
  'session_missing',
  'session_expired',
  'session_revoked',
  'reverify_required', // 재확인 기한 초과(사람 2시간·AI 30분·관리 동작 30분)
  'ticket_invalid', // 서명·형식 오류
  'ticket_expired',
  'ticket_reused', // jti 재사용
  'aud_mismatch',
  'unknown_key', // 키 번호(kid)를 모름
  'directory_invalid',
  'directory_stale', // 마지막으로 적용한 dir_issued_at보다 오래됨
  'user_inactive', // 명부상 비활성·임시 비밀번호·삭제·위임자 무효
  // 403
  'forbidden',
  'not_member',
  'ai_cannot_open_dm', // AI는 새 DM을 열 수 없다(설계 10.2)
  'ai_broadcast_forbidden', // AI는 @채널·@여기를 쓸 수 없다(설계 10.4)
  'capability_missing', // AI 능력(chat.*) 없음. details.capability
  'not_author',
  'unpin_forbidden', // 고정을 푸는 것은 고정한 사람·글쓴이·채널 소유자·관리자만
  'role_required', // editor 이상 등. details.role
  'origin_forbidden', // Origin 헤더가 있는 요청(설계 7.2)
  'proxy_secret', // 프록시 비밀 없음·틀림(설계 4.5)
  'ip_blocked', // 인증 실패 반복으로 차단(설계 11.3)
  'read_only_client', // 최소 버전보다 낮은 앱은 읽기만(설계 7.9)
  // 404
  'not_found',
  // 409
  'request_id_reused', // 같은 요청 ID에 연산·입력 해시가 다름(설계 7.6)
  'in_progress', // 같은 요청이 아직 처리 중(큰 업로드)
  'name_taken', // 채널 이름 충돌(비공개 포함, 설계 6.2)
  'already_member',
  // 426
  'client_too_old',
  // 429
  'rate', // details.retry_at
  'upload_quota', // 하루 업로드 합계
  'upload_concurrency', // 동시 2개
  // 507
  'storage', // 파일 저장소 한도 단계
  'disk_low', // 디스크 남은 공간
  // 500·503
  'internal',
  'unavailable',
  'voice_unavailable', // 서버에 음성(LiveKit)이 설정되지 않음
] as const;
export type ErrorReason = (typeof ERROR_REASONS)[number];
export const ErrorReasonSchema = z.enum(ERROR_REASONS);

export const ErrorDetails = z
  .object({
    /** 클라이언트가 분기에 쓰는 값. 모르는 값이 올 수 있으므로 string으로 받는다. */
    reason: z.string().optional(),
    /** PT429: 다시 시도할 시각 */
    retry_at: Timestamp.optional(),
    /** PT422 validation: 어긋난 경로와 설명 */
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    capability: z.string().optional(),
    role: z.string().optional(),
    /** PT426: 서버가 요구하는 최소 버전 */
    min_version: z.string().optional(),
  })
  .loose();
export type ErrorDetails = z.infer<typeof ErrorDetails>;

export const ErrorBody = z.object({
  code: z.string(), // ErrorCode. 앞으로 늘 수 있어 string으로 받는다
  message: z.string(), // 사람에게 보이는 한국어 문장. 본문·토큰을 담지 않는다
  details: ErrorDetails.optional(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

export function errorStatus(code: ErrorCode): number {
  return ERROR_CODES[code];
}

/** WebSocket 닫기 코드 (설계 7.5) */
export const WS_CLOSE = {
  NORMAL: 1000,
  SERVER_RESTART: 1012, // 서버 재시작. 바로 다시 붙는다(무작위 간격)
  SESSION_EXPIRED: 4001, // 세션 만료·재확인 기한 초과. 새 티켓으로 reverify 또는 로그인
  FORBIDDEN: 4003, // 비활성화 등. 다시 붙지 않는다
  HELLO_TIMEOUT: 4004, // 3초 안에 hello 없음
  BAD_FRAME: 4005, // 형식이 틀린 프레임·64KB 초과
  SLOW_CONSUMER: 4008, // 보낼 대기열 1,000건 초과
  PROTOCOL_TOO_OLD: 4009, // hello.v 또는 클라이언트 버전이 낮음(앱 업데이트 안내)
  TOO_MANY_CONNECTIONS: 4029, // 연결 수 한도(인증 전 IP당 5개 등)
} as const;
export type WsCloseCode = (typeof WS_CLOSE)[keyof typeof WS_CLOSE];
