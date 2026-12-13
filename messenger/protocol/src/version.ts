// 프로토콜 버전 (설계 7.9). 경로 접두어와 WebSocket hello.v에 같은 값을 둔다.
// 한 버전 안에서는 필드 추가만 한다. 필드 삭제·형 변경은 새 버전(/v2)이다.
export const PROTOCOL_VERSION = 1 as const;
export const API_PREFIX = '/v1' as const;
export const WS_PATH = '/v1/ws' as const;
export const HEALTH_PATH = '/healthz' as const;

// 요청 헤더 (설계 7.6, 기존 pt 헤더와 같은 이름)
export const HEADERS = {
  /** 모든 쓰기 요청의 멱등 키(UUID). 메시지 보내기의 client_msg_id와 같은 값이다. */
  requestId: 'x-pt-request-id',
  /** computeInputHash(op, input)의 값(sha256 hex). */
  inputHash: 'x-pt-input-hash',
  /** 업로드: 원래 파일 이름(UTF-8을 encodeURIComponent로 인코딩). */
  fileName: 'x-pt-file-name',
  /** 업로드: 파일 내용의 sha256 hex(소문자). 서버가 받은 내용과 대조한다. */
  fileSha256: 'x-pt-file-sha256',
  /** Caddy → 메신저 프록시 비밀(설계 4.5). 클라이언트는 보내지 않는다. */
  proxySecret: 'x-folio-proxy-secret',
  /** Caddy가 덮어쓴 접속 주소(설계 4.5). */
  realIp: 'x-real-ip',
  /** 앱이 아는 기능(CLIENT_FEATURES 값을 쉼표로). 없으면 옛 앱이다. 서버는 모르는 값을 무시한다. */
  clientFeatures: 'x-folio-client-features',
} as const;

/** 앱이 안다고 서버에 알리는 기능. HTTP는 헤더, WebSocket은 hello.client.features */
export const CLIENT_FEATURES = {
  /** 음성 채널의 글을 열어 읽을 수 있다 */
  voiceChat: 'voice_chat',
} as const;

/** 서버가 GET /v1/meta의 features로 알리는 기능. 없으면(옛 서버) 앱은 그 기능만 숨긴다. 더하기만 한다. */
export const SERVER_FEATURES = {
  /** 음성 채널에 글을 쓸 수 있다 */
  voiceChat: 'voice_chat',
  /** 채널 메시지 고정 */
  pins: 'pins',
  /** 개인 저장함 */
  saved: 'saved',
} as const;

// 세션 토큰 접두어 (설계 5.4). 로그·출력에서 찾아 가리기 위한 것이다.
export const SESSION_TOKEN_PREFIX = 'fm_sess_' as const;
export const SESSION_TOKEN_RE = /fm_sess_[A-Za-z0-9_-]{20,}/g;
