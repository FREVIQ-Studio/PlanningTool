# selfhost-voice-design v0.1 검토 (Codex gpt-6-luna, 2026-12-11)

- 대상: selfhost-voice-design.md v0.1. 반영 결과는 v0.2 머리말과 각 장에 있다.

## 총평

방향은 가능하지만 **현 설계만으로는 이전 당일 안전한 복원과 외부 음성 연결을 보장하기 어렵습니다.** 아래 항목을 먼저 고치거나 리허설 통과 조건으로 명시해야 합니다. 심각도순입니다.

### 치명적 — 이전 전 해결

1. **복원 절차가 서로 충돌합니다.** 8.1은 빈 self-host DB에 앱 마이그레이션을 먼저 적용하고, 8.2는 클라우드의 전체 스키마·데이터 덤프를 복원합니다. 두 경로를 겹치면 객체가 중복되거나 덤프와 초기화된 Auth/Storage 스키마가 충돌할 수 있습니다. 테스트용 환경도 운영 복원 경로와 분리하고, 대상은 공식 절차에 맞춘 깨끗한 인스턴스에서 검증하세요. 공식 이전은 `roles.sql → schema.sql → data.sql` 순이며, `supabase db dump`는 내부 객체를 걸러냅니다. [플랫폼에서 self-host로 복원](https://supabase.com/docs/guides/self-hosting/restore-from-platform)

2. **백업 아카이브 형식과 복원 명령이 맞지 않습니다.** 설계의 `pg_dump -Fc`는 custom 형식인데, `folio-data.bat restore`는 SQL 파일처럼 “롤·스키마·데이터 순서”로 복원한다고만 합니다. custom 형식에는 `pg_restore`가 필요합니다. 또한 DB와 Storage 파일을 따로 백업하면 둘 사이에 쓰기가 발생해 메타데이터와 객체가 어긋날 수 있으므로, 쓰기 정지나 일관된 백업 시점과 복구 후 대조 절차를 정하세요.

3. **로컬 중계는 기존 Rust 코드를 재사용하는 수준이 아닙니다.** [endpoint.rs](../../../src-tauri/src/chat/endpoint.rs)는 메신저용 HTTPS 주소와 CA 검증을 다룹니다. HTTP/WebSocket 프록시, 경로 비밀, Origin 검증, 요청 헤더·CORS 처리 기능은 없습니다. [supabase.ts](../../../app/src/lib/supabase.ts)는 현재 빌드 URL로 클라이언트를 만듭니다. 브라우저 Origin과 CORS, `Host`·SNI, Supabase 경로 접두어 제거, Realtime WebSocket 업그레이드까지 포함한 별도 설계·프로토타입이 필요합니다. 특히 중계 비밀이 앱 페이지에 노출되므로 이를 인증 수단으로 간주하면 안 됩니다.

4. **`VITE_SUPABASE_PUBLISHABLE_KEY`와 “self-host anon 키”를 명확히 하세요.** 문서의 `anon` 키가 기존 HS256 JWT인지 새 `sb_publishable_…` 키인지 불분명합니다. self-host Compose의 API 키/JWT 서명 설정과 앱 빌드 값을 한 가지 방식으로 고정하고, Auth·PostgREST·Storage·Realtime이 같은 키 설정을 쓰는지 검증해야 합니다. 클라우드 JWT와 새 서버 JWT가 달라 재로그인한다는 내용은 맞습니다. `auth.users`의 bcrypt 해시와 ID도 정상 덤프·복원이 되면 유지될 수 있지만, GoTrue/Auth 스키마 버전 차이까지 자동 호환된다는 뜻은 아닙니다. [복원/Auth 고려사항](https://supabase.com/docs/guides/self-hosting/restore-from-platform), [비밀번호 해시](https://supabase.com/docs/guides/auth/password-security)

### 높음 — 외부 접속·복구 검증 필요

5. **Storage 이전은 방향은 맞지만 선행 설정이 빠졌습니다.** 객체를 볼륨에 직접 복사하면 안 되고 S3 프로토콜을 쓰라는 설명은 정확합니다. 다만 대상 self-host에서 S3 프로토콜 엔드포인트를 활성화하고, 양쪽 자격 증명·버킷 설정·복사 재시도와 객체 메타데이터를 검증하는 단계를 추가하세요. Supabase 공식 복원 가이드에는 Storage 객체 이전이 포함되지 않습니다. [Storage 객체 복사](https://supabase.com/docs/guides/self-hosting/copy-from-platform-s3)

6. **LiveKit의 7881 TCP는 TURN 대체가 아닙니다.** 7882 UDP 단일 mux와 7881 ICE/TCP는 유효한 구성일 수 있지만, 일부 회사망은 비표준 TCP도 막고 NAT 조합에 따라 직접 연결이 실패합니다. “UDP 차단이면 7881로 연결”을 보장 조건으로 쓰지 말고 TURN 포함 여부와 실패 시나리오를 결정하세요. TURN/TLS는 기본적으로 443을 요구해 SVN과 충돌한다는 점은 맞습니다. [LiveKit 포트·방화벽](https://docs.livekit.io/transport/self-hosting/ports-firewall/), [LiveKit TURN 배포](https://docs.livekit.io/transport/self-hosting/deployment/)

7. **LiveKit 브라우저 연결과 사설 인증서를 실제로 입증해야 합니다.** Windows 바이너리 제공 자체는 사실입니다. 다만 공식 배포 안내는 기본적으로 공개 신뢰 CA 인증서가 있는 도메인을 전제로 하며, WebView2가 사설 CA를 무조건 거부하는 것도 아닙니다. Windows 신뢰 저장소에 루트를 설치하면 신뢰될 수 있지만, 이 설계는 설치를 피하려고 중계를 둡니다. 중계된 WSS와 브라우저의 직접 ICE 미디어 경로를 함께 시험하고, 마이크 권한·장치 선택·트레이 상태에서의 동작도 확인하세요. [LiveKit Windows 실행 안내](https://docs.livekit.io/transport/self-hosting/local/), [WebView2 인증서 오류 처리](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.servercertificateerrordetected)

8. **WSL 부팅 작업은 `wsl.exe … -- true`만으로는 운영 보장이 아닙니다.** WSL 배포판과 `.wslconfig`는 사용자별이고, systemd와 부팅 설정도 WSL 버전 및 Windows 버전에 의존합니다. 서비스가 살아 있는 동안 배포판이 유지되는지, 재부팅·사용자 로그아웃·Windows 업데이트 뒤에도 API가 응답하는지 무로그인 시험과 자동 복구 점검을 추가하세요. [WSL 설정·systemd·부팅 옵션](https://learn.microsoft.com/en-us/windows/wsl/wsl-config)

9. **Realtime 발행은 덤프만 믿지 말고 실제 구독을 확인하세요.** `change_log`가 `supabase_realtime` publication에 들어 있어야 Postgres Changes 구독이 동작합니다. 복원 후 `pg_publication_tables`에서 테이블 포함 여부를 확인하고, 앱 알림까지 도달하는 통합 시험을 인수 조건으로 두세요. 공식 문서도 구독 테이블을 publication에 추가하도록 안내합니다. [Postgres 변경 구독 설정](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes)

10. **Edge Function은 “볼륨에 같은 코드 복사”만으로 배포되지 않습니다.** self-host 실행 설정, 각 함수의 환경 변수·JWT 검증 설정, 새 Supabase 키와 외부 비밀을 함수별로 구성해야 합니다. 특히 `messenger-ticket` 서명 키, `kid`, `aud`는 메신저와의 호환 및 교체 절차를 리허설에 포함하세요. 보관해 둔 비밀이 없다면 “같은 값을 옮긴다”는 계획은 성립하지 않습니다.

### 중간 — 범위·운영 위험

11. **“Free 500MB·Storage 1GB”를 다운타임 산정 근거로 쓰지 마세요.** 계정의 실제 용량과 현재 데이터 크기를 측정하고, 그보다 큰 데이터·느린 업로드·재시도·버전 불일치 사례로 시간을 재야 합니다. 공식 복원 문서도 플랫폼과 self-host 간 Postgres 및 Auth/Storage 버전 차이와 누락 테이블·컬럼 가능성을 경고합니다. [버전 차이와 복원 주의사항](https://supabase.com/docs/guides/self-hosting/restore-from-platform)

12. **채널 `mode`의 적용 범위가 부족합니다.** 생성·수정뿐 아니라 모든 쓰기 RPC, 메시지 조회/동기화, 검색, 첨부, 스레드 댓글, CLI까지 음성 채널 쓰기 거부와 포럼 제목 필수 규칙을 서버에서 강제해야 합니다. 기존 스레드 자료를 포럼 글로 어떻게 취급할지, 기존 클라이언트 최소 버전 강제가 어느 경로에서 적용되는지도 정하세요.

13. **음성 권한 회수에는 퇴장 경로와 장애 처리가 더 필요합니다.** 10분 토큰은 발급 뒤 권한이 바뀌어도 만료 전까지 유효할 수 있습니다. 명시적 leave/kick, 세션 종료 시 `deleteParticipant`, 중복 로그인·재접속, 웹훅 재시도/위조, LiveKit 장애 후 참여자 상태 재동기화를 정의하세요.

14. **운영·복구 목표가 빠졌습니다.** 이 PC가 DB·파일·메신저·음성을 함께 맡으면 전원·디스크·인터넷 장애가 팀 전체 중단으로 이어집니다. 허용 복구 시점/시간(RPO/RTO), 오프사이트 백업 확인, WSL/Compose/LiveKit 업그레이드·롤백, 디스크·WAL·로그 감시를 정하세요. WSL 백업 경로도 Windows `D:\…`와 Linux `/mnt/d/…` 경로를 구분하고 마운트·ACL·권한을 확인해야 합니다.

**권장 순서:** 먼저 깨끗한 self-host 대상에 공식 방식의 DB 복원과 S3 Storage 복사를 끝까지 시연하세요. 별도로 Rust 중계에서 Auth·REST·Storage·Realtime·LiveKit 신호를 연결하는 얇은 프로토타입을 만들고, 외부망 음성에 TURN 없이 성공하는 범위를 측정하세요. 둘 중 하나라도 막히면 도메인과 공개 신뢰 인증서를 사용해 브라우저 프록시를 단순화하는 안을 우선 비교하는 편이 낫습니다.