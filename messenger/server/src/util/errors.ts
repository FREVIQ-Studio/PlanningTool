// 서버 오류 (설계 7.1). 본문: { code, message, details: { reason, … } }. details는 객체다.
// message는 사람에게 보이는 한국어 문장이다. 본문·토큰·파일 이름·검색어를 담지 않는다.
import { errorStatus, type ErrorBody, type ErrorCode, type ErrorReason } from '@folio/messenger-protocol';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly reason: ErrorReason | string;
  readonly details: Record<string, unknown>;
  /** 인증 실패로 세어 IP 차단 판단에 넣는다(설계 11.3) */
  readonly authFailure: boolean;

  constructor(code: ErrorCode, reason: ErrorReason | string, message: string, details: Record<string, unknown> = {}, authFailure = false) {
    super(message);
    this.code = code;
    this.reason = reason;
    this.details = details;
    this.authFailure = authFailure;
  }

  get status(): number {
    return errorStatus(this.code);
  }

  body(): ErrorBody {
    return { code: this.code, message: this.message, details: { reason: this.reason, ...this.details } };
  }
}

export const E = {
  validation: (issues: { path: string; message: string }[]) =>
    new ApiError('PT422', 'validation', '입력 형식이 올바르지 않습니다.', { issues }),
  invalid: (reason: ErrorReason, message: string, details: Record<string, unknown> = {}) => new ApiError('PT422', reason, message, details),
  unauth: (reason: ErrorReason, message: string, authFailure = false) => new ApiError('PT401', reason, message, {}, authFailure),
  forbidden: (reason: ErrorReason, message: string, details: Record<string, unknown> = {}) => new ApiError('PT403', reason, message, details),
  notFound: (message = '찾을 수 없습니다.') => new ApiError('PT404', 'not_found', message),
  conflict: (reason: ErrorReason, message: string) => new ApiError('PT409', reason, message),
  rate: (retryAt: number, reason: ErrorReason = 'rate', message = '요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.') =>
    new ApiError('PT429', reason, message, { retry_at: new Date(retryAt).toISOString() }),
  storage: (reason: 'storage' | 'disk_low', message: string) => new ApiError('PT507', reason, message),
  internal: () => new ApiError('PT500', 'internal', '서버 내부 오류입니다.'),
  unavailable: () => new ApiError('PT503', 'unavailable', '서버를 잠시 쓸 수 없습니다.'),
};
