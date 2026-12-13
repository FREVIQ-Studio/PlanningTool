# Folio 자체 호스팅 이전·음성 채팅·채널 종류 설계 (selfhost-voice-design)

- 버전: **v0.2** (2026-12-11). 기준: `main` 472996e (앱 0.6.2, 마이그레이션 49개).
- v0.2 바뀐 점: Codex(gpt-6-luna) 검토 반영(`reviews/selfhost-voice-review-codex.md`). 운영 DB 크기·버전을 읽기 전용으로 재서 다운타임을 다시 셈. 포트를 줄임(모든 HTTPS를 기존 8443 한 포트에서 경로로 나눔). 복원 경로와 테스트 경로를 나눔. 백업 형식을 `pg_dump -Fc` + `pg_restore`로 고정. WSL 자동 시작을 서비스로 바꿈. TURN 판단과 실패 시나리오를 적음.
- 오너 요청(Orca 항목 139):
  1. Supabase에 있는 것(DB·스키마·뷰·RLS, Auth 계정, Storage 첨부, Realtime, `app_meta`)을 **전부 팀 서버 PC로 옮기고**, 끝나면 Supabase 클라우드는 쓰지 않는다.
  2. **음성 채팅**(디스코드 음성 채널처럼 들어가면 바로 대화).
  3. 메신저 채널을 **종류별로 나눈다**: 일반 채팅형 / 포스트형(포럼) / 음성.
  4. 서버 PC 사양은 충분하다. 공유기에서 포트를 더 열어도 된다. 열 포트는 정확히 목록으로 낸다.
- 표기: **[결정]** 오너 결정, **[기존]** 이미 배포된 규칙, **[제안]** 이 문서의 권장안(오너 확인 필요), **[확인]** 리허설이나 서버 PC에서 확인할 것, **[완료]** 구현·시험됨.
- 관련 문서: [messenger-design.md](messenger-design.md)(메신저 서버·Caddy·백업), [messenger-operator-guide.md](messenger-operator-guide.md)(서버 PC 운영).

---

## 0. 요약

1. **Supabase는 공식 self-host 묶음(Docker Compose)을 서버 PC의 WSL2 안에서 돌린다** [제안]. DB 스키마·RPC·RLS·뷰, 앱의 `supabase-js` 호출, `pt`의 PostgREST 호출, Edge Function 4개가 **고치지 않고** 옮겨 간다. 메신저 서버(Node + SQLite)에 합치는 안은 RPC·RLS를 전부 다시 써야 해서 택하지 않는다(2장).
2. **앱은 "로컬 중계"로 서버 PC에 붙는다** [제안]. 서버 PC 인증서는 메신저와 같은 Caddy 사설 CA다. WebView2는 그 CA를 믿지 않으므로 앱의 Rust 쪽이 `127.0.0.1`에 중계를 열고, WebView는 거기로 보낸다. 중계는 **새로 만드는 코드**다(메신저의 고정 CA 검증·내부 주소 우회만 재사용). 음성 신호에서 먼저 쓰고, 이전 때 Supabase 경로를 더한다(3장).
3. **음성은 LiveKit 서버(Windows용 실행 파일)를 서버 PC에 서비스로 둔다.** 입장 토큰은 메신저 서버가 채널 권한을 확인하고 발급한다 [완료]. 신호는 기존 8443의 `/rtc` 경로, 음성 데이터는 UDP 7882, UDP가 막힌 망은 TCP 7881. TURN은 1단계에 두지 않는다(4장).
4. **채널은 `mode`(chat·forum·voice)를 갖는다** [완료, PR #31]. 포스트형은 "제목 있는 최상위 메시지 + 그 스레드 = 댓글"로 지금 스레드 구조를 그대로 쓴다. 음성 채널은 메시지가 없고 참여자 목록만 있다(5장).
5. **공유기에서 새로 열 포트는 둘이다**: TCP 7881, UDP 7882(음성). Folio 데이터와 음성 신호는 이미 열린 TCP 8443을 경로로 나눠 쓴다(6장).
6. **백업은 기존 메신저 백업 서비스(age 암호화 → Google Drive)에 Folio DB 덤프와 Storage 파일을 더한다.** 이전 직전 클라우드 전체 백업을 따로 받아 둔다. 복구 리허설을 한 번 해서 결과를 남긴다(7장).
7. **이전은 쓰기 정지 → 덤프·복원 → Storage 복사 → 검증 → 서명 릴리스 공개 순서다.** 운영 데이터가 작아(DB 36MB, 첨부 213개 27MB, 사용자 6명) 쓰기 정지는 **약 45분~1시간**으로 본다. 릴리스 공개 전에는 클라우드 쓰기 정지만 풀면 되돌아간다(8~10장).
8. **릴리스 순서** [제안]: 0.7.0(채널 종류 + 음성, 데이터는 아직 클라우드) → 오너 승인 → 0.8.0(데이터 서버 전환). 이유는 11장.

---

## 1. 지금 구조 (운영 값은 2026-12-11 읽기 전용으로 잼)

| 항목 | 지금 | 이전 뒤 |
| --- | --- | --- |
| DB | Supabase 클라우드 Postgres **17.12**. DB 36MB(가장 큰 표 `doc_revisions` 2.7MB). 마이그레이션 49개. 쓰기는 `SECURITY DEFINER` RPC, 읽기는 `security_invoker` 뷰 + RLS [기존]. 확장: pg_trgm, pgcrypto, uuid-ossp, pg_stat_statements, supabase_vault | 서버 PC WSL2 안의 self-host Postgres 17 |
| Auth | GoTrue. 사용자 6명, 모두 email 방식, 비밀번호 해시 bcrypt(`$2a$`). 승인제 가입, 관리자 비밀번호 재설정(Edge Function) | self-host GoTrue. 해시·사용자 ID를 그대로 옮긴다 |
| Storage | 버킷 `attachments` 하나(비공개, 10MB, png·jpeg·webp·gif·pdf·html). 객체 213개, 27MB | self-host Storage API(파일 백엔드, WSL 볼륨) |
| Realtime | `supabase_realtime` 발행에 `public.change_log` 하나. 앱 알림이 구독(`app/src/lib/notificationReads.ts`) | self-host Realtime |
| Edge Function | `admin-delete-user`, `admin-reset-password`, `cli-login-link`, `messenger-ticket`. 쓰는 환경 변수: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `MESSENGER_TICKET_PRIVATE_KEY`, `MESSENGER_TICKET_KID`, `MESSENGER_AUD` | self-host edge-runtime(`functions` 서비스) |
| 앱 주소 | 빌드 때 `VITE_SUPABASE_URL`을 굽고 CSP `connect-src`를 그 주소로 고정 [기존] (`scripts/gen-csp.mjs`). WebView 페이지 주소는 `http://tauri.localhost` | 빌드에 서버 PC 주소·CA를 굽고 WebView는 로컬 중계로 보낸다(3장) |
| 메신저 | 서버 PC `FolioMessenger`(Node SEA + SQLite), Caddy 8443 사설 CA, 매일 age 암호화 백업 [기존] | 그대로. 채널 종류·음성 토큰을 더한다 |
| 앱 업데이트 | GitHub 릴리스 `latest.json`, 서명 확인 [기존] | 그대로 |

---

## 2. 자체 호스팅 방식 [제안: A안]

### 2.1 대안

| | **A. Supabase self-host (WSL2 + Docker)** | B. 메신저 서버에 합치기 | C. Windows에 Postgres·PostgREST·GoTrue를 따로 설치 |
| --- | --- | --- | --- |
| 앱·CLI 코드 변경 | 주소·인증서 연결만(3장) | Supabase 호출 전부를 새 API로 다시 쓴다 | 주소·인증서 연결만 |
| DB 코드 | 마이그레이션·pgTAP 그대로 | PL/pgSQL RPC·RLS·뷰를 TypeScript + SQLite로 다시 쓴다(수천 줄). 권한 판정을 다시 검증해야 한다 | 그대로 |
| Auth | GoTrue 그대로. bcrypt 해시라 비밀번호 유지 | 직접 구현(bcrypt 검증, 토큰, 갱신, 관리자 기능) | GoTrue를 Windows용으로 빌드해야 한다 |
| Realtime·Storage·Edge | 묶음에 있다 | 직접 구현 | Realtime(Elixir)·edge-runtime의 Windows 지원이 없다 |
| 서버 PC 부담 | WSL2 VM 하나(메모리 상한 6GB) | 가장 가볍다 | 중간 |
| 운영 위험 | WSL2가 로그인 없이 떠 있어야 한다(2.3) | 낮다 | 구성 요소마다 따로 |
| 공수(대략) | 7~10일 | 30일 이상 | 12일 이상 + 빠진 기능 |

### 2.2 A안을 고른 이유

- 오너 조건 "앱 코드 변경 최소"를 가장 잘 맞춘다. 마이그레이션, pgTAP 테스트, `test:db:lite`, AI 게이트 래퍼가 그대로 유효하다.
- 비밀번호 해시와 사용자 ID가 그대로 옮겨 가서 팀원이 비밀번호를 다시 만들 필요가 없다.
- 메신저 설계(3.1)에서 기성 백엔드를 피한 이유는 "WSL2/Docker를 얹어야 한다"였다. 이번에는 옮길 대상 자체가 Supabase라서 같은 묶음을 쓰는 것이 위험이 가장 작다. 메신저 서버는 지금처럼 Windows 서비스로 두고 섞지 않는다.
- 가장 큰 위험은 "WSL2가 무로그인 재부팅 뒤에도 떠 있는가"다. 이것을 설치 시험의 통과 조건으로 둔다(2.3, 15장). 통과하지 못하면 이전하지 않는다.

### 2.3 서버 PC 구성

```
서버 PC (Windows, LAN 172.30.1.58, 공인 14.37.84.73)
 ├─ FolioMessengerCaddy (Windows 서비스, 사설 CA 하나, :8443 하나)       [기존 + 경로 추가]
 │    /v1/*, /healthz            → 127.0.0.1:8787  FolioMessenger         [기존]
 │    /rtc*                      → 127.0.0.1:7880  LiveKit 신호            [0.7.0]
 │    /rest/v1/* /auth/v1/* /storage/v1/* /realtime/v1/* /functions/v1/*
 │                               → 127.0.0.1:8000  Supabase Kong(WSL2)    [0.8.0]
 │    /v1/voice/webhook          → 404 (밖에서 못 부른다. LiveKit은 127.0.0.1:8787로 직접)
 ├─ FolioMessenger (Node SEA)    + 음성 토큰·웹훅·참여자 상태              [0.7.0]
 ├─ FolioLiveKit (WinSW, livekit-server.exe)  TCP 7881, UDP 7882 직접     [0.7.0]
 ├─ FolioMessengerBackup         + Folio DB 덤프·Storage 파일 암호화 백업  [0.8.0]
 ├─ FolioDataHost (WinSW, 전용 로컬 계정으로 실행)                          [0.8.0]
 │    wsl.exe -d FolioData -- /opt/folio/keepalive.sh  (VM 유지 + 1분마다 상태 확인)
 └─ WSL2 배포판 "FolioData" (Ubuntu LTS, systemd, Docker Engine)
      └─ supabase/docker compose: db, auth, rest, realtime, storage, imgproxy, kong, meta, functions
         (studio·analytics·vector·supavisor는 끈다)
```

- **한 포트에 경로로 나누는 이유**: 공유기 작업이 줄고(새 TCP 포트 없음), 인증서·CA가 하나로 끝난다. 메신저 경로는 `/v1/`, Supabase는 `/rest/v1/` 등으로 겹치지 않는다. Caddy가 경로마다 요청 크기 상한(메신저 26MiB, Storage 12MiB, 그 밖 1MiB)과 시간을 따로 둔다. 메신저에만 프록시 비밀 머리글을 붙인다.
- **WSL2 네트워크**: 기본 NAT 모드의 localhost 전달을 쓴다(Kong 8000을 Windows `127.0.0.1:8000`으로). 미러 모드는 쓰지 않는다(Windows 방화벽 규칙과 섞인다). Postgres 5432는 WSL 밖으로 내지 않는다. [확인] 서버 PC Windows 버전, BIOS 가상화.
- **자동 시작(무로그인)**: Docker Desktop은 쓰지 않는다(로그인 필요). WSL 안에 Docker Engine을 넣고 systemd로 켠다. WSL 배포판은 설치한 계정에 묶이므로 **전용 로컬 계정 `folio-data`**를 만들어 그 계정으로 배포판을 설치하고, WinSW 서비스 `FolioDataHost`를 그 계정으로 실행한다. 서비스는 `wsl.exe`로 오래 사는 스크립트(`keepalive.sh`)를 띄워 VM을 유지한다. 스크립트는 1분마다 Kong·Postgres 상태를 보고, 연속 3번 실패하면 `docker compose up -d`를 다시 하고 Windows 이벤트 로그에 남긴다. `.wslconfig`(메모리 6GB, CPU 4)는 이 계정의 프로필에 둔다.
  - 통과 조건 [확인]: (1) 재부팅 뒤 누구도 로그인하지 않은 상태에서 5분 안에 API가 응답한다. (2) 다른 사용자가 로그인·로그아웃해도 끊기지 않는다. (3) Windows 업데이트 재부팅 한 번 뒤에도 같다.
- **이미지 버전**: Postgres 주 버전을 클라우드(17)와 맞춘다. self-host 묶음의 이미지 태그를 고정하고, GoTrue·Storage는 클라우드에 이미 적용된 마이그레이션(auth `20261116120000`, storage 81번)보다 같거나 새 버전을 쓴다. 공식 문서가 "플랫폼과 self-host의 Auth·Storage 버전 차이로 표·열이 빠질 수 있다"고 경고하므로 리허설에서 덤프 복원 오류 0건을 통과 조건으로 둔다.
- **설치는 스크립트로**: 메신저 설치(`messenger/installer`)와 같은 방식으로 `folio-data.bat`(설치·상태·시작·중지·백업·복구 메뉴)을 둔다. 비밀(JWT 비밀, `anon`·`service_role` 키, DB 비밀번호, 대시보드 비밀번호)은 설치 때 무작위로 만들고 WSL 안 `.env`(권한 600)에만 둔다. 화면·로그·argv에 남기지 않는다 [기존 규칙].
- **API 키 방식**: self-host는 JWT 비밀로 서명한 옛 형식 `ANON_KEY`·`SERVICE_ROLE_KEY`(HS256 JWT)를 쓴다. 앱 빌드 값 `VITE_SUPABASE_PUBLISHABLE_KEY`에는 **self-host `ANON_KEY`**를 넣는다(`supabase-js`는 키 형식을 가리지 않는다). Edge Function은 이미 `SUPABASE_ANON_KEY`·`SUPABASE_SERVICE_ROLE_KEY` 이름을 쓰므로 그대로 맞는다. Kong·PostgREST·Storage·Realtime·GoTrue가 같은 JWT 비밀을 쓰는지 설치 점검이 확인한다.

---

## 3. 앱 연결: 로컬 중계 [제안]

### 3.1 문제

- 앱의 CSP는 빌드 때 `connect-src`를 Supabase 주소 하나로 고정한다 [기존]. `scripts/gen-csp.mjs`는 `https://<ref>.supabase.co`만 받는다.
- 서버 PC에는 도메인이 없다(메신저 결정). 인증서는 Caddy 사설 CA다. WebView2는 Windows 신뢰 저장소에 없는 루트를 믿지 않는다. 루트를 PC 전체에 넣는 안은 메신저 설계에서 이미 버렸다.
- 사무실 안에서는 공유기 헤어핀 NAT가 안 될 수 있다. 메신저는 "내부 주소로 TCP 연결, 인증서는 공인 IP 이름으로 검증"으로 풀었다(messenger-phase0-results 105행).
- LiveKit 클라이언트(`livekit-client`)는 WebView 안에서 WebSocket을 직접 연다. Supabase Realtime도 같다. 둘 다 Tauri 명령으로 바꿔 끼울 수 없다.

### 3.2 대안

| 안 | 내용 | 판단 |
| --- | --- | --- |
| **로컬 중계** | Rust가 `127.0.0.1:<임의 포트>`에서 HTTP·WebSocket을 받아 서버 PC로 보낸다. TLS는 메신저와 같은 고정 CA·내부 주소 우회 | **택한다**. Supabase·LiveKit 신호를 한 길로 처리한다 |
| Let's Encrypt IP 인증서 | 외부 80을 열고 Caddy가 6일짜리 IP 인증서를 받는다 | 6일마다 외부 확인에 기댄다. 막히면 일주일 안에 전원이 끊긴다. 사무실 안 헤어핀 문제를 못 푼다 |
| 팀원 PC 신뢰 저장소에 사설 CA | Windows 인증서 저장소에 루트를 넣는다 | PC 전체(브라우저 포함)가 그 루트를 믿게 된다. 메신저 설계에서 버린 안 |
| `supabase-js`의 `fetch`를 Tauri 명령으로 | 포트를 열지 않는다 | Realtime·LiveKit WebSocket은 못 바꾼다. 두 길을 유지해야 한다 |
| 도메인 + 공인 인증서 | DNS-01로 일반 인증서 | 메신저 결정("도메인을 쓰지 않는다")과 어긋난다. 오너가 원하면 가장 단순하다(16장 Q-1). 중계 프로토타입이 막히면 이 안을 다시 비교한다 |

### 3.3 로컬 중계의 규칙

- **새 코드다.** 메신저 전송 계층(`src-tauri/src/chat`)에서 쓰는 것은 연결 정보(`Endpoint`), 고정 CA 검증기, 내부 주소 우회(`Transport::ws_targets`)뿐이다. HTTP 요청 머리 읽기, 경로 확인, 업스트림 TLS 연결, 양방향 복사는 새로 만든다(`src-tauri/src/relay.rs`).
- **듣는 곳**: `127.0.0.1`만, 실행마다 임의 포트. 앱이 뜰 때 Rust가 열고 화면은 Tauri 명령(`relay_info`)으로 주소를 받는다.
- **세션 비밀**: 경로 첫 마디에 실행마다 만든 128비트 무작위 값을 둔다. 맞지 않으면 404. 같은 PC의 다른 웹 페이지(DNS 재바인딩 포함)가 중계를 쓰지 못하게 하는 **장치일 뿐 인증 수단이 아니다**(페이지 안에 보인다). 실제 권한은 지금처럼 Supabase 토큰·LiveKit 토큰이 정한다. 중계는 자격 증명을 붙이지 않는다.
- **Origin·Host 확인**: `Host`가 `127.0.0.1:<포트>`가 아니면 거부한다(DNS 재바인딩). `Origin`이 있으면 앱 자신(`http://tauri.localhost`, 개발 중 `http://localhost:1420`)이어야 한다.
- **보낼 곳은 고정**: 빌드·설정에 있는 서버 연결 정보(메신저 `Endpoint`: 공인 주소 + 내부 주소 + 루트 CA)와 허용 경로 접두어(`/rtc`, 0.8.0에서 `/rest/v1`, `/auth/v1`, `/storage/v1`, `/realtime/v1`, `/functions/v1`)만 보낸다. 화면이 호스트를 정하지 못한다.
- **요청 하나씩**: 일반 HTTP 요청은 `Connection: close`로 바꿔 보내 한 연결에 한 요청만 지나가게 한다(뒤따르는 요청이 검사를 건너뛰지 않게). WebSocket 업그레이드는 101 뒤 양방향 복사.
- **머리글**: `Host`를 서버 주소로 바꾸고, 세션 비밀을 경로에서 뺀다. `Origin`은 그대로 보낸다(검사를 통과한 앱 자신의 출처뿐이다. LiveKit·Kong이 출처를 볼 때 앱 출처를 기준으로 한다). 응답의 CORS 머리글은 서버(Kong)가 주는 그대로 둔다. [확인] `supabase-js` 요청이 `http://tauri.localhost` → `http://127.0.0.1:<포트>`로 교차 출처가 되므로 Kong의 CORS 응답(OPTIONS 포함)이 맞는지 리허설에서 본다.
- **TLS**: 루트 CA만 믿고 표준 검증(체인·기간·IP 이름). 내부 주소로 붙어도 인증서는 공인 IP 이름으로 검증한다. 검증을 끄지 않는다.
- **CSP**: `connect-src`에 `http://127.0.0.1:* ws://127.0.0.1:*`를 더한다(0.7.0). 0.8.0에서 클라우드 주소를 뺀다. 첨부·이미지는 지금도 `supabase.storage.download`로 받아 blob으로 보이므로 `img-src`를 넓히지 않는다.
- **`pt` CLI**: Node에서 직접 서버 PC로 붙는다. `fetch`에 고정 CA를 쓰는 디스패처를 주고 내부 주소 우회는 `pt chat`과 같은 코드를 쓴다.
- **빌드 값(0.8.0)**: `VITE_SUPABASE_URL`은 `https://14.37.84.73:8443`, `VITE_SUPABASE_PUBLISHABLE_KEY`는 self-host `ANON_KEY`, 새로 `VITE_FOLIO_DATA_CA`(루트 PEM, 공개 값)와 `VITE_FOLIO_DATA_LAN`(`https://172.30.1.58:8443`). `gen-csp.mjs`는 클라우드·self-host 두 형식을 받는다.
- **공인 IP가 바뀌면** 새 앱을 내야 한다. 오너 확인으로 IP는 고정이다.

---

## 4. 음성 채팅

### 4.1 구성

| 부분 | 선택 | 이유 |
| --- | --- | --- |
| 미디어 서버 | **LiveKit** self-host(오픈소스 SFU, Apache-2.0). 릴리스에 Windows용 실행 파일이 있다 | WinSW 서비스로 두면 WSL2를 거치지 않아 UDP 경로가 단순하다 |
| 클라이언트 | `livekit-client`(JS)를 WebView에서. 신호 WebSocket은 로컬 중계 → Caddy 8443 `/rtc` → LiveKit 7880. 음성 UDP는 WebView2의 WebRTC가 서버 PC로 바로 | 음성은 DTLS-SRTP로 암호화되고, 그 열쇠 확인값은 고정 CA로 보호된 신호로 받는다 |
| 코덱·음질 | Opus, 에코 제거·잡음 억제·자동 음량 켬 | 추가 처리 없이 회의 품질 |
| 입장 토큰 | 메신저 서버가 발급(HS256, 10분, 마이크 발행·구독만) [완료] | 채널 권한 판정이 메신저 한 곳에 있다 |
| 참여자 표시 | LiveKit 웹훅(`127.0.0.1:8787/v1/voice/webhook`, 서명·본문 해시 확인) + 30초마다 LiveKit API로 맞추기 → `voice.state` 이벤트 [완료] | 들어가지 않은 사람도 사이드바에서 누가 있는지 본다. 웹훅을 놓치거나 메신저가 다시 떠도 30초 안에 맞는다 |
| 권한 회수 | 채널에서 나가거나 내보내지면 바로 LiveKit에서 내보낸다. 비활성·삭제·AI·보관 채널은 맞추기 때 내보낸다(최대 30초) [완료] | 토큰은 입장에만 쓰이므로 들어온 뒤의 권한은 메신저가 지킨다 |
| TURN | 1단계에 두지 않는다 | 아래 4.2 |

### 4.2 포트와 TURN 판단

| 포트 | 용도 | 공유기 | Windows 방화벽 |
| --- | --- | --- | --- |
| TCP 8443 `/rtc` | LiveKit 신호(WSS) | 이미 열림 | 기존 Caddy 규칙 |
| UDP 7882 | 음성(ICE/UDP 한 포트로 모음, `rtc.udp_port`) | **연다** | `livekit-server.exe`에 허용 |
| TCP 7881 | 음성 예비(ICE/TCP) | **연다** | `livekit-server.exe`에 허용 |
| TCP 7880 | LiveKit API·신호 원본 | 열지 않는다 | `127.0.0.1`에만 묶는다 |

- `rtc.node_ip`에 공인 IP, 내부 주소(172.30.1.58)도 후보로 알린다(`rtc.interfaces`/추가 후보). 사무실 안 PC는 내부 주소로, 밖은 공인 주소로 붙는다. [확인] 같은 망에서 공인 IP 후보만 쓰여 헤어핀에 걸리지 않는지.
- **TURN을 두지 않는 근거와 한계**: 서버가 공인 IP에 직접 열려 있어 사용자 쪽 NAT는 대개 문제가 안 된다. 다만 7881 TCP는 TURN의 대체가 아니다. **UDP와 비표준 TCP 포트를 모두 막는 망(일부 회사·호텔·공용 와이파이)에서는 음성이 안 된다.** TURN/TLS는 443과 공인 인증서가 필요한데 443은 SVN이 쓰고 도메인이 없다. 팀원은 사무실과 집에서 쓰므로 1단계에서 받아들이고, 실패 사례가 생기면 LiveKit 내장 TURN/UDP 3478을 더한다(포트 하나 더). 앱은 연결 실패 때 "이 네트워크에서는 음성 연결이 막혀 있습니다"를 보인다.

### 4.3 기능 범위 (1단계)

- 음성 채널을 누르면 그 채널 화면에 "참여" 단추와 지금 있는 사람이 보인다. 참여를 누르면 바로 들어간다(마이크 권한은 처음 한 번 묻는다). 한 번에 한 채널. 다른 음성 채널에 참여하면 옮겨 간다.
- 왼쪽 메신저 패널 아래 음성 막대: 채널 이름, 연결 상태, 마이크 끄기, 소리 끄기, 나가기. 사이드바의 음성 채널 아래에 참여자와 말하는 표시.
- 앱 창을 닫아 트레이로 가도 통화는 이어진다. 앱을 끝내면 나간다.
- 1단계에 넣지 않는 것: 화상, 화면 공유, 눌러서 말하기, 녹음, 음성 채널 안 채팅, 장치 고르기(운영 체제 기본 장치를 쓴다. 2단계).
- 방 이름은 `ch-<채널 ID>`. 같은 사람이 두 PC에서 들어가면 나중 것이 남는다(LiveKit의 같은 identity 규칙).

### 4.3.1 2단계: 디스코드 수준 음성 (0.7.x)

- 이 PC 설정(`app/src/voice/prefs.ts`, localStorage): 마이크·스피커 장치, 입력·출력 음량(0~200%), 입력 감도(자동/수동 dB), 노이즈 억제·에코 제거·자동 음량, 말하기 방식(음성 감지/푸시투톡과 키), 효과음. 설정 화면은 독립 컴포넌트 `VoiceSettingsPanel`(설정창 '음성·비디오' 칸, 음성 화면의 톱니 단추).
- 마이크 처리(`voice/micPipeline.ts`): getUserMedia → 입력 음량 → 감도 문·푸시투톡 → 보내는 트랙. 보내는 트랙은 바뀌지 않고 장치를 바꾸면 안쪽만 다시 연다. 마이크 시험은 같은 처리를 거친 내 목소리를 고른 스피커로 들려준다.
- 받는 소리는 LiveKit `webAudioMix`로 섞는다. 사람별 음량(0~200%)·사람별 음소거는 참여자를 오른쪽 클릭해 바꾸고 이 PC에만 저장한다. 실제 값 = 사람별 × 출력 음량, 헤드셋 끄기면 0.
- 푸시투톡: Windows 전역 단축키(`set_ptt_shortcut`, 이벤트 `voice-ptt` 누름·뗌). 글자 키는 Ctrl/Alt와 함께만, 혼자 쓰는 키는 F1~F24·`·CapsLock 등.
- 마이크·헤드셋 끄기 단축키(`voice/toggleKeys.ts`, `set_voice_toggle_shortcut`, 이벤트 `voice-toggle`): 기본값 없음. 음성에 들어가 있는 동안만 Windows 전역 단축키를 잡는다. 키 규칙은 푸시투톡과 같고, 세 키는 서로 겹칠 수 없다.
- 다른 참여자의 마이크·헤드셋 꺼짐: 같은 방에 들어가 있는 사람에게만 보인다. 마이크는 LiveKit 트랙 음소거로 알아 옛 앱·옛 서버에서도 된다. 헤드셋은 참여자 속성 `deaf=1`로 알리며 입장 토큰의 `canUpdateOwnMetadata`가 필요하다(메신저 서버 0.4.0 다음 판). 권한이 없으면 앱이 속성을 보내지 않고, 다른 사람에게는 마이크 끔으로만 보인다.
- 효과음: 내가 들어감·나감, 다른 사람 들어옴·나감, 마이크·헤드셋 끄고 켬.
- 화면 공유: `getDisplayMedia`로 창이나 화면 전체를 고르고(화면 전체면 Windows 소리 포함, Folio 자신의 소리는 뺀다) `screen_share`·`screen_share_audio`로 발행한다. 시청자는 칸을 눌러 크게 보기, 두 번 눌러 전체화면, 팝업창(아래). 입장 토큰의 `canPublishSources`에 `screen_share`가 있을 때만 단추가 켜진다(옛 서버는 마이크만 주므로 단추가 꺼져 있다). LiveKit 설정(`livekit.yaml`)은 바꾸지 않는다.
- 화면 공유 보기(`app/src/voice/ScreenPlayer.tsx`, `ScreenShareView.tsx`, `screenPopout.ts`, `src-tauri/src/screenwin.rs`):
  - 팝업창은 본 창이 `window.open('about:blank#folio-screen-<토큰>')`으로 열고 Rust가 그 주소만 Tauri 창으로 만든다. Tauri는 새 창 요청을 기본으로 막으므로 본 창을 설정이 아니라 `setup`에서 만들어(`create: false`) 새 창 처리를 단다. 0.7.1~0.8.0의 팝아웃은 이 처리가 없어 열리지 않았다.
  - 전체화면은 본 창·팝업창 모두 Rust의 `set_fullscreen`을 쓴다. 웹의 `requestFullscreen`은 팝업창을 한 번 열고 나면 WebView2가 본 창에서 계속 거절한다.
  - 전체화면으로 보는 동안 항상 위 통화 창은 숨긴다(수신 창은 보인다). 공유·통화가 끝나거나 보기를 중지하면 팝업창과 전체화면이 끝난다.
  - 방송(공유) 소리 음량은 목소리 음량과 따로 이 PC에 저장한다(`folio.voice.streams`). 참여자 오른쪽 클릭 메뉴, 통화 창, 공유 화면의 조작 막대가 같은 값을 쓴다. 우선순위는 헤드셋 끄기 > 나에게만 음소거 > 공유 소리 끄기·음량이다. 보기 중지는 그 영상과 방송 소리의 구독을 끊는다.
  - 화질: 보내는 쪽은 한 겹(simulcast 끔)이고 공유를 시작할 때 고른다(`voice/shareQuality.ts`, 고른 값은 이 PC에 기억). 일반(기본) 1080p·15fps·2.5Mbps, 글자 선명하게 1440p·8fps·2.5Mbps, 움직임 부드럽게 720p·60fps·4Mbps. 서버는 이 상한 × 보는 사람 수만큼 내보낸다. 받는 쪽은 `adaptiveStream`을 꺼 칸 크기와 상관없이 원본을 받는다. 통화 창 안의 미리보기만 JPEG(크게 1280px, 초당 6장)이다.

### 4.4 서버 API (메신저) [완료]

| 경로 | 하는 일 |
| --- | --- |
| `POST /v1/channels/:id/voice/join` | 음성 채널·구성원·사람 계정 확인 → `{ token, room, expires_at }`. 서버에 음성 설정이 없으면 PT503 `voice_unavailable` |
| `POST /v1/voice/webhook` | LiveKit 웹훅. 프록시 비밀 대신 LiveKit 서명(JWT + 본문 sha256)으로 확인. Caddy는 밖에서 오는 이 경로를 404로 막는다 |
| WS `voice.state` | `{ ch, d: { channel_id, user_ids[] } }`. 공개 채널은 모두, 그 밖에는 구성원에게 |
| 채널 보기 | `voice_user_ids` |

메신저 설정(`config.json`): `voice: { livekit_url: "http://127.0.0.1:7880", api_key, api_secret_file }`. API 비밀은 두 파일에 같은 값으로 둔다: `config\livekit-secret`(메신저 서비스만 읽음), `config\livekit.yaml`의 `keys`(LiveKit 서비스만 읽음). [확인] LiveKit의 `key_file`은 Windows에서 쓸 수 없다(파일 권한 비트 검사가 Windows 파일에서 늘 실패: 1.14.0으로 확인). 그래서 `livekit.yaml` 자체를 비밀 파일로 다룬다.

### 4.5 기존 운영과 맞추기

- **Caddy·사설 CA**: 새 사이트를 만들지 않는다. 8443 사이트에 `/rtc*` 경로를 더하고 `/v1/voice/webhook`을 막는다. CA·인증서·`default_sni`는 그대로다. 앱의 연결 정보(`app_meta.messenger_endpoint`)도 그대로 쓴다.
- **설치** [완료]: 배포물 `bin\livekit-server.exe`가 있으면 `install.bat`이 음성까지 설치한다(`New-ReleaseLayout.ps1 -LivekitExe`). 비밀은 없을 때만 만들고, `livekit.yaml`을 쓰고, WinSW 서비스 `FolioLiveKit`(가상 계정, 자동(지연)), 방화벽 규칙 `FolioLiveKit-In-TCP`(7881)·`FolioLiveKit-In-UDP`(7882, 프로그램 기준)를 만든다. 시작 순서는 메신저 → LiveKit → Caddy → 백업. `status`·`verify`·`update`·`config`·`uninstall`이 음성 서비스를 함께 다룬다. 실제 LiveKit 1.14.0과 Caddy 2.11.9로 생성 설정을 띄워 `/rtc`(WebSocket 포함)가 LiveKit에, 웹훅 경로가 404로 가는 것을 확인했다.
- **백업**: LiveKit은 저장하는 데이터가 없다. 비밀도 백업하지 않는다(백업 서비스는 읽지 못한다). 복구·새 PC에서는 `install.bat`이 새 비밀을 만들고, 지나간 입장 토큰만 무효가 된다(10분).

---

## 5. 채널 종류 [완료, PR #31]

### 5.1 모델

- `channels.mode`: `chat`(기본) · `forum` · `voice`. 만들 때 고르고 바꾸지 않는다. DM·그룹 DM은 늘 `chat`. 이미 있는 채널은 모두 `chat`이다(기존 스레드는 그대로).
- 지금의 `kind`(public·private·dm·group_dm)는 공개 범위이고 `mode`와 따로 간다. 비공개 포스트형 채널도 된다.
- `messages.title`(널 가능): 포스트형 채널의 최상위 메시지에만, 1~100자, 필수.
- 프로토콜 `Channel.mode`, `Channel.voice_user_ids`, `Message.title`은 뒤에 더했다. 클라이언트 스키마는 기본값(`chat`, `[]`, `null`)으로 받아 옛 서버와도 맞는다.

### 5.2 서버 규칙

- 포스트형 채널의 최상위 메시지는 제목이 있어야 한다(`post_title_required`). 댓글(스레드 답글)과 채팅형 채널 메시지는 제목을 받지 않는다(`title_not_allowed`). 음성 채널도 채팅형과 같은 규칙으로 메시지를 받는다(0.4.0까지는 `channel_is_voice`로 거절했다. 5.4). 이 판정은 메시지 쓰기·고치기 한 곳(`sendMessage`, `editMessage`)에 있어 앱·`pt`·MCP가 모두 같은 규칙을 따른다. 첨부는 메시지와 함께만 붙으므로 따로 막을 것이 없다.
- 검색: 제목도 FTS 색인에 넣는다.
- `pt chat send --title`(포스트형 채널의 새 글).

### 5.3 화면

- 사이드바 아이콘: `#`(채팅) · 목록 아이콘(포스트) · 스피커(음성). 음성 채널 아래에 참여자.
- 포스트형 채널: 카드 목록(썸네일 = 첫 이미지 첨부, 제목, 본문 첫 줄, 쓴 사람, 댓글 수, 마지막 활동). 최근 활동순. "새 글"은 제목 + 본문 + 첨부. 입력 규칙은 메신저와 같다(Enter=보내기, Shift+Enter=줄바꿈) [기존]. 제목 칸의 Enter는 본문으로 넘어간다. 글을 누르면 오른쪽에서 댓글 스레드를 연다.
- 채널 만들기 대화상자에 종류 고르기.
- **옛 앱**: 0.6.x는 `mode`를 몰라 포스트를 일반 메시지로, 음성 채널을 빈 채널로 본다. 포스트형 채널에 제목 없이 쓰면 서버가 거절한다. 0.7.0을 낸 뒤 메신저 설정 `min_client_version.app`을 `0.7.0`으로 올려 옛 앱을 읽기 전용으로 만든다 [기존 동작].

### 5.4 음성 채널 채팅

- 음성 화면 오른쪽에 일반 채널과 같은 대화 패널을 붙인다. 글·파일·스크린샷·공유 코드 카드·스레드·반응·검색·안 읽은 수·알림이 모두 일반 채널과 같다. 좁은 창(860px 이하)에서는 아래로 내려간다.
- 처음에는 음성에 들어가 있을 때만 펼친다. 열고 닫은 선택은 PC에 기억한다. 닫혀 있으면 머리의 단추에 안 읽은 표시가 붙는다. 메시지 링크(`?m=`, `?t=`)로 오면 펼친다.
- 스키마 변경은 없다. 서버가 쓰기 규칙에서 음성 채널 거절을 뺐을 뿐이다.
- **기능 알림**: 서버는 `GET /v1/meta`의 `features`로(`voice_chat`), 앱은 요청 헤더 `x-folio-client-features`와 WebSocket `hello.client.features`로 아는 기능을 알린다. 앱 버전으로 가르지 않는다.
- **새 앱 + 옛 서버**: `features`에 없으면 채팅 단추와 패널을 숨긴다.
- **옛 앱 + 새 서버**: 0.8.0까지의 앱은 음성 채널에서 글을 보여 줄 자리가 없다. 안 읽은 수가 생기면 지울 방법이 없으므로, `voice_chat`을 알리지 않은 앱에는 음성 채널의 메시지·반응·스레드·읽음 이벤트를 보내지 않고 안 읽은 수를 0으로 준다. 나를 부른 알림(`notification`)은 그대로 간다. `pt`·MCP는 늘 전부 받는다.

---

## 6. 공유기·방화벽 포트 목록

| 외부 포트 → 서버 PC 172.30.1.58 | 프로토콜 | 용도 | 상태 |
| --- | --- | --- | --- |
| 8443 | TCP | 메신저 + 음성 신호(`/rtc`) + Folio 데이터(0.8.0, `/rest/v1` 등) | 이미 열림 |
| **7882** | **UDP** | 음성 | **새로 연다** |
| **7881** | **TCP** | 음성 예비(UDP 막힌 망) | **새로 연다** |
| (3478) | (UDP) | (TURN, 실패 사례가 생길 때만) | 지금은 열지 않는다 |

- 열지 않는 것: Postgres 5432, Kong 8000, Studio 3000, LiveKit 7880, 메신저 8787. 모두 `127.0.0.1`(또는 WSL 안)에만 묶는다.
- Windows 방화벽 규칙은 설치 스크립트가 프로그램 기준으로 만든다(7881·7882는 `livekit-server.exe`).

---

## 7. 백업

### 7.1 범위

| 대상 | 방법 | 주기 | 보관 |
| --- | --- | --- | --- |
| 메신저 DB·파일·사설 CA | 기존 [기존] | 매일 + 매시간 로컬 | 기존 |
| **Folio DB** | WSL 안 systemd 타이머: `pg_dump -Fc --schema=public --schema=auth --schema=storage`(형식 custom) + `pg_dumpall --roles-only` → Windows 쪽 `D:\FolioData\backups\staging\`(WSL에서는 `/mnt/d/FolioData/backups/staging`) | 매일 03:30, 매시간 로컬만 | 클라우드 30일 + 월 12개 |
| **Storage 파일** | 같은 타이머가 DB 덤프 **직후** Storage 볼륨을 `tar`로 묶는다 | 매일 | 같음 |
| **self-host 설정** | `.env`(비밀 포함)·`docker-compose.override.yml`·Caddyfile·`livekit.yaml` | 매일(바뀌었을 때만 새로) | 같음 |

- **일관성**: DB를 먼저, 파일을 나중에 받는다. 첨부는 새 경로로만 올라가고 고쳐 쓰지 않으므로, 덤프에 있는 객체는 tar에도 있다(덤프 뒤 지워진 것만 빠질 수 있다). 복구 점검이 `storage.objects`의 각 행에 파일이 있는지 세고 빠진 것을 보고한다.
- 암호화와 올리기는 기존 `FolioMessengerBackup` 서비스가 한다. staging 폴더를 읽어 **같은 age 공개 키**로 암호화해 `Google Drive\FolioMessenger\folio-data\`에 쓴다. 서버 PC에 푸는 열쇠가 없는 원칙을 지킨다 [기존].
- 앱의 "백업 기록이 3일 동안 없습니다" 경고는 `app_meta.last_backup_at`을 쓴다. 백업 서비스가 성공하면 WSL 안 `psql`로 이 값을 갱신한다.
- 지금의 개발 PC 백업(`npm run backup`, 클라우드 대상)은 이전 뒤 끈다. 이중 보관이 필요하면 오너 PC에서 월 1회 서버 PC 대상으로 돌린다.
- **복구 목표**: 잃어도 되는 최대 데이터(RPO) 1시간(서버 PC 디스크가 살아 있을 때, 매시간 로컬) / 24시간(서버 PC를 잃었을 때, 클라우드). 복구 시간(RTO) 새 PC 기준 반나절, 같은 PC 기준 1시간. 리허설에서 잰 값으로 고친다.

### 7.2 복구

- `folio-data.bat restore --date yyyy-MM-dd`: 백업 열쇠 암호로 풀고 → **새로 띄운 깨끗한 인스턴스**에 `psql`로 롤, `pg_restore --clean --if-exists`로 스키마·데이터 → Storage 볼륨 되살림 → 점검 SQL(사용자 수, 문서 수, 최신 `change_log.id`, `pg_publication_tables`, `storage.objects`와 파일 대조) → 서비스 다시 시작.
- **복구 리허설**: 이전 직후 한 번, 개발 PC의 별도 WSL 배포판에 실제 백업을 복구해 로그인·문서 열기·첨부 열기·알림 Realtime을 확인하고 `docs/design/selfhost-restore-rehearsal.md`에 결과를 남긴다. 그 뒤 분기마다 [기존 운영 가이드 5절].

---

## 8. 데이터 이전 절차

### 8.1 준비 (승인 전, 운영은 읽기만)

두 환경을 따로 둔다. 섞지 않는다.

- **테스트 DB(개발용)**: 개발 PC WSL의 self-host 묶음에 `supabase/migrations`를 적용하고 `npm run test:db`(pgTAP)를 돌린다. 앱 0.8.0 후보를 시드 데이터(`npm run seed:dev`)로 붙여 화면 흐름(로그인·문서·첨부·알림 Realtime·Edge Function·`pt`)을 본다.
- **이전 리허설 대상(깨끗한 인스턴스)**: 마이그레이션을 적용하지 않은 새 self-host 묶음. 여기에 공식 절차(`roles.sql → schema.sql → data.sql`)로 **원본 덤프만** 복원한다. 원본은 운영이 아니라 **테스트용 Supabase 클라우드 프로젝트**(새로 만든 무료 프로젝트에 마이그레이션 + 시드)다. 운영 덤프는 승인 뒤에만 받는다.

이전 도구:

- `scripts/selfhost/migrate.mjs`: 원본 덤프(`supabase db dump --role-only`, 스키마, `--data-only --use-copy`) → 대상 복원 → 점검(표마다 행 수와 내용 해시, 시퀀스 값, 최신 `change_log.id`, 사용자·identity 해시, `pg_publication_tables`, 버킷 정의, 확장).
- `scripts/selfhost/copy-storage.mjs`: Storage API로 버킷별 목록 → 받기 → 같은 경로·`contentType`·`cacheControl`로 올리기 → 객체 수·크기·SHA-256 대조. 실패한 것만 다시. (공식 안내는 S3 프로토콜 + rclone이다. 우리 객체는 213개 27MB라 S3 자격 증명을 양쪽에 따로 만들지 않고 `service_role` 키로 API를 쓰는 편이 단순하다. 메타데이터 대조를 통과 조건으로 둔다.)
- 리허설 통과 조건: 복원 오류 0, 점검 차이 0, 같은 비밀번호로 로그인, 첨부 열기, 알림 Realtime 도착, Edge Function 4개 동작. 두 번 연속 통과.

### 8.2 DB

- 공식 절차("Restore a Platform Project to Self-Hosted")를 따른다: `supabase db dump`로 롤·스키마·데이터를 따로 받는다(날 `pg_dump`는 Supabase 내부 객체 때문에 권한 오류가 난다). 대상은 마이그레이션을 적용하지 않은 깨끗한 인스턴스다.
- `auth.users`의 `encrypted_password`(bcrypt `$2a$`)와 `id`가 그대로 옮겨 가 **비밀번호와 사용자 ID가 유지된다.** 프로필·권한·이력이 같은 ID를 가리킨다. Auth 스키마 버전 차이는 위 "이미지 버전" 규칙과 리허설로 막는다.
- **로그인은 한 번 다시 한다**: self-host의 JWT 비밀이 달라 클라우드 토큰은 무효다. 0.8.0 첫 실행 때 "서버를 옮겼습니다. 다시 로그인해 주세요"를 보이고 저장된 세션(`planningtool-session`)을 지운다.
- `supabase_realtime` 발행에 `public.change_log`가 있는지 `pg_publication_tables`로 확인하고, 없으면 넣는다. 앱 알림이 실제로 오는지 본다.

### 8.3 Storage

- 파일을 볼륨에 직접 복사하지 않는다(메타데이터가 어긋난다). 8.1의 `copy-storage.mjs`로 API를 거쳐 복사한다. 버킷 정의(크기 10MB, 허용 형식)는 DB 복원으로 들어오고 점검이 비교한다.

### 8.4 Edge Function·설정

- self-host `functions` 서비스의 `volumes/functions/<이름>/`에 같은 코드를 넣는다. `main` 라우터는 묶음 기본값을 쓴다. 함수별 JWT 확인 설정은 클라우드와 같게 둔다(`messenger-ticket`·`cli-login-link`·관리자 함수는 로그인 토큰 확인).
- 환경 변수는 `docker-compose.override.yml`의 `functions.environment`에 둔다: `SUPABASE_URL`(Kong 내부 주소), `SUPABASE_ANON_KEY`·`SUPABASE_SERVICE_ROLE_KEY`(self-host 값), `MESSENGER_AUD`(지금 값).
- **메신저 티켓 키**: 클라우드 비밀은 다시 읽을 수 없다. 오너가 `MESSENGER_TICKET_PRIVATE_KEY`를 보관하고 있으면 그대로 옮긴다. 없으면 **새 키 쌍을 만들어** 새 `kid`로 함수에 넣고, 메신저 설정 `ticket_public_keys`에 새 공개 키를 **둘째로 더한다**(메신저는 키 둘을 함께 받는다). 이전이 끝나면 옛 키를 뺀다. 이 교체를 리허설에서 한 번 해 본다.
- Auth 설정: 가입 승인제, 이메일 확인 끔(관리자 승인으로 대신), 비밀번호 규칙, 세션 길이를 클라우드 대시보드 값과 맞춰 `.env`에 둔다. [확인] 메일 발송을 쓰는 흐름이 없는지(관리자 재설정은 Edge Function이라 메일이 필요 없다).
- `app_meta`: DB와 함께 옮겨 간다. `messenger_endpoint`, 기능 플래그도 그대로.

---

## 9. 앱 주소 전환과 옛 앱 처리

| 시점 | 클라우드 | 서버 PC | 앱 |
| --- | --- | --- | --- |
| 이전 전 | 운영 | 리허설 통과, 빈 인스턴스 대기 | 0.7.x (클라우드) |
| ① 공지 (하루 전) | | | |
| ② 쓰기 정지 | `app_meta.min_app_version`을 0.8.0으로 → 0.7.x는 **읽기 전용** 배너 [기존 동작]. 함께 쓰기 RPC의 `authenticated` 실행 권한을 회수하는 "정지" SQL 적용(되돌림 SQL 같이 준비). 직후 클라우드 전체 백업 | | 0.7.x 읽기만 |
| ③ 덤프·복원·Storage 복사·점검 | 읽기만 | 복원 | |
| ④ 0.8.0 릴리스 공개 | 정지 유지 | `app_meta.min_app_version`=0.8.0 | 자동 업데이트가 0.8.0을 받는다 → 다시 로그인 |
| ⑤ 확인 | 정지 유지(보관) | 운영 | 0.8.0 |

- 0.8.0은 **서명된 릴리스**로 GitHub `latest.json`에 올린다 [기존 경로]. 업데이트 확인은 Supabase와 무관해서 전환 중에도 된다.
- 0.8.0 설치 파일은 ② 전에 빌드·서명해 **초안 릴리스**로 올려 둔다. ④에서 공개만 한다.
- 오래 꺼져 있던 PC: 0.7.x가 켜지면 읽기 전용 배너와 업데이트 알림을 본다. 0.6.x 이하도 같은 `min_app_version` 확인이 있다.
- `pt` CLI: 앱에 들어 있는 `pt.exe`가 같이 바뀐다. 따로 설치한 사람은 `pt login`을 다시 한다.

---

## 10. 다운타임과 롤백

### 10.1 다운타임 예상 (쓰기 정지 시간)

| 단계 | 예상 | 근거 |
| --- | --- | --- |
| 쓰기 정지 + 클라우드 전체 백업 | 5~10분 | DB 36MB, 첨부 27MB |
| 덤프·복원 | 5~10분 | 같은 크기. 리허설 값으로 고친다 |
| Storage 복사·대조 | 5분 | 213개 |
| 점검(SQL, 로그인, 첨부, 알림) | 15분 | |
| 릴리스 공개·첫 업데이트 확인 | 10~15분 | |
| **합계** | **약 45분~1시간** | 읽기는 내내 된다(클라우드). 메신저·음성은 영향 없다 |

퇴근 뒤나 주말에 한다.

### 10.2 롤백

| 언제 | 방법 | 잃는 것 |
| --- | --- | --- |
| ④ 공개 전 | 클라우드 "정지 되돌림" SQL, `min_app_version`을 원래대로. 초안 릴리스 삭제 | 없음 |
| ④ 공개 뒤, 서버 PC에서 쓴 것이 없거나 버려도 될 때 | 클라우드 정지를 풀고 0.8.1(클라우드 주소)을 릴리스 | 전환 뒤 쓴 것 |
| ④ 공개 뒤, 쓴 것을 살려야 할 때 | 같은 이전 도구를 거꾸로(서버 PC → 클라우드) 돌린 뒤 0.8.1(클라우드 주소) 릴리스 | 없음(다시 쓰기 정지 약 1시간) |

- 클라우드 프로젝트는 **30일 동안 지우지 않는다.** 무료 프로젝트는 일주일 활동이 없으면 일시 중지되지만 대시보드에서 다시 켤 수 있다. 30일 뒤 오너 확인으로 지운다.
- 쓰기 정지 직후 클라우드 전체 백업을 따로 받아 둔다: 개발 PC `backups\pre-selfhost-<날짜>\`(기존 `npm run backup` 형식, 암호화)와 Google Drive `FolioMessenger\pre-selfhost\`.

---

## 11. 릴리스 순서 [제안]

1. **0.7.0 — 채널 종류 + 음성.** 앱 릴리스와 함께 서버 PC 작업이 필요하다: 메신저 서버 업데이트, LiveKit 설치, Caddy `/rtc` 경로, 공유기 7881/TCP·7882/UDP. **서버 PC를 바꾸는 일이므로 이 단계도 오너 승인 뒤에 한다.**
2. **0.8.0 — 데이터 서버 전환.** 오너 승인 뒤.

이유:

- 음성·채널 종류는 데이터 이전과 무관하고 되돌리기 쉽다(메신저 서버를 앞 판으로, LiveKit 서비스 중지). 먼저 내면 팀이 빨리 쓰고, 이전 날에 바뀌는 것이 줄어든다.
- 로컬 중계가 음성 신호에서 먼저 실제로 돌아 본다. 이전 날 처음 쓰는 코드가 줄어 이전 위험이 낮아진다.

---

## 12. 보안 정리

- 새로 인터넷에 닿는 것: LiveKit(7881·7882, 미디어만). 8443은 기존 Caddy에 경로만 더한다. Postgres·Kong·Studio·LiveKit API는 localhost.
- self-host 비밀(JWT 비밀, `service_role`, DB 비밀번호, LiveKit API 비밀)은 서버 PC에서 각 서비스 계정만 읽는다. 앱에는 `anon` 키(공개 값)만 들어간다 [기존 규칙과 같다].
- Caddy에서 경로마다 요청 크기와 시간을 제한한다. `/auth/v1`에 IP당 요청 한도.
- GoTrue 관리자 API(`/auth/v1/admin`)는 `service_role`만 된다. Edge Function 안에서만 쓴다 [기존].
- 음성 웹훅은 서명과 본문 해시로 확인하고, Caddy가 밖에서 오는 그 경로를 막는다.
- 서버 PC 관리자는 DB 전체를 읽을 수 있다. 메신저와 같은 고지를 팀에 한다.

---

## 13. 테스트 계획

| 대상 | 방법 |
| --- | --- |
| 마이그레이션·RLS·RPC | 테스트 DB에 `npm run test:db`(pgTAP), `test:db:lite` 그대로 |
| 로컬 중계 | Rust 단위 시험(경로 비밀, Host·Origin, 허용 경로, 한 연결 한 요청, 고정 CA, 내부 주소 우회, WebSocket 업그레이드). rcgen 사설 CA로 띄운 시험 서버 |
| 이전 도구 | 테스트 클라우드 프로젝트 → 깨끗한 self-host 두 번, 8.1 통과 조건 |
| 채널 종류 | 메신저 서버 vitest(제목 필수·음성 쓰기 거부·DM은 chat·검색), 앱 vitest, 프로토콜 호환 [완료] |
| 음성 | 메신저 토큰·웹훅·맞추기·내보내기 시험 [완료]. 개발 PC에서 LiveKit `--dev` + 앱 두 개로 입장·말하기·나가기 |
| 백업·복구 | 리허설 한 번(7.2) |
| 실제 망 | 오너와 함께: 밖·안에서 8443 경로, UDP 7882 음성, UDP 막힌 망에서 TCP 7881 |

---

## 14. 공수

| 일 | 대략 |
| --- | --- |
| 채널 종류(서버·프로토콜·앱·CLI) | 완료 |
| 음성 서버 쪽(토큰·웹훅·맞추기) | 완료 |
| 음성 앱(로컬 중계, `livekit-client` 화면) | 3~4일 |
| LiveKit 설치 단계(`install.bat`) | 1~2일 |
| self-host 설치 스크립트(`folio-data.bat`) | 3~4일 |
| 이전 도구·리허설 | 3~4일 |
| 백업 확장·복구 리허설 | 2일 |

---

## 15. 위험

| 위험 | 대응 |
| --- | --- |
| WSL2가 재부팅 뒤 로그인 없이 안 뜬다 | 전용 계정 서비스(`FolioDataHost`) + keepalive 점검. 2.3 통과 조건을 못 넘으면 이전하지 않는다 |
| Windows 업데이트가 WSL·Docker를 깨뜨린다 | 이미지 태그 고정, 점검 메뉴가 API 응답 확인, 앱 위쪽 경고(백업 기록 경고와 같은 자리) |
| 클라우드와 self-host의 버전 차이로 복원 실패 | Postgres 17 맞춤, Auth·Storage는 같거나 새 버전. 리허설 복원 오류 0을 통과 조건으로 |
| 로컬 중계가 Supabase·Realtime과 안 맞는다(CORS, WebSocket) | 0.7.0에서 음성으로 먼저 돌리고, 0.8.0 후보를 테스트 DB에 붙여 전 화면 확인. 막히면 도메인 + 공인 인증서 안을 다시 비교(Q-1) |
| 서버 PC 한 대에 모두 모인다(단일 장애점) | 매일 암호화 백업 + 분기 복구 예행. 디스크 고장 시 새 PC에 `install.bat`·`folio-data.bat` → 복구 |
| 공용 PC의 다른 사용자 | 데이터 폴더 ACL, WSL 배포판은 전용 계정, 비밀 파일 권한 600 |
| UDP·비표준 TCP를 막는 망에서 음성 불가 | 4.2. 사례가 생기면 TURN/UDP 3478 |
| 음성 품질(사무실 업로드 대역폭) | 15명 모두 말해도 서버 업로드 약 15×14×40kbps ≈ 8Mbps가 최악. 실제로는 말하는 사람만 보낸다 |

---

## 16. 오너 확인할 것

- **Q-1** 도메인을 쓰지 않는 결정을 유지하는가(유지하면 3장 로컬 중계, 바꾸면 공인 인증서로 더 단순해진다). [제안] 유지.
- **Q-2** 서버 PC의 Windows 버전, WSL2를 켤 수 있는지(BIOS 가상화), 디스크 여유(최소 40GB), 전용 로컬 계정 `folio-data`를 만들어도 되는지.
- **Q-3** 메신저 티켓 서명 비밀 키(`MESSENGER_TICKET_PRIVATE_KEY`)를 보관하고 있는가(없으면 8.4의 키 교체).
- **Q-4** 이전 날짜·시간(쓰기 정지 약 1시간).
- **Q-5** 공유기에서 7881/TCP·7882/UDP를 172.30.1.58로 여는 일.
- **Q-6** 이전 리허설용 테스트 Supabase 클라우드 프로젝트를 하나 더 만들어도 되는가(무료).
