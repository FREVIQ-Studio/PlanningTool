# @folio/messenger-protocol

메신저 서버·앱·`pt`가 함께 쓰는 계약이다(설계 `docs/design/messenger-design.md` 6.2, 7, 10.2). zod 스키마와 그 타입만 있고 실행 상태는 없다.

| 파일 | 내용 |
| --- | --- |
| `src/version.ts` | 프로토콜 버전(1), `/v1`, 헤더 이름(`x-pt-request-id`, `x-pt-input-hash`, 업로드 헤더, 프록시 비밀), `fm_sess_` |
| `src/ids.ts` | 사용자·파일 UUID, 채널·메시지·이벤트 정수 ID, `seq`, `epoch`, 이어 받기 커서, 페이지 커서, 시각 |
| `src/errors.ts` | 오류 본문(`details`는 객체), PT 코드와 HTTP 상태, `reason` 목록, WebSocket 닫기 코드 |
| `src/models.ts` | 사용자, 채널, 내 구성원 상태, 메시지, 파일, 반응, 알림, 세션, 한도 |
| `src/auth.ts` | 티켓·명부 내용과 서명 형식(Ed25519, `SignedBlob`, 서명 글의 맥락 문자열) |
| `src/endpoint.ts` | `endpoint.json` / `app_meta.messenger_endpoint` 형식 |
| `src/http.ts` | 경로 표 `ROUTES`: 메서드, 경로, 인증, 쓰기 여부, AI 능력, 단계, 요청·응답 스키마 |
| `src/ws.ts` | WebSocket 프레임과 이벤트(번호 있는 채널·사용자 이벤트, 일시 이벤트) |
| `src/canonical.ts` | 입력 해시용 정규 JSON과 해시할 글 |
| `src/node.ts` | Node 전용: `computeInputHash`, `fileIdFromRequestId` |

## 가져다 쓰기

- 별칭 `@folio/messenger-protocol`(브라우저에서도 됨)와 `@folio/messenger-protocol/node`(node:crypto). `messenger/tsconfig.base.json`의 `paths`와 `messenger/vitest.config.ts`의 `alias`에 있다. 다른 곳(`cli/`, `app/`)에서 쓰려면 그쪽 tsconfig·vite 설정에 같은 별칭을 더하거나 상대 경로(`messenger/protocol/src/index.ts`)로 가져온다.
- 의존성은 `zod`(4) 하나다. 저장소 루트 `node_modules`의 것을 쓴다.

## 규칙

- `/v1` 안에서는 필드 추가만 한다. 응답 스키마는 모르는 필드를 버리므로 서버가 먼저 필드를 더해도 된다.
- 바꾸면 스냅샷(`test/__snapshots__/protocol.v1.json`)이 실패한다. 의도한 변경이면 `npm --prefix messenger run protocol:snapshot`으로 갱신해 함께 커밋한다.
- 입력 해시: `sha256_hex("<op>\n" + canonical({params, query, body}))`. `op`는 `ROUTES[*].op`. 시험 벡터는 `test/contract.test.ts`. Rust 전송 계층도 같은 값을 내야 한다.

## 시험

```
npm --prefix messenger test          # vitest (messenger/vitest.config.ts)
npm --prefix messenger run typecheck # tsc
```
