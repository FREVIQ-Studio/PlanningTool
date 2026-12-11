// 티켓과 명부 (설계 5.3). Edge Function messenger-ticket이 만들고 서명한다. 메신저 서버가 공개 키로 검증한다.
//
// 서명 형식 (SignedBlob):
//   payload = base64url(UTF-8 JSON of claims)            (패딩 없음)
//   sig     = base64url(Ed25519(sign_input))              (패딩 없음, 64바이트)
//   sign_input = UTF-8 bytes of `${context}.${kid}.${payload}`
//   context = SIGN_CONTEXT.ticket 또는 SIGN_CONTEXT.directory
// context로 티켓과 명부를 서로 바꿔 내는 것을 막고, kid를 서명에 넣어 키 번호 바꿔치기를 막는다.
// 서버는 공개 키를 kid로 두 개까지 받는다(키 교체).
import { z } from 'zod';
import { UserId } from './ids';
import { Role, UserStatus } from './models';

export const SIGN_CONTEXT = {
  ticket: 'folio-messenger/ticket/v1',
  directory: 'folio-messenger/directory/v1',
} as const;

export const TICKET_TTL_SECONDS = 60;

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
export const Kid = z.string().min(1).max(32).regex(/^[A-Za-z0-9._-]+$/);

export const SignedBlob = z.object({
  kid: Kid,
  payload: z.string().min(1).max(256 * 1024).regex(B64URL_RE),
  sig: z.string().length(86).regex(B64URL_RE), // 64바이트 → base64url 86자
});
export type SignedBlob = z.infer<typeof SignedBlob>;

export function signInput(context: string, kid: string, payload: string): string {
  return `${context}.${kid}.${payload}`;
}

/** 티켓 내용. 사용자 속성은 담지 않는다(명부에서만 읽는다). */
export const TicketClaims = z.object({
  sub: UserId,
  /** 함수 환경 변수 MESSENGER_AUD (예: folio-messenger:<워크스페이스>). 서버 설정과 같아야 한다 */
  aud: z.string().min(1).max(128),
  /** unix 초 */
  iat: z.number().int().nonnegative(),
  /** unix 초. iat + 60 */
  exp: z.number().int().nonnegative(),
  /** 1회용 번호. 서버가 used_tickets에 기록한다 */
  jti: z.string().min(16).max(64),
});
export type TicketClaims = z.infer<typeof TicketClaims>;

/** 명부 한 사람 (설계 5.3) */
export const DirectoryMember = z.object({
  id: UserId,
  display_name: z.string(),
  role: Role,
  status: UserStatus,
  job: z.string().nullable(),
  is_ai: z.boolean(),
  temp_password: z.boolean(),
  /** AI의 위임자. 사람이면 null */
  delegate_id: UserId.nullable(),
  /** AI의 실효 역할(위임자와 AI 역할 중 낮은 쪽). 사람이면 null */
  effective_role: Role.nullable(),
  /** AI의 chat.* 능력. 사람이면 빈 배열. 모르는 능력 이름은 서버가 무시한다 */
  chat_caps: z.array(z.string()),
});
export type DirectoryMember = z.infer<typeof DirectoryMember>;

export const DirectoryClaims = z.object({
  aud: z.string().min(1).max(128),
  /** unix 밀리초. 서버는 마지막으로 적용한 값보다 큰 명부만 받는다 */
  dir_issued_at: z.number().int().nonnegative(),
  /** 활성·비활성 구성원 전원. 여기 없는 사용자는 삭제된 것으로 본다 */
  members: z.array(DirectoryMember),
});
export type DirectoryClaims = z.infer<typeof DirectoryClaims>;

/** Edge Function messenger-ticket 응답. 클라이언트는 그대로 메신저 /v1/auth/ticket·reverify에 낸다 */
export const TicketFunctionResponse = z.object({
  ticket: SignedBlob,
  directory: SignedBlob,
});
export type TicketFunctionResponse = z.infer<typeof TicketFunctionResponse>;

