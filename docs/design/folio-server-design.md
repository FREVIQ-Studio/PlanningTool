# Folio 서버: Supabase 없이 서버 PC에서 돌리기 (설계)

상태: 오너 승인(2026-12-11), 구현 중(PR 1~5 머지, PR 6 이전 도구).
관련: 이전 리허설 결과 `docs/design/supabase-selfhost-migration.md`(데이터 옮기기 결과는 그대로 쓴다), 메신저 `docs/design/messenger-design.md`, 운영 `docs/design/messenger-operator-guide.md`

## 0. 오너 결정과 이 설계의 전제

- 서버 PC에는 Docker를 쓰지 않는다. 메신저 서버처럼 Windows 서비스로 돌린다. PostgreSQL은 Windows용을 쓴다.
- 인증서는 사설 CA다. 메신저와 같은 Caddy 사설 CA를 앱에 고정한다. 앱은 Rust 로컬 중계를 거쳐 서버에 붙는다.
- 이전 뒤 팀원은 모두 한 번 다시 로그인한다. 비밀번호는 그대로다.
- 데이터는 이 개발 PC에서 받아 준비한 다음 서버 PC에 넣는다.

## 1. 한 줄 요약

앱이 쓰는 Supabase 기능은 좁다. 그래서 DB(스키마, RPC, RLS)는 그대로 PostgreSQL에 두고, Supabase의 HTTP 모양(`/rest/v1`, `/auth/v1`, `/storage/v1`, `/realtime/v1`, `/functions/v1`)만 서버 PC에서 다시 제공한다.

- `/rest/v1`: PostgREST 공식 Windows 빌드를 그대로 쓴다. RPC 107개, 표·뷰 26개의 읽기와 쓰기, RLS가 지금과 똑같이 동작한다.
- 나머지 넷과 앞단 검사: 새 Node 서비스 **FolioServer**가 맡는다. Supabase 게이트웨이(Kong)가 하던 `apikey` 검사도 FolioServer가 하고, `/rest/v1`은 검사 뒤 PostgREST로 넘긴다. 메신저와 같은 빌드(SEA), 같은 서명, 같은 설치기를 쓴다.
- 앱 변경은 `supabase.ts` 한 곳과 Rust 중계다. 앱은 supabase-js를 그대로 쓰고, 나가는 요청만 로컬 중계로 돌린다.

## 2. 지금 앱과 CLI가 쓰는 Supabase 기능 (main 기준으로 셈)

| 기능 | 앱 | pt CLI | 대신할 곳 |
| --- | --- | --- | --- |
| RPC(`rpc()`) | 107개 함수 | `/rest/v1/rpc/*` | PostgREST |
| 표·뷰 읽기(`from().select`, 필터 eq/in/is/contains/or/not/order/limit, 관계 묶음 `profiles!fk(...)`) | 26개 | `/rest/v1/<표>` | PostgREST |
| Auth | signInWithPassword, signUp(가입 코드는 DB 트리거가 검사), updateUser(비밀번호), getSession/getUser, signOut | token(password, refresh_token), verify(magiclink token_hash), user, logout | FolioServer `/auth/v1` |
| Storage(버킷 `attachments`, 비공개, 10MB, png/jpeg/webp/gif/pdf/html) | upload, download, remove | upload, `object/authenticated` 받기, prefixes 삭제 | FolioServer `/storage/v1` |
| Edge Function | messenger-ticket, admin-reset-password, admin-delete-user, cli-login-link | cli-login-link 결과 사용 | FolioServer `/functions/v1`(지금 handler.ts 재사용) |
| Realtime | `change_log` INSERT 구독 1곳(내용은 안 읽고 다시 읽기 신호로만 씀) | 없음 | FolioServer `/realtime/v1`(필요한 부분만) |

DB 쪽에서 Supabase에 기대는 것은 `auth.uid()`(JWT의 sub), `request.headers`, 역할 `anon`·`authenticated`·`service_role`, 스키마 `auth`·`storage`·`extensions`뿐이다. 이미 `scripts/lite/supabase-stub.sql`이 이것을 흉내 내고, pgTAP 895개가 그 위에서 돈다.

## 3. 서버 구성

### 3.1 고른 구성: 메신저와 별도 서비스, 설치·업데이트·백업·Caddy는 공유

```
팀원 앱 ── 로컬 중계(127.0.0.1, 사설 CA 고정) ── 공유기 8443 ── Caddy(사설 CA, 서버 PC)
                                                               ├─ /v1/*, /rtc          → 메신저 서버(기존)
                                                               └─ /rest|auth|storage|realtime|functions/v1/* → FolioServer (127.0.0.1:8090)
                                                                     └─ /rest/v1은 apikey 검사 뒤 → PostgREST (127.0.0.1:3000)
PostgREST, FolioServer ──→ PostgreSQL 17 (127.0.0.1:5432, Windows 서비스)
```

| 서비스 | 내용 |
| --- | --- |
| FolioPostgres | PostgreSQL 17 Windows 바이너리(EDB zip, SHA-256 고정). 127.0.0.1에서만 듣는다. scram 비밀번호 |
| FolioPostgREST | PostgREST 공식 Windows 빌드(버전·SHA-256 고정). 127.0.0.1에서만 듣는다 |
| FolioServer | 새 Node 서비스(SEA). 앞단 검사(apikey), Auth, Storage, Functions, Realtime, `/rest/v1` 전달 |

서비스 시작 순서: FolioPostgres → FolioPostgREST → FolioServer(의존성 등록). 각 서비스는 전용 가상 계정(`NT SERVICE\...`)으로 돌고, 자기 폴더만 쓴다. PostgreSQL 데이터 폴더는 Defender 실시간 검사에서 뺀다(PostgreSQL 권장, 파일 잠금 방지).
| 기존 | Caddy, 메신저 서버, LiveKit |

별도 서비스로 두는 이유는 넷이다.
- 메신저는 SQLite로 이미 운영 중이고 안정적이다. Folio API를 고칠 때마다 채팅이 다시 시작되지 않게 한다.
- 장애를 나눈다. Folio DB가 멈춰도 메신저와 음성은 돈다(반대도 같다).
- 데이터 성격이 다르다. PostgreSQL 백업·복구는 메신저 SQLite와 따로 다뤄야 한다.
- 대신 설치기(fm-*.ps1), 서명(minisign), GitHub 릴리스 업데이트, 메뉴(`messenger.bat`), Caddy와 사설 CA, 암호화 백업(age)은 같이 쓴다. 사람이 다룰 것은 하나로 유지한다.

메신저에 합치면 서비스가 하나 줄고 티켓 발급이 같은 프로세스 안에서 끝난다. 하지만 위 장점을 잃어서 고르지 않았다.

### 3.2 PostgREST를 그대로 쓰는 이유

RLS 규칙을 서버 코드로 옮기지 않는다. 지금 권한 규칙(정책 31개, RLS 표 28개, SECURITY DEFINER RPC, `app.principal()`)은 DB 안에 있다. PostgREST는 요청마다 트랜잭션 안에서 역할을 `authenticated`로 바꾸고 JWT claims를 넣는다. 그러면 DB 규칙이 지금과 똑같이 적용된다.

- 옮겨 쓰면 생기는 위험이 없다. 규칙 수백 줄을 TypeScript로 다시 쓰면 빠뜨림이 생기고, 두 벌을 맞춰야 한다.
- 시험이 이미 있다. pgTAP 895개와 CLI 권한 행렬이 그대로 검증한다(7장).
- 앱의 질의 문법(필터, 관계 묶음)이 100% 맞는다. 직접 흉내 내면 빠진 문법이 하나씩 터진다.
- 대가는 바이너리 하나가 늘어나는 것이다. LiveKit처럼 버전과 해시를 고정해 묶는다. 리허설의 PostgREST는 v14였다. Windows 빌드는 v16.8이므로 앱 질의 호환을 시험으로 확인한다(7장).
- PostgREST 설정: `db-uri`(authenticator, 127.0.0.1), `db-schemas=public`, `db-anon-role=anon`, `jwt-secret`(FolioServer와 같은 HS256 비밀, 파일에서 읽음), `jwt-aud=authenticated`, `server-host=127.0.0.1`, `db-max-rows`는 지금 클라우드 값과 같게. `authenticator`는 `anon`, `authenticated`에만 역할 전환을 허락하고 `service_role`은 주지 않는다.
- 요청 헤더: 마이그레이션 `20261213000001`이 `request.headers`를 읽는다. 중계와 FolioServer는 클라이언트 헤더(`x-pt-*` 등)를 지우지 않고 넘긴다.

## 4. 각 부분 설계

### 4.1 DB

- PostgreSQL 17 + 기본 contrib(pg_trgm, pgcrypto, uuid-ossp, pg_stat_statements)를 쓴다. supabase_vault는 쓰지 않는다(운영 비밀 0개).
- 부트스트랩 SQL `server/db/bootstrap.sql`을 만든다. `supabase-stub.sql`을 운영용으로 키운다.
  - 역할: `authenticator`(로그인, PostgREST 접속용), `anon`, `authenticated`, `service_role`(bypassrls), `folio_server`(FolioServer 접속용)
  - 스키마와 함수: `auth`(users, identities, refresh_tokens, 그리고 `uid()`, `jwt()`, `role()`), `storage`(buckets, objects, `foldername()`), `extensions`
  - 기본 권한을 운영 Supabase와 같게 둔다(리허설 1번 문제의 교훈).
- 그다음 저장소 마이그레이션을 그대로 순서대로 적용한다. 앞으로도 마이그레이션 하나가 클라우드·서버 둘 다에 맞는 형태를 유지한다(이전 기간 동안).
- 실시간 신호: `change_log` AFTER INSERT 트리거가 `pg_notify('folio_change', id)`를 보낸다(새 마이그레이션). 행 내용은 보내지 않는다.

### 4.2 로그인과 세션 (`/auth/v1`, GoTrue 모양의 필요한 부분만)

| 엔드포인트 | 내용 |
| --- | --- |
| `POST /token?grant_type=password` | bcrypt 대조. 운영 해시(`$2a$10$`)를 그대로 받는다(리허설에서 GoTrue 기준 확인, 서버는 bcryptjs로 같은 형식 검증). 성공하면 접근 토큰(JWT HS256, 1시간)과 갱신 토큰 |
| `POST /token?grant_type=refresh_token` | 갱신 토큰 회전(한 번 쓴 토큰은 폐기, 재사용이 보이면 그 세션 전체 폐기) |
| `POST /signup` | 이메일·비밀번호·metadata. `auth.users` INSERT → 기존 트리거가 가입 코드 검사와 프로필 생성. 가입 즉시 확인(운영과 같음) |
| `GET /user`, `PUT /user`(비밀번호 변경) | 비밀번호 변경 시 그 사용자의 다른 세션을 폐기 |
| `POST /logout` | 세션 폐기 |
| `POST /verify`(type=magiclink, token_hash) | CLI 로그인 링크. 일회용, 10분 |

- 접근 토큰 claims: `sub`, `role=authenticated`, `aud=authenticated`, `email`, `session_id`, `exp`, `iat`. PostgREST와 같은 비밀로 서명한다. 비밀은 설치가 만들고 관리자만 읽는 파일에 둔다.
- 공개 키(앱 publishable 키 자리): `role=anon` JWT. 비밀이 아니다(앱 빌드에 들어간다). 모든 요청의 `apikey` 헤더는 이 값이어야 한다(아니면 401). 사용자 권한은 `Authorization: Bearer`로만 정한다.
- **service_role 키는 만들지 않는다.** 클라이언트(앱, CLI, 백업)는 아무도 쓰지 않는다. 관리자 함수와 서버 내부 일은 FolioServer가 자기 DB 역할(`folio_server`)로 직접 DB에 붙어서 한다. 그래서 새어 나갈 만능 키가 없다.
- 응답 모양(auth-js가 읽는 필드):
  - 토큰·가입(자동 확인) 응답: `access_token`, `token_type: "bearer"`, `expires_in`, `expires_at`, `refresh_token`, `user`
  - `user`: `id`, `aud`, `role`, `email`, `email_confirmed_at`, `confirmed_at`, `last_sign_in_at`, `app_metadata`, `user_metadata`, `identities`, `created_at`, `updated_at`
  - 오류: `{ code, error_code, msg }`와 HTTP 상태(400 invalid_credentials, 422 등). 가입 코드가 틀릴 때는 DB 트리거의 `PT403` 메시지를 그대로 보여 준다.
- 가입 metadata(`display_name`, `discipline`, `signup_code`)는 `raw_user_meta_data`로 들어가고, 기존 트리거가 `signup_code`를 지운다.
- 옮길 계정 표: `auth.users`(필요한 열)와 `auth.identities`(6행). 세션과 갱신 토큰은 옮기지 않는다.
- 로그인 제한: 같은 이메일 5회/15분, 같은 IP 30회/15분 실패 시 잠시 막는다(메신저 ratelimit 재사용). 갱신 토큰은 DB에 해시로만 저장한다.
- 시험은 실제 supabase-js(auth-js) 클라이언트와 CLI `session.ts`로 한다.

### 4.3 파일 저장 (`/storage/v1`)

- 파일은 `C:\FolioServer\data\storage\<버킷>\<경로>`에, 메타는 `storage.objects` 행에 둔다. 앱 RPC가 `storage.objects.owner`로 올린 사람을 확인하므로 같은 행 모양을 유지한다.
- 지원하는 엔드포인트(storage-js와 CLI가 실제로 쓰는 것):
  - `POST /object/<버킷>/<경로>`: storage-js는 Blob을 **multipart(FormData)**로 보내고(`cacheControl` 필드 + 파일), CLI는 바이트를 그대로 보낸다. 둘 다 받는다. `x-upsert`를 따른다(앱은 false).
  - `GET /object/authenticated/<버킷>/<경로>`와 `GET /object/<버킷>/<경로>`: 받기
  - `DELETE /object/<버킷>` `{ prefixes: [...] }`: 여러 개 지우기
- 권한 판단은 DB에 맡긴다. 요청마다 트랜잭션에서 `set local role authenticated` + claims를 넣는다. 그러면 지금 Storage 정책 5개가 그대로 적용된다.
- 올리기 순서(원자성):
  1. 크기·MIME을 검사하며 임시 파일에 쓰고 flush한다.
  2. 트랜잭션에서 `insert into storage.objects`를 한다(RLS 통과해야 함).
  3. 임시 파일을 최종 이름으로 바꾼다.
  4. 커밋한다.
  - 3이 실패하면 롤백한다. 4가 실패하면 최종 파일을 지운다.
  - 서버 시작 때와 매일 한 번 맞추기 작업을 한다: 행 없는 파일은 격리 폴더로, 파일 없는 행은 경고로 남긴다.
- 받기: `select`로 행이 보여야 파일을 보낸다. 지우기: `delete ... returning name`으로 지워진 것만 파일을 지운다(파일 삭제 실패는 맞추기 작업이 처리).
- 경로 안전(Windows):
  - 한 번만 디코드한다.
  - 다음을 거부한다: `%`·NUL·제어문자, `:`(대체 데이터 스트림), `\`, 절대 경로, `.`·`..` 조각, 끝의 점·공백, 예약 이름(CON, NUL, COM1 등).
  - 앱이 만드는 경로 형식(`docs/<id>/<uuid>.<ext>`, 이슈 첨부 경로)만 정규식으로 허용한다.
  - 최종 경로를 정규화한 뒤 저장 폴더 안인지 확인한다. 저장 폴더 안에 재분석 지점(심볼릭 링크, junction)이 있으면 서버가 시작하지 않는다.
- 버킷 제한(10MB, MIME 6종)은 서버에서 검사한다.

### 4.4 서버 기능 (`/functions/v1`)

지금 `supabase/functions/*/handler.ts`는 의존성을 주입받는 순수 함수다. FolioServer에서 그대로 불러 쓰고 Deno 전용 `index.ts`만 Node용으로 바꾼다.
- 공통: `apikey` 검사, Bearer 토큰으로 호출자 확인(handler가 이미 함), 본문 64KB 제한, `OPTIONS` 사전 요청과 CORS 헤더(handler의 `CORS_HEADERS`). service 키 대신 서버 내부 DB 역할로 service 전용 RPC를 부른다.
- `messenger-ticket`: 지금 쓰는 Ed25519 개인 키 파일을 그대로 쓴다(오너 결정. 없으면 그때 보고한다).
- `admin-reset-password`, `admin-delete-user`: Supabase admin API 대신 FolioServer의 auth 모듈을 직접 부른다.
- `cli-login-link`: magiclink 해시를 만든다.

### 4.5 실시간 (`/realtime/v1`)

- 앱은 `supabase.channel(...).on('postgres_changes', INSERT change_log)` 한 곳만 쓰고 내용은 읽지 않는다.
- FolioServer가 realtime-js의 Phoenix 프로토콜 중 필요한 부분만 구현한다(앱의 supabase-js 버전에 맞춘 직렬화 vsn).
  - 접속: `/realtime/v1/websocket?apikey=...&vsn=...`. apikey를 검사한다.
  - heartbeat(`phoenix` 토픽)에 응답한다. 응답이 없는 연결은 닫는다.
  - `phx_join`: payload의 `access_token`을 검증한다. `config.postgres_changes`가 `INSERT public.change_log`(filter 없음) 하나일 때만 받는다. 응답 `{status:"ok", response:{postgres_changes:[{id, event, schema, table, filter}]}}`의 순서와 값이 클라이언트 바인딩과 같아야 한다(다르면 클라이언트가 CHANNEL_ERROR로 끊는다). 그 밖의 구독(broadcast, presence, 다른 표)은 오류로 거절한다.
  - `access_token`(토큰 갱신)을 받아 바꾼다. 토큰이 만료되면 채널에 오류를 보내고 닫는다. 클라이언트가 다시 붙는다.
  - `phx_leave`, 연결 끊김, 재접속·재구독을 처리한다.
  - 이벤트: `{event:"postgres_changes", payload:{ids:[구독 id], data:{type:"INSERT", schema:"public", table:"change_log", commit_timestamp, record:{}, columns:[], errors:null}}}`
- DB `LISTEN folio_change` → 유효한 구독자에게 보낸다. 행 내용은 비워 보낸다. 지금 운영도 앱이 내용을 읽지 않고, 내용이 없으니 RLS 판단이 필요 없다.
- 앱 코드는 바꾸지 않는다. 시험은 실제 realtime-js로 하고 재접속·토큰 갱신·서버 재시작을 포함한다.
- 대안: 이 흉내가 예상보다 커지면 앱의 `notificationReads.ts` 한 곳을 짧은 주기 확인(또는 단순 이벤트 스트림)으로 바꾼다. 앱이 내용을 읽지 않으므로 기능 차이는 없다.

### 4.6 앱: Supabase 호출을 Rust 중계로 (범위)

| 곳 | 변경 |
| --- | --- |
| `src-tauri/src/chat/relay.rs`, `mod.rs` | 허용 경로에 `/rest/v1`, `/auth/v1`, `/storage/v1`, `/realtime/v1`, `/functions/v1`를 더한다. 지금은 한 연결에 한 요청(Connection: close)이라 요청마다 TLS 연결을 새로 맺는다. 업스트림 연결 재사용(keep-alive 풀)을 더한다. 중계는 로그인 전에도 떠 있어야 한다. 앱 화면(tauri.localhost)에서 127.0.0.1로 가는 요청은 교차 출처라서 `OPTIONS` 사전 요청이 그대로 지나가야 한다. 10MB 올리기는 스트리밍으로 넘긴다 |
| 서버 연결 정보(부트스트랩) | 지금은 메신저 연결 정보를 Supabase `app_meta`에서 받는다. 이전 뒤에는 Supabase가 서버 PC에 있으므로 로그인 전에 주소와 CA가 있어야 한다. 빌드에 기본 연결 정보(주소, 같은 망 주소, CA 공개 인증서)를 넣는다. 설정에서 `endpoint.json` 가져오기로 바꿀 수 있다(기존 화면 재사용) |
| `app/src/lib/supabase.ts`(공통 파일) | `createClient`에 `global.fetch`(가상 주소를 중계 주소로 바꿔 보냄)와 `realtime.transport`(WebSocket 주소를 중계로 바꿈)를 준다. 중계 주소는 처음 요청 때 한 번 받는다. 세션 저장 키를 새로 바꿔 모두 다시 로그인하게 한다 |
| `scripts/gen-csp.mjs` | 서버 모드에서는 Supabase 원본을 넣지 않는다(이미 127.0.0.1 중계는 허용돼 있다) |
| `app/src/lib/project.ts` | 오프라인 저장 범위 이름을 고정값으로(주소가 중계로 바뀌어도 흔들리지 않게) |
| 빌드 스위치 | `VITE_APP_BACKEND=server|cloud`. 롤백용 0.8.1은 cloud로 빌드한다 |

나머지 화면 코드(107개 RPC, 26개 표, Storage, Auth 호출)는 바꾸지 않는다. 다른 워커와 겹칠 파일은 `supabase.ts`, `project.ts`, Rust `chat/` 정도다. 0.7.1이 머지된 main을 기준으로 한다.

### 4.7 pt CLI

- `cli/src/core/http`에 고정 CA(undici Agent `ca`)와 같은 망 주소 우회를 더한다. 메신저 Rust 쪽과 같은 규칙이다.
- `pt auth login --endpoint <endpoint.json>`으로 주소와 CA를 받는다. `config.ts`의 supabase.co 주소 검사를 서버 주소도 받게 고친다.
- CLI 시험은 지금처럼 PGlite 흉내 서버로 돌고, 추가로 실제 스택(7장)에서 한 번 돈다.

## 5. 설치기와 서버 업데이트

- 지금 메신저 설치기(fm-core/fm-spec/fm-system/fm-ops.ps1)에 Folio 부분을 더한다. 메뉴는 그대로 `messenger.bat` 하나다(이름은 오너가 바꾸고 싶으면 바꾼다).
- 설치 단계에 더할 것:
  - PostgreSQL 바이너리 배치, `initdb`(UTF8, 로케일 C), 서비스 등록
  - 부트스트랩과 마이그레이션 적용
  - PostgREST·FolioServer 설정 파일과 서비스 등록
  - JWT 비밀과 DB 비밀번호 생성(관리자만 읽게 ACL)
  - Caddy 경로 추가
- 새 포트는 밖으로 열지 않는다. 모두 127.0.0.1이고, 밖은 기존 8443 하나다.
- 업데이트: 오너 결정대로 GitHub 릴리스로 한다. 한 묶음에 메신저 서버, FolioServer, PostgREST, 마이그레이션을 넣는다. PostgreSQL 바이너리는 크기가 커서(약 300MB) 처음 설치 때 한 번만 넣는다.
  - 업데이트 순서는 지금 메신저와 같다: 백업 → 서명 확인 → 서비스 멈춤 → 교체 → 마이그레이션 → 시작 → 점검. 실패하면 자동 되돌리기를 한다.
  - Folio DB 마이그레이션이 실패하면 트랜잭션을 되돌리고, 업데이트 전 백업으로 복구한다.
- 릴리스 이름은 지금 `messenger-vX.Y.Z`다. 그대로 둘지 `server-vX.Y.Z`로 바꿀지는 오너가 정한다.

## 6. 백업, 데이터 옮기기, 롤백

### 6.1 백업

- 메신저의 암호화 백업(age, 오너 복구 키)에 넣을 것을 더한다:
  - Folio DB: `pg_dump -Fc`
  - 첨부 폴더
  - JWT 비밀과 PostgREST 설정
- 주기도 메신저와 같다(매일, 업데이트 직전).
- 서버 PC 밖 보관 장소는 오너가 정한다.
- 복구 메뉴는 빈 DB 생성 → 부트스트랩 → `pg_restore` → 첨부 폴더 → 점검 순서로 되살린다. 이전 뒤 한 달 안에 복구 연습을 한 번 한다.

### 6.2 데이터 옮기기 (이 PC에서 준비 → 서버 PC에 넣기)

1. 이 PC에서 클라우드 덤프를 받는다(리허설의 `dump.sh`, 읽기 전용).
   - 앱 스키마 구조와 데이터
   - 계정: `auth.users`에서 필요한 열(id, email, encrypted_password, 확인 시각, metadata, 생성·수정·마지막 로그인 시각, 차단·삭제 표시)
   - 첨부 213개와 메타(`storage-copy.mjs`가 파일로 받도록 바꾼다)
   - 세션과 갱신 토큰은 옮기지 않는다(모두 다시 로그인).
2. 이 PC의 Windows 시험 스택에 넣는다. 점검 스크립트(구조·권한 비교, 행 수, 해시)를 통과하면 **이전 묶음** 하나로 만든다. 묶음은 age로 암호화하고 오너 복구 키로 연다. 비밀번호 해시가 들어 있기 때문이다.
3. 오너가 묶음을 서버 PC로 옮긴다. `messenger.bat` → "Folio 데이터 가져오기"가 빈 Folio DB에 넣고 점검한다.

명령(PR 6, `messenger/server/src/ops/folio-migrate.ts`). 개발 PC에서는 저장소에서 빌드한 `folio-messenger.exe`로 부른다. 결과는 JSON 한 줄이고 비밀은 찍지 않는다.

| 순서 | 명령 | 하는 일 |
| --- | --- | --- |
| 1 | `folio-export-cloud --env-dir <메인 체크아웃> --pg-bin <d> --out <새 폴더>` | `.env.local`의 `SUPABASE_DB_URL`로 붙어 세션 안에서 읽기 전용을 건 뒤 한 스냅숏으로 행 수·마이그레이션·구조·권한 지문·`change_log` 최대 id를 읽는다. 앱 데이터는 `pg_dump --data-only`, 계정·첨부 메타는 필요한 열만 CSV, 첨부는 백업 계정(열람자)으로 받아 해시를 적는다 |
| 2 | `folio-load-export --admin-url-file <f> --pg-bin <d> --export <d> --storage-dir <d> --db <새 DB>` | 부트스트랩·마이그레이션만 한 빈 시험 DB에 한 트랜잭션으로 넣고 점검(행 수, 마이그레이션, 첨부 해시, 구조·권한 지문) |
| 3 | `folio-make-bundle … --recipient <서버 백업 공개 키> --out <새 폴더>` | 점검을 통과한 시험 DB를 `pg_dump -Fc`로 떠서 첨부와 함께 age로 암호화한다. 평문 내보내기 폴더와 시험 DB는 바로 지운다 |
| 4 | `folio-cloud-unchanged --env-dir <d> --export <d>` | 6.3의 4번. 덤프 뒤 클라우드 `change_log` 최대 id가 그대로인지 확인(다르면 종료 코드 5, 1번부터 다시) |
| 5 | 서버 PC `messenger.bat folio-import` | 묶음 풀기 → 해시 대조 → 빈 DB에 되살리기 → 첨부 → 점검 → 이 릴리스의 마이그레이션 → 시작 → 점검 |
| 6 | `node scripts/folio/smoke.mjs --base <FolioServer> --anon-key-file <f> --info <f>` | 실제 supabase-js로 로그인(옮긴 비밀번호 해시), RLS 읽기, 첨부 해시, 세션 갱신, 실시간 구독, 로그아웃 |

관리자 리허설: `messenger/installer/tools/Rehearse-FolioInstall.ps1`이 이 PC에서 실제 서비스로 설치 → 가져오기 → 점검 → 다시 가져오기 거절 → 백업 → 업데이트 → 되돌리기 → 모두 지우기를 한 바퀴 돈다(키트: 배포물 두 개, 리허설 백업 키로 암호화한 운영 사본 묶음).

복구 리허설(운영 서버 PC): `messenger/installer/tools/Test-FolioRestoreDrill.ps1`이 지금 백업 → 최신 백업 검사 → 임시 폴더에 풀기 → Folio DB를 별도 이름으로 되살리기 → 표·행 수·첨부·루트 CA 대조 → 임시 DB·폴더 지우기를 한다. 운영 DB·데이터 폴더·Caddy 데이터는 건드리지 않는다. 마지막에 결과 요약 한 줄(시각, 시험한 백업, 표·행·첨부 수, 실패한 점검 이름)만 운영 Folio DB의 `app.restore_drills`에 적고, 앱의 관리자 > 운영과 `pt admin restore-drill`이 보여 준다. 기록 함수(`app.record_restore_drill`)는 서버 PC의 DB 관리자만 실행할 수 있다. 앱에는 복구를 실행하는 기능이 없다.

### 6.3 다운타임 (약 60분, 읽기는 그동안 됨)

| 순서 | 할 일 | 예상 |
| --- | --- | --- |
| 1 | 클라우드 `min_app_version`을 0.8.0으로 → 0.7.x 앱 읽기 전용 | 1분 |
| 2 | 클라우드 마지막 백업 | 2분 |
| 3 | 덤프, 이 PC 시험 스택에 넣고 점검(구조·권한 비교, 행 수, 첨부 해시), 이전 묶음 만들기 | 10분 |
| 4 | 덤프 뒤 새 쓰기 없음 확인(`change_log` 최대 id) | 1분 |
| 5 | 서버 PC로 옮겨 가져오기, 같은 점검 | 15분 |
| 6 | 서버에서 로그인, 실시간, 첨부, 메신저 티켓, 앱 주요 화면 점검(0.8.0 시험 설치 PC 한 대) | 15분 |
| 7 | 앱 0.8.0 릴리스. 팀원이 업데이트하고 다시 로그인한다. CLI는 `pt auth login --endpoint` | 15분 |

**중단 기준:** 3, 5, 6번의 점검이 하나라도 실패하거나 60분을 넘기면 0.8.0을 올리지 않고 6.4의 첫 줄(클라우드 되돌리기)로 끝낸다. 0.8.0을 올리기 전에는 언제 멈춰도 손실이 없다.

### 6.4 롤백

| 시점 | 방법 | 손실 | 시간 |
| --- | --- | --- | --- |
| 0.8.0 릴리스 전 | 클라우드 `min_app_version`을 되돌린다. 클라우드는 그대로다 | 없음 | 1분 |
| 0.8.0 릴리스 뒤 | 아래 순서 | 없음 | 약 60분 |

0.8.0 릴리스 뒤 롤백 순서:
1. 서버 `min_app_version`을 0.8.1로 올려 쓰기를 멈춘다.
2. 서버 데이터를 떠서 클라우드에 한 트랜잭션으로 다시 넣는다. `rollback-data.sh`를 서버 auth 열(users, identities)에 맞게 고친 것을 쓴다. 클라우드 세션 표는 비운다(모두 다시 로그인).
3. 이전 시각 뒤에 생긴 첨부(`storage.objects.created_at`)만 클라우드로 올린다. 해시로 대조한다.
4. 클라우드의 구조·권한 비교와 행 수 대조를 통과하면 클라우드 `min_app_version`을 0.8.1로 둔다.
5. 앱 0.8.1(cloud 빌드)을 올린다.
- 2~4 중 하나라도 실패하면 클라우드 트랜잭션이 취소되므로 서버를 다시 열고(1번 되돌리기) 원인을 고친다.

클라우드 프로젝트는 이전 뒤 2주 동안 지우지 않는다. 0.8.1(cloud 빌드)은 0.8.0과 함께 미리 빌드·서명해 둔다.

## 7. 시험

| 무엇 | 어떻게 |
| --- | --- |
| DB 규칙(RLS, RPC 권한) | pgTAP 895개를 Windows PostgreSQL + 부트스트랩 위에서 돈다(pgTAP은 SQL 확장이라 파일 복사로 설치). 지금 lite와 원격과 함께 세 번째 대상 |
| HTTP 권한 | CLI 권한 행렬 e2e를 실제 스택(PostgREST + FolioServer)에 한 번 더 돈다. 익명 접근 거부, 다른 사람 첨부 받기 거부, service 경로 차단 |
| supabase-js 호환 | 실제 supabase-js로 Auth 흐름(로그인, 갱신, 비밀번호 변경, 로그아웃, 가입 코드), Storage(올리기·받기·지우기, 크기·MIME 거부), Functions 4개, Realtime 구독을 시험한다 |
| 앱 질의 호환(PostgREST v14→v16) | 앱의 표·뷰 26개 읽기 모양(필터, 정렬, 관계 묶음)을 기록해 실제 스택에서 재생한다. 운영 사본 데이터로 결과를 클라우드와 비교한다 |
| 앱 전체 | 0.8.0 빌드로 이 PC 시험 서버에 붙어 화면 점검(리허설의 app-smoke 확장) |
| 설치기 | Pester(지금 51개)에 Folio 서비스·ACL·Caddy 경로·업데이트·되돌리기 시험을 더한다 |
| 전체 리허설 | 이 PC에서 처음부터: 설치 → 가져오기 → 앱 0.8.0 접속 → 업데이트 → 되돌리기 → 롤백 |

## 8. 단계별 PR과 예상 기간

| PR | 내용 | 예상 |
| --- | --- | --- |
| 1 | DB 부트스트랩, change_log 알림 마이그레이션, Windows PostgreSQL에서 pgTAP 895, PostgREST v16 질의 호환 시험 | 4일 |
| 2a | FolioServer 뼈대: 앞단 검사, `/rest/v1` 전달, Auth 전부(토큰 회전, 가입, magiclink, 제한), supabase-js·CLI 호환 시험 | 7일 |
| 2b | Storage(multipart, 원자성, 맞추기 작업, 경로 안전), Functions 4개 | 6일 |
| 2c | Realtime(Phoenix 부분 구현, 재접속·토큰 갱신 시험) | 4일 |
| 3 | 설치기·서비스·메뉴, 백업·복구(실제 복구 시험), 업데이트·자동 되돌리기(GitHub 릴리스), Pester | 8일 |
| 4 | 앱: Rust 중계 확장(keep-alive, OPTIONS, 스트리밍), 부트스트랩 연결 정보, `supabase.ts`, CSP, 빌드 스위치 | 5일 |
| 5 | CLI: 고정 CA, `--endpoint` | 2일 |
| 6 | 이전 도구(이전 묶음 만들기·가져오기), 이 PC의 Windows 네이티브로 전체 리허설(설치 → 가져오기 → 앱 접속 → 업데이트 → 복구 → 롤백) | 5일 |
| 7 | 보안 검토(Auth, Storage 경로, 중계) | 2일 |
| 8 | 실제 이전(오너 승인 뒤) | 1일 |

합계는 약 9~10주다(한 사람 기준, 검토 대기와 실패 복구 시험 포함). 2a~2c는 각자 PR로 나눠 검토 부담을 줄인다. PR마다 브랜치 → PR → merge commit으로 하고, 머지·배포·릴리스는 승인 전달 뒤에만 한다.

## 9. 위험과 대응

| 위험 | 대응 |
| --- | --- |
| PostgREST v16과 지금 클라우드(v14) 동작 차이 | 7장 질의 재생 시험. 차이가 나면 v14 계열의 Windows 빌드로 고정 |
| GoTrue 흉내의 빠진 동작(토큰 회전, 오류 모양) | 실제 supabase-js로 시험. 앱이 쓰는 흐름만 지원하고 나머지는 명확한 오류 |
| 중계 성능(요청마다 TLS) | keep-alive 풀. 사무실 밖 지연은 0.8.0 전 측정 |
| 서버 PC 한 대 고장 | 매일 암호화 백업, 서버 PC 밖 보관, 복구 연습 |
| 보안: 비밀번호 해시가 담긴 이전 묶음 | age 암호화, 옮긴 뒤 즉시 삭제, 화면·로그에 남기지 않음 |
| 보안: 새 인증 서버 | 로그인 제한, 갱신 토큰 해시 저장·회전·재사용 감지, JWT 비밀 ACL, service_role 키 없음, 127.0.0.1 바인딩, 보안 검토 1회(PR 7) |
| Windows 네이티브 검증 부족(리허설은 WSL Docker였다) | PR 6에서 이 PC의 Windows 서비스로 전체 리허설. 서비스 계정 ACL, 백신, 시작 순서, pg_dump/pg_restore, 디스크 부족을 포함 |
| 클라우드와 서버 두 벌 운영 기간 | 마이그레이션은 둘 다에 맞게 작성, 2주 뒤 클라우드 종료 |

## 10. 오너가 정할 것

1. 서비스 구성: 메신저와 별도 서비스(추천) 또는 메신저 서버에 합치기
2. 권한 규칙: DB(RLS)에 그대로 두고 PostgREST를 쓰기(추천) 또는 서버 코드로 옮기기. 옮기면 4주 이상 더 들고 규칙을 두 벌 맞춰야 한다
3. 서버 연결 정보: 앱 빌드에 넣기(추천, 팀원 할 일 없음) 또는 첫 실행 때 `endpoint.json` 가져오기
4. 릴리스 이름: `messenger-vX.Y.Z` 그대로 또는 `server-vX.Y.Z`
5. 서버 PC 밖 백업 장소

## 11. 검토 기록

Codex(gpt-6-luna) 검토(2026-12-11)에서 받은 지적과 반영:

| 지적 | 반영 |
| --- | --- |
| apikey 검사와 PostgREST 설정(anon 역할, JWT 비밀, 역할 전환)이 빠졌다 | 3.1 구성도, 3.2 설정, 4.2 apikey 규칙 |
| 가입·토큰 응답 모양이 구체적이지 않다 | 4.2 응답 필드 표 |
| Realtime 구독 id 협상, 재접속, 토큰 갱신 | 4.5 프로토콜 세부와 대안 |
| Storage 원자성, Windows 경로 안전, multipart 업로드, `object/authenticated` 경로 | 4.3 |
| identities 이전, service 권한 경계 | 4.2(identities 이전, service_role 키 없음), 4.4 |
| Functions의 apikey, 본문 제한, CORS | 4.4 |
| Windows 네이티브 검증, 다운타임·롤백 추정, 중단 기준 | 3.1 서비스 운영, 6.3(60분, 중단 기준), 6.4 순서, PR 6 |
| 일정이 낮다 | 8장(9~10주, PR 2 분할, 보안 검토 추가) |
