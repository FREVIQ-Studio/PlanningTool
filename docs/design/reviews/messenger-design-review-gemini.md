# Folio 메신저 설계서 검토 (Adversarial Review)

- 검토 대상: `docs/design/messenger-design.md` (v0.1 초안, `main` `252e0b1` 기준)
- 고정 전제(재논의하지 않음): 슬랙형 기능, 상시 가동 Windows PC 자체 호스팅(Supabase 비사용), 기존 포트 포워딩 활용(터널·DDNS·PC 꺼짐 제외), 10~15명 팀 규모.
- 검토 범위: 실제 저장소 코드와의 정합성, 인터넷 노출 서버 보안, 실시간 프로토콜 정확성, 데이터 모델·한국어 검색, 백업·복구, 마이그레이션·서버 업데이트, MVP 차단 누락 요소, 10~15명 규모 대비 과잉 설계·공수 현실성, 16장 미결 사항(O-1~O-15) 권장안.

---

## 검토 요약 (심각도 분포)

| 심각도 | 건수 | 핵심 영역 |
| --- | --- | --- |
| **blocker** | 5 | 인증 유예 우회(24h), WS 재연결/복구 `event_id` 역전, 비인증 WS DoS·NAT 자가 차단, MVP 25MB 다운로드 경로 부재, 권한·딥링크 취약점 |
| **major** | 11 | 기존 코드 오기 3건(`AiCapsDialog`/`vite.config`/`pt` 오류·가림), `change_log` 폭풍, 첨부 스푸핑·`MpCmdRun` 경합, 한국어 2글자 검색 결함, 세션·`seq`·안 읽은 수 드리프트, 백업/Credential 스코프, 릴리스·서명·롤백, MVP 누락, 공수·과잉 설계 |
| **minor** | 4 | 0.5.5 재사용 범위 과장, 채널명 은닉 충돌·`export` 모호성, 스키마 누락 열·하트비트, 세부 오기·N+1 |

---

## Blocker (설계 수정 없이 0/1단계 착수 불가)

### [B-1] "Supabase 장애 시 24시간 유예"가 비활성화·AI 능력 회수를 최대 24시간 우회하게 만듦 + 서명 명부(`directory`) 리플레이·누락
- **해당 절**: 5.3, 5.4, 10.3, 16장 O-4
- **문제점**:
  1. 메신저 서버는 Supabase로 나가는 연결이 없으므로(3.3) **Supabase가 실제로 장애인지, 아니면 악의적 클라이언트/`pt` 스크립트가 단순히 30분 재확인을 안 보내는 것인지 구분할 수 없다.** 따라서 5.4의 "재확인을 못 해도 마지막 확인 뒤 24시간까지 유지"는 곧 **비활성화된 사용자나 능력 회수된 AI가 30분 갱신만 무시하면 24시간 동안 기존 권한을 그대로 행사할 수 있음**을 뜻한다. "비활성화 반영 최대 30분"은 정상 앱이 순순히 재확인할 때만 성립한다.
  2. 관리자 화면(`AdminUsersPage.tsx`)에서 `set_user_status` 뒤 메신저 강제 로그아웃을 부른다고 했지만, `pt admin user status`(CLI), `admin-delete-user`, `admin-reset-password`(`must_change_password=true`), `set_user_role`, `set_ai_delegate`, `set_ai_grants_admin` 경로가 모두 빠져 있으며, 관리자의 메신저 호출이 실패하면 두 시스템 상태가 갈라진다.
  3. 5.3의 서명 명부(`directory`)에는 **단조 증가 시각/버전 검증(`issued_at` 비교)**이 명시되지 않아 오래된 서명 명부를 재전송(replay)해 이미 비활성화된 계정을 `active`로 되돌릴 위험이 있다. 또한 명부에 `must_change_password`, AI `delegate_of`, AI `chat.*` 능력이 빠졌고, 명부로 `disabled`가 반영됐을 때 해당 사용자의 기존 세션·WebSocket을 즉시 끊는 규칙도 없다.
- **구체적 수정안**:
  1. 서버 측 강제 재확인 만료(`reverified_at` 상한)를 사람 계정은 **2~4시간**, AI 계정 및 `chat.admin` 보유 세션은 **30분(유예 없음)**으로 줄인다.
  2. 서명 `directory`에 `dir_issued_at`(단조 증가 검사, 이전 시각이면 무시)과 함께 `status`, `role`, `must_change_password`, AI 계정의 `delegate_of`·`chat_caps`를 포함한다(10~15명 규모라 페이로드가 수 KB에 불과하다). 명부 갱신으로 `status !== 'active'`, `must_change_password === true`, 위임자 무효화, `chat.*` 축소가 감지되면 **메신저 서버가 즉시 해당 사용자 세션을 폐기하고 WebSocket을 4001/4003으로 닫는다.**
  3. 5.3의 티켓 1회용 `jti`는 메모리가 아니라 SQLite `used_tickets(jti PRIMARY KEY, exp_at)`에 저장해 서버 재시작·크래시를 통한 리플레이를 막고, `aud`는 클라이언트 입력이 아니라 Edge Function 환경 변수(`MESSENGER_AUD`)로 고정하며 서명 알고리즘을 **Ed25519**로 명시한다.
  4. `set_user_status`뿐 아니라 `admin-delete-user`, `admin-reset-password`, `set_user_role`, `set_ai_delegate`, `set_ai_grants_admin` 성공 후(앱·CLI 양쪽)에도 메신저 세션 무효화/재동기화를 트리거한다.

### [B-2] 실시간 이어 받기(`ready` ↔ 재전송 ↔ 실시간) 경합과 백업 복구 후 `last_event_id` 역전 영구 정지
- **해당 절**: 7.2, 7.4, 7.5, 12.2
- **문제점**:
  1. **재전송 중 실시간 이벤트 역전·유실**: 7.2는 `ready(last_event_id: 18260)` 뒤에 `18235..18260`을 재전송한다. 만약 재전송 SQLite 조회와 전송 도중에 새 이벤트 `18261`이 실시간 브로드캐스트되어 먼저 소켓에 들어가면, 클라이언트는 7.4 규칙("마지막으로 적용한 번호 이하 무시")에 따라 `18235..18260`을 **전부 조용히 버린다.** 반대로 재전송이 끝난 뒤에 구독을 걸면 그사이 발생한 `18261`이 영구 유실된다.
  2. **`resync_required` ↔ `GET /v1/sync` 스냅샷 경계 부재**: 7.5(4번)에서 `GET /v1/sync`가 `sync_event_id`를 돌려준다는 규정이 없다. 동기화 HTTP 왕복 중에 들어온 이벤트가 안 읽은 수에 중복 합산되거나 누락된다.
  3. **백업 복구 후 클라이언트 영구 정지**: 12.2 절차로 1~24시간 전 백업을 복구하면 서버의 `max(events.id)`가 `20,000 → 19,500`으로 되돌아간다. 클라이언트가 들고 있던 `last_event_id: 20000`으로 이어 받기를 요청하면 서버는 `id > 20000`이 0건이라 `resumed: true`를 반환하고, 클라이언트는 이후 새로 생기는 **500건(`19,501~20,000`)을 "이미 적용한 번호 이하"로 판정해 전부 무시**한다.
  4. **오프라인 중 채널 추방 누락**: 전역 `events`를 현재 구성원 자격으로만 필터링해 재전송하면, 오프라인 중 비공개 채널에서 추방된 사용자는 자신의 `member.left` 이벤트마저 받지 못해 로컬 사이드바에 유령 채널이 남는다.
- **구체적 수정안**:
  1. 소켓별 **재전송 버퍼 상태 머신**을 도입한다: `hello` 검증 직후 소켓을 `REPLAYING` 상태로 등록해 실시간 이벤트를 메모리 큐에 적재 → DB에서 `id > last_event_id`를 `hi`까지 읽어 전송 → 큐에서 `id > hi`만 순서대로 비운 뒤 `LIVE` 상태로 전환. 클라이언트는 `ready.last_event_id`가 아니라 실제 적용 완료한 이벤트의 `id`로만 커서를 올린다.
  2. `GET /v1/sync`는 단일 SQLite 읽기 트랜잭션에서 실행해 `sync_event_id`와 `instance_epoch`를 함께 반환한다. 클라이언트는 `resync_required` 수신 시 `GET /v1/sync` 완료 후 `resume: { epoch, last_event_id: sync_event_id }`로 이어 받는다.
  3. `workspace`에 `instance_epoch`(초기화·복구 때마다 새 UUID 발급)를 두고, `resume.epoch !== server.epoch` 또는 `resume.last_event_id > server.max_event_id`이면 무조건 `resync_required`를 반환해 클라이언트 커서를 초기화한다.
  4. `events` 표에 `target_user_id` 열을 추가해 `member.left`(추방/탈퇴 본인), `read.updated`, `notification` 같은 사용자 귀속 이벤트는 채널 구성원 여부와 무관하게 해당 사용자에게만 전달·재전송되게 한다.

### [B-3] 비인증 WebSocket 슬롯 고갈 DoS 및 사무실 공용 NAT에서 IP 15분 차단이 팀 전체를 잠금
- **해당 절**: 4.4, 7.2, 11.1, 11.3
- **문제점**:
  1. **비인증 WS 슬롯 고갈**: 11.3의 WebSocket 전체 상한이 200개이고, 7.2는 업그레이드 후 5초 안에 `hello` 프레임으로 인증한다. 인터넷에 열린 포트에서 외부 공격자가 `/v1/ws` 연결 200개만 열고 5초간 침묵(반복)하면 **인증 한 번 없이 200개 슬롯이 가득 차 팀 전체가 실시간 연결에서 차단**된다. (`Origin` 검사는 CLI 때문에 미전송을 허용하므로 비브라우저 공격자에게 무력하다.)
  2. **공용 NAT 자가 차단**: 4.4에 따르면 팀원 여러 명이 서버 PC와 같은 공유기/사무실 공인 IP 뒤에 있다. 서버 재시작(1012)이나 회선 순단 직후 15명의 앱 + CLI가 동시에 재연결·`/v1/meta`·`/v1/auth/ticket`·`/v1/ws`를 호출하면 **동일 공인 IP에서 수 초 만에 30건/분을 초과해 11.3 규칙("반복하면 15분 차단")이 사무실 전체를 15분간 잠근다.**
- **구체적 수정안**:
  1. **비인증(pre-hello) 연결 풀과 인증 완료 연결 풀을 분리**한다: 비인증 대기는 전역 최대 20개·IP당 최대 3개·`hello` 타임아웃 3초로 제한하고, 인증 통과 후에만 본 풀(200개)로 승격한다.
  2. IP 기반 자동 차단은 **인증 실패(서명 오류·잘못된 경로·401/403) 횟수 기준**으로만 적용하고, 정상 요청률 제한은 사무실 NAT(15명 × 재연결 버스트)를 감안해 IP당 분당 120건 이상으로 잡되 엄격한 한도는 **인증된 `user_id` 단위**로 건다.
  3. Caddy는 `header_up X-Real-IP {remote_host}`로 단일 피어 IP를 덮어쓰고, Node는 소켓 `remoteAddress === '127.0.0.1'`일 때만 `X-Real-IP`를 신뢰한다(클라이언트가 조작 가능한 `X-Forwarded-For` 체인을 파싱하지 않는다).

### [B-4] 1단계 MVP의 25MB 일반 파일 내려받기 경로가 기존 Tauri 코드와 충돌해 동작 불가
- **해당 절**: 6.5, 6.6 (2장 포함)
- **문제점**:
  - 1단계 MVP의 파일 상한은 **25MB**이며(6.6), 이미지 외 일반 파일(PDF·ZIP·문서 등)도 허용한다(11.4).
  - 그런데 실제 코드(`src-tauri/src/lib.rs:133`)의 `cache_put`은 **10MB 초과 시 즉시 에러(`"첨부가 너무 큽니다"`)를 반환**하며, `app/src/lib/native.ts:40`은 `Array.from(new Uint8Array(...))`로 전체 바이트를 JSON 숫자 배열로 직렬화해 IPC로 넘긴다(25MB 파일은 WebView 메모리를 150~200MB 이상 점유).
  - `src-tauri/src/lib.rs:219-253`의 `save_export` 역시 UTF-8 `String` 전용이며 확장자를 `md|html|csv|json|ics`로만 제한한다.
  - 6.5가 "10MB 넘는 파일은 2단계에서 Rust가 디스크로 바로 받는다"고 미뤘는데, 1단계에서 10~25MB 일반 파일을 캐시·저장하는 경로가 비어 있다.
- **구체적 수정안**:
  1. 1단계에서 이미지 캐시(`cache_put`)는 10MB 이하 이미지/썸네일에만 사용하고, 일반 파일 다운로드(10~25MB 포함)는 2단계로 미루지 말고 **1단계에서 Rust 커맨드 `chat_download_file`**(인증 토큰은 Rust 인자 또는 메모리 전달, 허용 호스트를 빌드 시 고정된 `VITE_MESSENGER_URL` origin으로 검증, 다운로드 폴더로 스트리밍 저장 후 탐색기 표시)을 넣거나, MVP 파일 상한을 **10MB**로 맞추고 25MB/200MB를 2단계로 넘긴다.

### [B-5] 권한 모델 허점: AI의 무단 DM 개설 모순, 교차 채널 주입 미검증, `planningtool://cli-login` 딥링크 악용 위험
- **해당 절**: 6.2, 6.5, 10.2, 10.3, 11.1, 11.2
- **문제점**:
  1. **AI DM 권한 모순**: 10.3(615행)은 "비공개 채널과 DM은 **사람이 초대한 곳만** 읽는다"고 선언했지만, 10.2(582행)는 `chat dm open <사용자>`에 AI 능력 `chat.write`를 허용한다. 이대로면 AI 계정이 사람의 초대 없이 임의 팀원에게 DM을 열어 발화할 수 있다.
  2. **스레드·첨부 교차 채널 주입 검증 누락**: 메시지 전송 시 `thread_root_id`가 동일 채널의 최상위 메시지인지(`channel_id` 일치 & `thread_root_id IS NULL`), 첨부할 `file_id`가 **본인이 업로드했고 아직 다른 메시지에 붙지 않았으며(`message_id IS NULL`) 차단되지 않았는지** 검증하는 규칙이 6.2/11.2에 없다. 누락되면 비공개 채널 파일의 UUID를 공개 채널 메시지에 붙여 탈취할 수 있다.
  3. **비구성원 멘션 알림 누출**: 6.2(330행)는 서버가 본문에서 멘션을 추출한다고만 적었다. 비공개 채널에서 해당 채널 구성원이 아닌 사용자의 `@[이름](uuid)`를 넣었을 때 `mentions`·`notification` 생성을 막는 검증이 없으면 비구성원에게 비공개 채널 알림/메타데이터가 샌다.
  4. **`planningtool://cli-login` 딥링크 악용**: 11.1(643행)은 메시지 링크로 `https`와 `planningtool://`을 허용한다. 그런데 실제 앱(`app/src/lib/native.ts:80-95`)의 `planningtool://` 스킴은 공유 코드(`open/...`)뿐 아니라 **CLI 로그인 승인 창을 띄우는 `planningtool://cli-login?port=...&state=...&code=...&server=...`** 도 처리한다. 메신저에서 `planningtool://`을 OS 오프너로 넘기면 채팅방 링크 클릭만으로 CLI 로그인 승인 다이얼로그를 유도할 수 있다.
- **구체적 수정안**:
  1. AI 계정은 신규 DM 생성을 금지한다(`chat dm open`은 사람이 이미 열어 둔 기존 DM 조회만 허용, 없으면 `PT403`).
  2. 메시지 생성 트랜잭션에 ① `thread_root.channel_id === channel_id && thread_root.thread_root_id === null`, ② `file.uploader_id === actor.id && file.message_id === null && file.scan_status === 'clean'`, ③ 멘션 대상 사용자가 **해당 채널의 현재 구성원**일 것(비구성원 멘션은 알림·배지 미생성)을 불변식으로 못 박고 11.2 독립 기대표 테스트에 넣는다.
  3. 채팅 본문의 `planningtool://`은 절대 외부/OS 오프너로 넘기지 않고, `MarkdownView.tsx:124-129`처럼 **`parseDeepLink()` → `parseShareCode()`가 성공한 공유 코드(`open/<코드>`)만 인앱 라우터 `nav()`로 이동**시킨다.

---

## Major (구현 전 반드시 보완 필요)

### [M-1] 기존 코드 오기 1: `AiCapsDialog.tsx`와 `cli/src/commands/admin.ts`의 AI 능력 하드코딩 + `chat.admin` 기본 자동 부여 위험
- **해당 절**: 10.3, 9.3
- **문제점**:
  - 10.3(614행)은 "`app.ai_capabilities()`에 세 값을 더하고, 관리 화면(AI 능력)에 **그대로 나온다**"고 주장한다.
  - 실제 코드 확인 결과:
    - `app/src/v050/AiCapsDialog.tsx:10-31`은 20개 능력을 `AI_CAPS` 상수로 **하드코딩**하고 있다. `app.ai_capabilities()`만 바꿔서는 UI에 절대 나오지 않으며, 오히려 관리자가 `AiCapsDialog`에서 "모두 허용"(`setSel(AI_CAPS.map(c => c.key))`)을 누르면 `AI_CAPS`에 없는 `chat.*` 능력이 **조용히 회수**되는 버그가 발생한다.
    - `cli/src/commands/admin.ts:10, 122`도 `CAPS` 배열을 하드코딩해 `pt admin ai-caps set --grant chat.write`를 입력 단계에서 거부한다.
    - `supabase/migrations/20261213000002_cli_ai_grants.sql:337-349`의 `trg_ai_default_grants()`는 신규 AI 계정 생성·승인 시 `app.ai_capabilities()`의 **모든 항목을 자동 부여**한다. `chat.admin`을 여기에 넣으면 새로 승인하는 AI 계정마다 타인 메시지 삭제·전체 내보내기·세션 강제 폐기 권한(`chat.admin`)이 기본으로 붙는다.
- **구체적 수정안**:
  - 9.3 수정 목록에 `app/src/v050/AiCapsDialog.tsx`와 `cli/src/commands/admin.ts`를 추가(또는 서버에서 `app.ai_capabilities()`를 반환해 동기화).
  - `trg_ai_default_grants()`에서 `chat.admin`(및 필요 시 `chat.manage`)은 기본 자동 부여 대상에서 제외하고 사람 관리자가 명시적으로 부여하도록 바꾼다. 기존 AI 계정에 대한 백필 정책(`chat.write`만 부여 등)도 마이그레이션에 명시한다.

### [M-2] 기존 코드 오기 2: `vite.config.ts` `envPrefix`가 `VITE_MESSENGER_URL`을 차단 + 빌드 스크립트 연쇄 누락
- **해당 절**: 4.5, 9.3
- **문제점**:
  - 4.5(234행)는 환경 변수 `VITE_MESSENGER_URL`을 도입하고 `scripts/gen-csp.mjs`만 언급하며, 9.3(559행)도 `gen-csp.mjs`만 수정 대상으로 적었다.
  - 실제 코드 확인 결과:
    - `vite.config.ts:31`: `envPrefix: ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_APP_']`. **`VITE_MESSENGER_URL`은 허용 접두사가 아니라 Vite 빌드에서 `import.meta.env`로 전달되지 않고 조용히 버려진다.**
    - `scripts/tauri-build.mjs:12-26`: `VITE_SUPABASE_URL`만 읽어 `cspFor()`에 넘기고 `PLANNINGTOOL_CSP_URL`만 설정한다.
    - `scripts/gen-csp.mjs:9, 19`: `https://<ref>.supabase.co` 정규식만 허용하고 `--verify`도 `PLANNINGTOOL_CSP_URL`만 검증한다.
    - `scripts/build-cli-sea.mjs:23-30`: `defaultServer()`가 `VITE_SUPABASE_URL`·`VITE_SUPABASE_PUBLISHABLE_KEY`만 `__PT_DEFAULT_SERVER__`에 박는다(4.5가 말한 "`pt`에 기본값 `chat_url` 넣기"가 동작하려면 이 파일도 수정 필요).
- **구체적 수정안**:
  - 환경 변수 이름을 기존 허용 목록에 맞는 `VITE_APP_MESSENGER_URL`로 정하거나 `vite.config.ts` `envPrefix`에 `VITE_MESSENGER_URL`을 추가한다.
  - `scripts/gen-csp.mjs`, `scripts/tauri-build.mjs`, `scripts/build-cli-sea.mjs`, `scripts/check-secrets.mjs`(빌드 산출물 검사에 메신저 관련 비밀 패턴 추가)를 모두 9.3 변경 목록과 0단계 검증에 명시한다.

### [M-3] 기존 코드 오기 3: `pt` 오류 본문 형식 불일치 및 `redact()`의 메신저 토큰 누출
- **해당 절**: 7.1, 10.1
- **문제점**:
  - 7.1(403행)은 오류 본문을 `{ code: "PT409", reason, message, details }`로 두고 "`pt`의 오류 대응표를 그대로 쓴다"고 한다.
  - 실제 `cli/src/core/errors.ts:58-72`(`fromServer`)는 PostgREST 형식(`details`가 **JSON 문자열**이고 그 안에 `reason`이 들어 있음)만 파싱한다(`if (typeof d !== 'string' || !d) return undefined`). 메신저 서버가 최상위 `reason`과 객체형 `details`를 돌려주면 `fromServer()`가 **`reason`과 `details`를 모두 버려 `PT409(request_id_reused)`가 `REQUEST_ID_REUSED`로 매핑되지 않는다.**
  - 또한 `cli/src/core/envelope.ts:26-36`(`redact`)의 `SECRET_KEYS`에는 `session_token`·`ticket`이 없고, 문자열 패턴 가림도 JWT(`eyJ...`)와 `sb_secret_`만 잡는다. 무작위 불투명 메신저 토큰은 `redact()`를 그대로 통과할 수 있다.
- **구체적 수정안**:
  - `cli/src/core/errors.ts`의 `fromServer()`가 객체형 `details`와 최상위 `reason`도 함께 수용하도록 확장한다(기존 PostgREST 문자열 `details` 하위 호환 유지).
  - `cli/src/core/envelope.ts`의 `SECRET_KEYS`에 `session_token|ticket`을 추가하고, 메신저 HTTP 클라이언트가 현재 세션 토큰·티켓 문자열을 `secrets[]`로 `redact()`에 반드시 넘기며, 불투명 토큰에 고정 접두어(예: `fm_sess_...`)를 붙여 정규식·`check-secrets`로도 탐지 가능하게 한다.

### [M-4] 티켓 발급 한도를 `cli-login-link` 패턴(`change_log`)으로 구현하면 Supabase Free DB 폭증 + 전 팀원 Realtime RPC 폭풍
- **해당 절**: 5.3, 5.4
- **문제점**:
  - 5.3은 `app_messenger_ticket_check`의 시간당 발급 한도와 구조를 `cli-login-link`에 맞춘다고 한다.
  - 실제 `app_cli_login_check`(`20261213000002_cli_ai_grants.sql:423-429`)는 `public.change_log`에 `app.log()`로 행을 써서 한도를 센다.
  - 메신저는 15명이 앱·CLI로 **30분마다** 티켓을 재발급한다(하루 수백 건, 연 15만~25만 건). 이를 `public.change_log`에 쓰면 ① Supabase Free 500MB DB와 이력 화면(`v_change_log`)이 오염되고, ② 결정적으로 **`app/src/lib/notificationReads.ts:65-67`이 `public.change_log`의 모든 `INSERT`를 Realtime으로 구독해 전 팀원 앱에서 `get_sync_state` RPC를 재호출**하므로, 누군가 30분마다 티켓을 갱신할 때마다 15명 전원에게 Realtime 이벤트·RPC 폭풍이 발생한다.
- **구체적 수정안**:
  - `app_messenger_ticket_check`는 절대 `public.change_log`에 쓰지 않는다. `app.ai_write_ticks`와 같은 별도 일시 테이블 `app.messenger_ticket_ticks(uid, issued_at)`(2시간 초과분 확률적/주기적 정리, `BACKUP_TABLES` 제외)로만 한도를 계산한다.

### [M-5] 첨부 보안의 허점: 클라이언트 썸네일 스푸핑, 텍스트 실행파일 확장자 누락, `MpCmdRun` 경합 및 `quarantine/` 악성파일 보관
- **해당 절**: 6.5, 11.4
- **문제점**:
  1. **시각 스푸핑·레이아웃 DoS**: 6.5는 서버가 이미지를 해석하지 않고 클라이언트가 올린 썸네일·너비·높이를 그대로 저장한다. 악의적 클라이언트(또는 CLI)가 정상 썸네일에 전혀 다른 원본 이미지를 붙여 위장하거나, `width/height`를 비정상 값으로 보내거나, 썸네일 자리에 비이미지 데이터를 넣을 수 있다.
  2. **매직 바이트 판별의 한계**: 11.4는 "확장자가 아니라 앞부분 바이트로 판별"하고 실행 파일 계열(`bat, cmd, ps1, js, vbs` 등)을 거부한다고 한다. 그러나 `bat/cmd/ps1/js/vbs/svg/html`은 모두 **평문 텍스트**라 앞부분 바이트로는 `text/plain`과 구별되지 않는다.
  3. **`MpCmdRun` 동기 스캔과 실시간 감시의 충돌**: `NT SERVICE\FolioMessenger` 가상 서비스 계정에서 업로드마다 `MpCmdRun.exe`를 동기 스폰하면 건당 1~5초 지연·CPU 스파이크가 생길 뿐 아니라, `tmp\`에 Defender 실시간 보호가 켜져 있으면 파일 작성 직후 실시간 감시가 비동기로 잠그거나 삭제해 `MpCmdRun`·`rename()`에서 간헐적 `EBUSY/ENOENT` 장애가 난다.
  4. **`quarantine/` 폴더의 불필요한 위험**: 스캔에서 차단된 업로드를 서버 디스크 `quarantine\`에 남겨 둘 이유가 없다.
- **구체적 수정안**:
  1. 1단계 MVP에서는 **클라이언트 썸네일 업로드를 제거**한다(이미지가 이미 WebP 2560px 이하로 압축·로컬 캐시되므로 원본 WebP를 `loading="lazy"`로 바로 표시하면 충분하다). 굳이 썸네일이 필요하면 2단계에서 별도 저권한 워커나 검증된 디코더로 서버가 직접 생성한다.
  2. 파일 검증은 **확장자 차단 목록(이중 확장자·제어문자·유니코드 RLO 제거 포함) + 매직 바이트 일치 검사**를 둘 다 수행하고, 이미지로 선언된 파일은 PNG/JPEG/WebP/GIF 매직 바이트 + 헤더 크기 파싱(디코딩 없이 20줄로 폭·높이 상한 검증)으로 방어한다.
  3. 업로드 스캔은 Defender 실시간 보호에 맡기거나(파일 닫기 후 존재·읽기 재확인) 비이미지 위험 확장자(`zip`·문서 등)에만 비동기 큐로 `MpCmdRun`을 제한 실행하고, **차단 시 `quarantine\`에 보관하지 말고 즉시 삭제 후 `sha256`·업로더만 `audit_log`에 남긴다.** (0단계에서 `NT SERVICE\FolioMessenger` 계정의 `MpCmdRun` 실행 가능 여부를 반드시 검증.)

### [M-6] 한국어 검색 설계의 구조적 결함: 2글자 핵심 어휘·복합어에서 FTS5 `trigram` 무력화 + 멘션 UUID 색인 오염
- **해당 절**: 6.4
- **문제점**:
  1. **게임 개발팀 핵심 검색어의 대다수가 2글자다**: `전투`, `장비`, `스킬`, `버그`, `보스`, `퀘스트`, `패치`, `빌드`, `밸런스`, `UI`, `QA`, `HP`. 6.4는 1~2글자를 `LIKE` 풀스캔으로 넘기고 3글자 이상만 FTS5 `trigram`을 탄다.
  2. **공백 포함 복합어 실패**: `"전투 버그"`(5글자)나 `"UI 개선"`(5글자)을 `length >= 3`으로 FTS 구문 검색하면 인접한 `"전투 버그"`만 맞고 `"전투 중 버그 발생"`은 안 나온다. 반대로 공백으로 쪼개 AND 검색하면 두 토큰 다 2글자라 `trigram`을 전혀 타지 못하고 결국 1년 치 `LIKE` 스캔으로 떨어진다.
  3. **원문 `body` 색인 오염**: `messages.body`에는 `@[김기획](550e8400-...)`와 `#[전투](c:12)`가 들어 있다. 원문을 그대로 `messages_fts`에 넣으면 UUID 조각이 검색에 걸리고 `"김기획 확인"` 구문 검색이 깨진다.
  4. **FTS5 문법 오류·소프트 삭제 유령 행**: 사용자 검색어에 `"`, `*`, `-`, `:` 등이 들어가면 FTS5 구문 에러가 나며, 소프트 삭제 시 `messages_fts`에서 행을 `DELETE`하지 않으면 색인에 빈 행이 남는다.
- **구체적 수정안**:
  - 0단계부터 **`trigram` 대신 공백·구두점 정규화 + 2글자 바이그램 토큰 생성 열(`search_tokens`) + FTS5 `unicode61`**(또는 한국어 2-gram + 영숫자 접두어)로 설계한다. 구현은 20줄 수준이며 `"전투"`, `"보스 패턴"`, `"DataTable"` 모두 30만 건에서 10ms 내외로 응답한다(1글자 쿼리만 최근 기간 `LIKE` 폴백).
  - `messages`에 멘션/채널 ID를 제거한 `search_text`를 두고, 검색어 토큰은 FTS5 큰따옴표 이스케이프, `LIKE`는 `ESCAPE '\'` 처리, 소프트 삭제 트리거는 `messages_fts`에서 해당 rowid를 완전 삭제한다.

### [M-7] 실시간 프로토콜·데이터 모델 정합성 구멍 (세션 증식, 스레드 `seq`, 안 읽은 수 드리프트, 멱등성 충돌)
- **해당 절**: 5.4, 6.2, 6.3, 7.3, 7.6
- **문제점**:
  1. **30분 재확인 엔드포인트 누락**: 5.4가 "30분마다 새 티켓을 낸다"고만 적고 기존 `POST /v1/auth/ticket`을 쓰면 8시간마다 세션 16개가 쌓이거나, 기존 세션을 폐기할 때 활성 WebSocket이 30분마다 끊긴다.
  2. **스레드 답글의 `seq` 할당 모호성**: 6.2는 모든 메시지에 채널별 `seq`를 부여한다고 했고, 6.3은 답글이 안 읽은 수를 올리지 않는다고 한다. 답글도 `channels.last_seq`를 올리면 `last_seq > last_read_seq` 비교가 거짓 안 읽음(false unread)을 유발하고, 채널 타임라인 페이지네이션(`before_seq`)에 구멍이 생긴다.
  3. **클라이언트 안 읽은 수·멘션 수 드리프트**: 6.3은 동기화 이후 앱이 이벤트로 더하고 뺀다고 한다. 그러나 메시지 삭제(`message.deleted`) 페이로드에 `seq`, `author_id`, `thread_root_id`, `mentioned_me`가 없으면 안 읽은 수 차감이 불가능하고, 메시지 수정(`message.updated`)으로 `@나`가 새로 추가되거나 제거됐을 때 멘션 수·알림 처리 규칙도 없다.
  4. **이중 멱등성 충돌 및 기존 의미 오기**: 7.6은 메시지 전송은 `client_msg_id`, 나머지는 `x-pt-request-id` + `receipts`를 쓰고, 10.2(600행)는 `--request-id`를 둘 다에 보낸다. 같은 `client_msg_id`로 **다른 본문/채널**을 보냈을 때 `request_id_reused` 검증이 빠져 있으며, 기존 `app.request_receipts`(`20261213000001_cli_receipts_via.sql:61-63`)는 중복 시 `PT409(duplicate_request)` 오류를 내는 반면 7.6은 성공(`duplicate: true`)을 반환하면서도 "[기존 의미와 같음]"이라 적었다. 또한 업로드 재시도 시 이전 업로드가 실패·차단된 상태인데 "이미 있음"으로 통과할 위험이 있다.
- **구체적 수정안**:
  1. `POST /v1/auth/reverify`(현재 세션 Bearer + 새 티켓)를 분리해 세션 토큰과 WS를 유지한 채 `reverified_at`·프로필·능력만 갱신한다.
  2. 채널 `seq`는 **최상위 메시지(`thread_root_id IS NULL`)에만** 발급하고(`channels.last_seq`는 최상위 전용), 스레드 답글은 `seq = NULL`, `id` 순으로 조회한다.
  3. `message.deleted`에 `{ id, channel_id, seq, author_id, thread_root_id }`를 포함하고, 수정 시 멘션 증감 정책(수정으로 추가된 멘션은 알림 발송 여부 포함)을 명시하며, `mark-read` 응답에 서버 계산 `{ unread_count, mention_count }`를 돌려줘 드리프트를 자가 치유한다.
  4. 모든 쓰기(메시지 포함)의 멱등성을 `receipts(user_id, request_id, op, input_hash, status_code, response_json)` 하나로 통일하고(`client_msg_id`는 `x-pt-request-id`의 별칭), 중복 시 200 `{ duplicate: true, ...saved_response }` 반환을 명시적 계약으로 문서화한다. 업로드는 `scan_status === 'clean'` + `sha256` 일치 시에만 멱등 재사용한다.

### [M-8] 백업·복구 정합성 및 Windows 자격 증명 관리자 계정 스코프 불일치
- **해당 절**: 12.1, 12.2
- **문제점**:
  1. **Windows 자격 증명 관리자 계정 불일치**: 12.1은 백업 암호를 Windows 자격 증명 관리자에 둔다고 했고, 3.4는 서버 서비스를 `NT SERVICE\FolioMessenger`로 돌린다. Windows 자격 증명 관리자는 **Windows 사용자 프로필 단위**로 격리되므로, 예약 작업이 `SYSTEM`이나 다른 서비스 계정으로 돌면 오너 계정에 저장한 백업 암호를 읽지 못한다.
  2. **DB–파일 백업 순서·야간 정리 경합**: 12.1은 DB는 매시간 로컬·매일 외부, 파일은 매일 증분 백업한다. 파일 동기화가 DB 스냅샷보다 먼저 돌거나, 백업 도중 야간 파일 정리(6.5)가 돌면 복구된 DB가 가리키는 파일이 백업에 없는 깨진 스냅샷이 만들어진다.
  3. **외부 보관처 파일 암호화 모호성**: 12.1 표는 DB에만 "암호화"를 적고 파일은 `sha256` + manifest라고만 적어 외부 클라우드/NAS에 평문 파일이 올라갈 여지가 있다.
  4. **백업 시각 기록 경로 부재**: 12.1(719행)은 "백업이 끝나면 서버에 시각을 기록 → 3일 넘으면 홈에 경고"라고 했지만, 예약 작업 스크립트가 어떤 인증으로 메신저 서버에 시각을 기록하는지(장기 admin 토큰 없이), 그리고 기존 3일 경고(`Layout.tsx:67-74`, Supabase `get_admin_badges`)와 어떻게 합칠지 빠져 있다.
  5. **복구 시 세션 잔존 및 FTS5 무결성 미검사**: 12.2는 "세션은 모두 폐기되어"라고만 적었지 복구 스크립트가 `DELETE FROM sessions; DELETE FROM used_tickets;`를 실행한다는 명시가 없고, `PRAGMA integrity_check`만으로는 FTS5 가상 테이블 손상을 못 잡는다.
- **구체적 수정안**:
  1. 백업 예약 작업의 실행 계정을 명확히 정하고(전용 로컬 백업 계정 또는 `NT SERVICE\FolioMessenger` + `backup-crypto`의 DPAPI/자격 증명 접근을 0단계에서 검증), `D:\FolioMessengerData` ACL을 맞춘다.
  2. 일일 백업 순서를 **① 야간 정리 잠금 → ② SQLite 온라인 스냅샷 → ③ 스냅샷의 `files` 표에 참조된 모든 파일(없는 것만) 암호화 복사 → ④ manifest 작성·복호화 검증 → ⑤ 외부 업로드**로 고정한다.
  3. 백업 완료 시각은 백업 스크립트가 로컬 파일 `D:\FolioMessengerData\backups\last_backup.json`에 원자적으로 쓰고, 메신저 서버가 `/v1/admin/stats`에서 이를 읽어 반환하게 한다(불필요한 admin 토큰 제거). `Layout.tsx`는 관리자일 때 메신저 백업 경고를 별도 배너 또는 기존 배너에 합쳐 표시한다.
  4. `messenger-restore.ps1`는 복구 직후 `PRAGMA integrity_check` + `INSERT INTO messages_fts(messages_fts) VALUES('integrity-check')`, `DELETE FROM sessions; DELETE FROM used_tickets;`, 그리고 `workspace.instance_epoch` 재발급을 강제한다.

### [M-9] 서버 업데이트의 GitHub `releases/latest` 충돌, 서명 검증 수단 누락, 롤백 시 WAL 손상 위험
- **해당 절**: 2장, 11.5, 12.4
- **문제점**:
  1. **앱 자동 업데이트 파괴 위험**: 12.4는 "`folio-messenger_<버전>_x64.zip`을 Folio 릴리스에 함께 올린다. 서버 버전은 앱 버전과 따로 센다"고 한다. 그러나 실제 `src-tauri/tauri.conf.json:48`은 `https://github.com/FREVIQ-Studio/PlanningTool/releases/latest/download/latest.json`을 바라본다. 서버 핫픽스를 별도 릴리스로 올리면서 `latest`로 표시하면 `latest.json`이 없어져 **전 팀원의 Folio 앱 자동 업데이트가 깨진다.**
  2. **PowerShell의 minisign 검증 수단 부재**: 12.4의 `messenger-update.ps1`이 서명을 검증한다지만 Windows/PowerShell에는 minisign 검증기가 기본 탑재되어 있지 않다. 어떤 도구/키 형식으로 검증하는지 명시가 없다.
  3. **롤백 스냅샷 시점과 `-wal`/`-shm` 잔존**: 12.4(744행)는 `스냅샷 → 서비스 중지 → 교체 → 시작` 순서다. 스냅샷과 서비스 중지 사이 메시지가 롤백 시 유실되고, 실패 후 `messenger.db`만 되돌리면서 실패한 마이그레이션이 남긴 `messenger.db-wal`·`-shm`을 지우지 않으면 SQLite가 WAL을 재적용해 DB가 깨진다.
  4. **Node SEA(80~100MB) 미서명 바이너리 Defender 오탐**: 코드 서명 인증서 없이 빌드된 SEA 실행 파일은 Windows Defender가 차단·격리할 빈도가 높다.
- **구체적 수정안**:
  1. 서버 전용 릴리스는 태그를 `messenger-vX.Y.Z`로 분리하고 GitHub에서 **절대 `latest`로 지정하지 않는다**(업데이트 스크립트는 GitHub Releases API에서 `messenger-v*`만 조회).
  2. 서명 검증은 기존 Tauri minisign 키를 재사용하되 `folio-messenger.exe --verify-sig <zip> <sig> <pubkey>`(Node 26 내장 `node:crypto` Ed25519로 minisign 포맷 검증 40줄) 또는 번들된 `minisign.exe`로 구체화한다.
  3. 업데이트 순서를 **`서비스 중지 → messenger.db 오프라인 사본 생성 → 바이너리 교체 → 서비스 시작 → /healthz 확인 → 실패 시 서비스 중지 + (-wal/-shm 삭제) + 사본 복원`**으로 고친다.

### [M-10] MVP를 실제로 막는 클라이언트·운영 누락 사항 3건
- **해당 절**: 4.5, 5.4, 9.1, 1.3
- **문제점**:
  1. **로그아웃·계정 전환 시 메신저 세션/WS 미정리**: `app/src/auth/AuthProvider.tsx:146-157`의 `signOut()`은 Supabase 세션과 오프라인 캐시만 지운다. 메신저 WS 종료, `POST /v1/auth/logout`, `secure_delete`로 메신저 토큰 삭제, 메모리 상태 초기화 연계가 설계에 전혀 없다.
  2. **Supabase 장애 콜드스타트 시 메신저 탭 증발**: 4.5는 `app_meta.features.messenger`가 켜져야 탭을 보이게 한다. 그런데 `AuthProvider.tsx:63-76, 136-140`을 보면 Supabase가 끊긴 상태에서 앱을 켜면 `cold` 프로필로 진입해 `authorized === false`가 되고 **`meta`(`app_meta`)가 `null`이라 메신저 탭이 사라진다.** 5.4의 "Supabase 장애 시 유예"와 12.3의 "Folio 본체 오프라인과 독립"이 앱 재실행 한 번으로 깨진다.
  3. **초기 부트스트랩 채널·공개 채널 탐색 UI 누락**: 빈 DB 첫 구동 시 기본 채널(`#일반`/`#공지`) 자동 생성·신규 팀원 자동 가입 여부, 아직 가입하지 않은 공개 채널을 찾아 들어가는 "채널 찾아보기" 화면이 9.1과 6.2에 없다.
- **구체적 수정안**:
  1. `AuthProvider.signOut()`과 `onOfflineRevoked` 훅에 메신저 로그아웃·WS 종료·토큰 삭제 콜백을 연결한다.
  2. `features.messenger` 값을 마지막 확인 시각과 함께 로컬(오프라인 프로필 캐시)에 보관해 Supabase 콜드스타트 오프라인 중에도 메신저 탭이 유지되게 한다.
  3. 서버 초기 마이그레이션/부트스트랩에 기본 공개 채널(`#일반`, `is_default=true`) 생성 및 첫 로그인 자동 가입 규칙을 추가하고, 9.1 사이드바에 "채널 찾아보기 / 만들기" 모달을 1단계 MVP에 명시한다.

### [M-11] 1단계 MVP 공수(15~20 작업일) 과소 산정 및 10~15명 팀 대비 과잉 설계
- **해당 절**: 1.3, 3.3, 6.5, 10.2, 11.4, 15.1
- **문제점**:
  - **공수 과소 산정**: 15.1은 서버(6~8일) + 앱 UI(5~7일) + `pt chat`/MCP(2~3일) + 운영 스크립트(2일) = **15~20 작업일**로 잡았다. 그러나 실제 MVP 범위에는 ① 서버 API 25+개·WS 재전송 상태 머신·티켓 Edge Function·pgTAP·파일 스캔·FTS5·권한 매트릭스(**실제 10~14일**), ② 가상 스크롤 채팅 목록·점프(`?m=`)·스레드 우측 패널·멘션/채널/`[[` 자동완성·코드블록·이미지 변환·공유 코드 카드·문서/이슈 공유 메뉴·통합 배지/토스트·관리자/설정 화면 3곳(**실제 10~15일**), ③ CLI 20+ 명령·MCP·e2e(**실제 4~6일**), ④ Windows 서비스 계정 ACL·Caddy ACME·암호화 백업/복구·서명 업데이터·실기 검증(**실제 4~5일**)이 전부 들어 있다. 현 범위 그대로면 **현실 공수는 28~40 작업일**(원안의 1.5~2배)이다.
  - **10~15명 팀 대비 과잉 설계 항목**:
    1. **Node SEA 안의 `worker_threads` 검색 스레드(3.3)**: SEA 번들 안에서 `new Worker(path)`는 별도 스크립트 추출이나 `eval: true`가 필요해 패키징 장애원만 되고, 10~15명 규모(실제 일 150~400건 수준)에서 바이그램 FTS5 동기 읽기는 <10ms다.
    2. **클라이언트 썸네일 생성·이중 업로드(6.5)**: 보안 위험([M-5]) + 구현 복잡도만 늘린다.
    3. **모든 업로드의 `MpCmdRun` 동기 스캔 + `quarantine/`(11.4)**: 팀 내부 인증 업로드에 과도한 지연·장애 위험.
    4. **MVP에 포함된 `pt chat` 20+ 명령과 `chat.manage`/`chat.admin` 전체(10.2)**: MVP 성공 조건("팀 전원이 일주일 업무 대화")에 `chat admin export/settings/stats`, `chat channel archive/kick`, `chat refs`는 불필요하다.
    5. **MVP에 포함된 `[[` 자료 고르기, 문서/이슈의 "메신저로 보내기", `Ctrl+K` 메시지 검색, 검색 필터 5종, 프로토콜 JSON Schema 스냅샷 CI(1.3, 9.1, 9.2, 14장)**.
- **구체적 수정안**:
  - **15~20 작업일을 지키려면 1단계 MVP에서 아래를 2단계로 이동**한다: `worker_threads`(영구 제거), 클라이언트 썸네일(제거), `[[` 자료 고르기·자료에서 공유 메뉴·`Ctrl+K` 통합, 검색은 키워드+채널 필터만, `pt chat`은 핵심 10개 명령(`status`, `channel list/join`, `read`, `thread get`, `send`, `edit`, `delete`, `search`, `unread`, `inbox`, `mark-read`, `file upload/get`) + `chat.write`만 넣고 `chat.manage`/`chat.admin`/`refs`는 2단계로.
  - 반대로 현 MVP 범위를 유지한다면 15.1 공수를 **28~40 작업일**로 현실화한다.

---

## Minor (구현 품질·명확성을 위해 정리할 사항)

### [m-1] 0.5.5 댓글 컴포넌트 재사용 범위 과장
- **해당 절**: 9.1
- **문제점**:
  - 9.1(530행)은 "메시지 서식은 댓글과 같은 부분 집합이다: 굵게, 기울임, 취소선, 코드, **코드 블록**, 링크(https만)"라고 썼지만, 실제 `app/src/v055/richText.tsx:17-26`에는 **코드 블록(` ``` `) 파서가 없다**(인라인 `` `code` ``만 지원). 또한 `@[채널](channel)`, `@[여기](here)`, `#[이름](c:12)`, `planningtool://` 링크도 없고, `v055/MessageList.tsx`는 비가상화 DOM에 인라인 스레드·`"삭제된 댓글입니다."` 하드코딩 구조여서 메신저의 가상 스크롤·우측 스레드 패널에는 핵심 유틸(`continues`, `fmtDay`, `Composer` 껍데기)만 부분 재사용 가능하다.
- **구체적 수정안**:
  - 9.1에 "0.5.5의 `Composer`·`MentionInput`·`richText`를 기반으로 코드 블록·채널/여기 멘션·`#채널`·공유 코드 파서를 확장하고, 가상 스크롤 목록과 우측 스레드 패널은 메신저 전용으로 새로 만든다"로 명확히 적는다.

### [m-2] 공개·비공개 채널 이름 전역 유일 제약과 11.2 은닉 원칙 충돌 + `export` 범위·소유자 고아화
- **해당 절**: 6.2, 10.2, 11.2, 11.6
- **문제점**:
  - 6.2는 채널 이름이 공개·비공개 통틀어 유일하다고 했고, 11.2(4번)는 비공개 채널 존재를 알려 주지 않는다고 한다. 누군가 공개 채널을 만들 때 비공개 채널과 같은 이름이면 중복 오류로 존재가 노출된다.
  - 11.6(701행)은 "관리자 API는 구성원이 아닌 비공개 채널·DM 본문을 주지 않는다. 내보내기는 A 등급이고 감사 로그에 남는다"고 병기해 **`chat admin export`가 비구성원 비공개 채널·DM을 포함하는지 제외하는지 모호**하다.
  - 비공개 채널의 유일한 `owner`가 탈퇴·비활성화·삭제되면 그 채널의 초대·보관 권한이 영구히 잠긴다.
- **구체적 수정안**:
  - 슬랙처럼 이름 공간을 공유하되 "채널 생성 시 이름 충돌은 슬랙과 같은 의도된 예외"로 11.2에 명시(또는 보관된 채널 이름 재사용 규칙 + Unicode NFC 정규화 명시).
  - `chat admin export`는 기본으로 공개 채널 + 본인 참여 채널만 내보내며, 전체 백업 복원 외에 관리자 API로 타인 DM을 뽑지 않는다고 못 박는다(O-5 연계).
  - 비공개 채널 마지막 `owner`가 비활성화/삭제되면 `admin`이 본문 열람 없이 새 `owner` 지정 또는 채널 보관만 할 수 있는 관리 RPC를 둔다.

### [m-3] 6.2 표·7장 프로토콜의 소소한 누락 항목
- **해당 절**: 6.2, 7.2, 7.8, 8.1
- **문제점**:
  1. 8.1(484행)은 "메신저 알림 설정은 메신저 서버에 저장한다"고 했지만 6.2 표 목록에 `user_prefs` 테이블/열이 빠져 있다.
  2. 7.2는 `heartbeat_ms: 25000`만 있고 몇 회 무응답 시 소켓을 끊는지(타임아웃) 규정이 없다.
  3. 7.8 접속 상태("연결 있음=온라인, 끊긴 뒤 30초 유지")에서 `pt chat listen` 같은 CLI 연결도 사람을 온라인으로 표시할지 불명확하다.
  4. `messages`의 `client_msg_id`는 시스템 메시지(`kind='system'`)일 때 `NULL` 허용임을 명시해야 한다.
- **구체적 수정안**:
  - `user_prefs`, `used_tickets`를 6.2에 추가하고, 하트비트 타임아웃(예: 2회 미응답 = 50~60초 후 강제 종료), 접속 상태는 `client.kind === 'app'` 연결만 반영함을 명시한다.

### [m-4] 문서 내 소소한 코드·설계 오기 및 성능 주의점
- **해당 절**: 4.4, 8.1, 9.1, 9.2
- **문제점**:
  1. 8.1(484행): "설정(내 정보 → 알림)" → 실제 `DesktopNotificationSettings`는 `/me`(`MePage.tsx`)가 아니라 `/settings`(`SettingsPage.tsx:24`)에 있다.
  2. 9.1(514행): `Layout.tsx`에 Ctrl+7 추가 시 `app/src/components/Layout.tsx:88`의 `/^[1-6]$/` 정규식 수정이 필요하다.
  3. 9.2(538행): `app/src/lib/shareCode.ts:12-22`의 `parseShareCode()`는 문자열에서 **첫 번째 코드 1개만** 추출한다. 메시지 한 줄에 `DOC-12@v3`, `ISSUE-311`이 같이 있으면 전역 추출 함수(`extractShareCodes`)가 새로 필요하며, 카드 메타 조회를 메시지별로 날리면 N+1로 Supabase Free 연결/전송량을 낭비한다.
  4. 9.3(561행): "새 RPC는 `01_permissions.test.sql`과 `scripts/backup-tables.mjs`에 맞춘다" → `backup-tables.mjs`는 테이블 대상이며, `01_permissions.test.sql`에도 `service_role` 전용 함수 테스트(29행 패턴)를 추가해야 한다.
- **구체적 수정안**:
  - 위 4곳의 경로·함수 요구사항을 반영하고, 공유 코드 카드는 화면에 보이는 고유 코드들을 배치(또는 React Query 키 공유 + `staleTime: 5m`)로 조회한다.

---

## 16장 오너 결정 대기(O-1~O-15) 권장 의견

| ID | 권장안 | 근거 |
| --- | --- | --- |
| **O-1** (런타임) | **Node.js(TS) + 내장 `node:sqlite`** (단, `worker_threads` 제거) | 현재 워크스페이스 Node v26.13.0의 `node:sqlite`에 FTS5와 `backup()`이 이미 내장되어 있어 네이티브 바인딩(`better-sqlite3`) 부담 없이 `messenger/protocol` zod 계약과 vitest e2e를 공유할 수 있음. 단, 0단계에서 SEA 내 `node:sqlite` 또는 100MB SEA의 Defender 오탐이 걸리면 즉시 Rust(axum + rusqlite)로 전환. |
| **O-2** (주소·포트) | **전용 도메인 + 외부 443 (TLS-ALPN-01)** | 비표준 포트는 DNS-01 API 토큰을 서버 PC에 보관해야 해 공격면이 커지고 외부 Wi-Fi/방화벽에서 막히기 쉬움. CSP에 박히는 값이므로 처음부터 팀 도메인(연 2만 원 미만)으로 고정 권장. |
| **O-3** (로그인 연동) | **A2 서명 티켓(Ed25519)** | 인터넷 노출 PC에 Supabase JWT(A1)를 흘리면 메신저 침해가 Folio 본체(기획서·관리자 RPC) 침해로 직결됨. [B-1]의 `aud` 고정·`jti` DB 저장·`reverify`를 붙여 A2 채택 강권. |
| **O-4** (유예·비활성화) | **원안(24h) 수정 → 사람 2~4시간, AI/`chat.admin` 30분(유예 없음)** | [B-1]대로 서버가 Supabase 장애를 자가 판별할 수 없어 24시간 유예는 곧 24시간 권한 회수 우회 창구가 됨. 서명 명부에 상태·AI 능력 포함 시 다른 팀원 갱신으로 수 분~30분 내 전파 가능. |
| **O-5** (기록 정책) | **삭제 시 본문 즉시 삭제 + 수정 이력은 2단계(또는 비공개) + 관리자 API 타인 DM 열람/내보내기 금지** | 10~15명 팀에서 수정 원문 공개는 MVP 공수만 늘리고 심리적 부담이 큼. 관리자 API는 `export` 포함해 비구성원 DM·비공개 채널 본문을 주지 않는 일관된 경계가 안전. |
| **O-6** (파일 정책) | **MVP 10~25MB / 전체 50GB / 무기한 보존, 200MB 원본은 기존 NAS·드라이브 링크 유지** | 가정/사무실 회선 업링크와 백업 용량을 고려하면 PSD·FBX·영상 같은 200MB 원본은 메신저에 안 싣는 편이 운영 부담을 크게 줄임. (MVP 25MB 채택 시 [B-4] Rust 다운로드 커맨드 필수.) |
| **O-7** (AI 범위) | **공개 채널 읽기 + 비공개/DM은 사람 초대 전용(AI `dm open` 금지) + 사람 세션 `--include-dm` + 시간당 60건** | [B-5]·[M-1] 반영: AI의 선제 DM 개설 금지 및 `chat.admin` 기본 자동 부여 제외를 전제로 권장안에 동의. |
| **O-8** (채널 생성·viewer) | **생성 `editor` 이상, `viewer` 읽기·쓰기 허용** | 10~15명 내부 팀에서 `viewer`가 채팅을 못 쓰면 메신저 도입 목적이 깨짐. 원안 동의. |
| **O-9** (앱 꺼짐·모바일) | **첫 실행 시 자동 실행 권유 + 휴대폰 알림은 3단계** | 1단계 범위 통제가 최우선. 추후 필요하면 3단계에서 ntfy(본문 제외 "새 멘션 1건")가 가장 저비용·저위험. |
| **O-10** (백업 보관처) | **서버 PC 밖 1곳(NAS 또는 클라우드)에 DB+파일 전부 클라이언트 암호화 후 저장** | [M-8] 반영: 오너 비밀번호 관리자 + 오프라인 비상 사본에 암호 보관, 외부 보관처는 추가 전용 권한 권장. |
| **O-11** (서버 업데이트) | **오너 수동 명령 1줄(`messenger-update.ps1`), 퇴근 후/새벽 실행** | 단일 서버에서 야간 자동 업데이트는 마이그레이션 실패 시 아침 업무 마비 리스크가 큼. 수동 + 원클릭 롤백이 훨씬 안전. |
| **O-12** (병행·가져오기) | **1~2주 병행, 과거 대화 가져오기 없음** | 일회성 마이그레이션 도구 대비 효용이 낮음. 원안 동의. |
| **O-13** (읽음 표시) | **넣지 않음** | 소규모 팀에서 이벤트 부하·프라이버시 부담 대비 효용이 낮음. 원안 동의. |
| **O-14** (전용 PC·망 분리) | **전용 PC + 공유기 VLAN/게스트망 분리 강력 권장** | 인터넷 포워딩 PC를 일상 업무/웹브라우징과 겸용하면 악성코드·랜섬웨어 시 서버와 백업이 동시 위험. |
| **O-15** (저장소·장기 방향) | **같은 저장소(`messenger/`), Folio 본체는 Supabase 유지** | `messenger/protocol` 공유와 단일 CI/e2e가 이 아키텍처의 핵심 이점. 원안 동의. |

---

## 종합 판정

**판정: 조건부 승인 (Revise Before Phase 0/1)**

전반적인 큰 방향—자체 Node(TS)+SQLite 단일 프로세스, Caddy TLS 종료, Supabase 비밀을 서버 PC에 두지 않는 서명 티켓(A2) 모델, HTTP 쓰기 + WebSocket 수신 분리, Folio 기존 인프라(`pt.v1`, `ai_grants`, 트레이·토스트, 공유 코드) 재사용—은 10~15명 팀과 오너의 고정 전제에 **매우 합리적이고 잘 맞는 설계**다.

다만 **현재 초안 그대로 구현에 들어가면** ① 24시간 인증 유예 우회 및 비인증 WS DoS·NAT 자가 차단([B-1], [B-3]), ② 실시간 재전송 경합과 백업 복구 후 클라이언트 영구 정지([B-2]), ③ 25MB 다운로드 경로 누락([B-4])과 AI DM·`planningtool://cli-login` 취약점([B-5]), ④ 실제 코드와 다른 전제(`AiCapsDialog`·`vite.config.ts`·`pt` 오류 파서·`change_log` Realtime 폭풍, [M-1]~[M-4])에서 반드시 막힌다.

**권고 순서**:
1. 위 **Blocker 5건과 Major [M-1]~[M-9]를 설계서 v0.2에 반영**해 계약을 고정한다.
2. **1단계 MVP 범위를 [M-11]대로 슬림화**(또는 공수를 28~40 작업일로 재산정)한 뒤 0단계 검증을 시작한다.
3. 0단계 통과 조건에 ① SEA 내부 `node:sqlite` + Defender 반응, ② `NT SERVICE\FolioMessenger` 계정의 백업 자격 증명·파일 접근, ③ 10~25MB 파일 내려받기, ④ 복구 후 `instance_epoch` 재동기화를 추가하면 안전하게 1단계로 넘어갈 수 있다.
