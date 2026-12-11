# messenger/installer — 서버 PC 설치·운영 스크립트

설계: [docs/design/messenger-design.md](../../docs/design/messenger-design.md) 12장. 운영자용 안내: [docs/design/messenger-operator-guide.md](../../docs/design/messenger-operator-guide.md).

```
install.bat              설치·수리 (관리자 권한을 스스로 얻는다. ASCII만)
messenger.bat            제어 메뉴·명령 (ASCII만)
ops/
  install.ps1            설치 단계 0~9
  messenger.ps1          status start stop restart logs verify backup restore update rollback config uninstall (+ 내부용 update-apply)
  fm-core.ps1            인코딩, 실행 방식, 로그(비밀 가림), 설정 읽기·쓰기, 입력, 외부 프로그램 호출
  fm-spec.ps1            순수 함수: 값 검증, 서비스 SID, 폴더 권한 계획, Caddyfile, WinSW XML, endpoint.json
  fm-system.ps1          서비스·방화벽·ACL·포트·TLS 시험·환경 점검 (real / dryrun / test)
  fm-ops.ps1             설치와 운영이 함께 쓰는 단계(배포물 복사, 폴더, 비밀, 백업 요청 등)
  fm-checks.ps1          사전 점검(0단계)과 검증 8항목(+ verify 추가 4항목)
tools/
  New-ReleaseLayout.ps1  배포물(12.1) 폴더·zip을 만든다. -Stub이면 가짜 실행 파일로 시험용을 만든다
  check-encoding.mjs     *.bat ASCII·CRLF, *.ps1 UTF-8 BOM 검사 (--fix)
  stub/FolioMessengerStub.cs  시험용 가짜 folio-messenger.exe·caddy.exe·winsw.exe(Folio: initdb·pg_ctl·postgrest 등도)
tests/                   Pester 시험 (Pester 3.4와 5 모두)
```

## 실행 방식

| 방식 | 켜는 법 | 하는 일 |
| --- | --- | --- |
| real | 기본 | 이 PC를 실제로 바꾼다. 관리자 권한 필요 |
| dryrun | `install.bat --dry-run` | 아무것도 바꾸지 않는다. 바꿀 일을 `[계획]`으로 보인다. 조회(서비스, 포트, 전원, Defender)는 실제로 한다 |
| test | 환경 변수 `FM_MODE=test`, `FM_FAKE_STATE=<json 경로>` | 파일은 지정한 임시 폴더(`--root`)에 실제로 쓰고, 서비스·방화벽·ACL·네트워크 시험은 가짜 상태 파일에 기록한다. 관리자 권한이 필요 없다. `C:\FolioMessenger`는 거부한다 |

test 방식 전용 환경 변수: `FM_BACKUP_PASSWORD`(`--non-interactive`일 때만 읽는다), `FM_FAKE_HEALTHZ_FAIL_VERSION`(그 버전이 설치되면 /healthz 실패), `FM_FAKE_PUBLIC_UNREACHABLE=1`, `FM_STUB_SCHEMA_CHANGED=1`(가짜 실행 파일의 rollback-info), `FM_FAKE_FOLIO_FAIL_VERSION`(그 버전이 설치되면 Folio 서버 점검 실패), `FM_STUB_FOLIO_MIGRATE_FAIL=1`(가짜 folio-db-migrate 실패), `FM_STUB_FOLIO_IMPORT=mismatch|notempty`(가짜 folio-import 점검 실패·비어 있지 않음). 가짜 실행 파일은 부른 명령을 `<FM_FAKE_STATE>.calls`에 적는다.

## 시험

```
powershell.exe -NoProfile -ExecutionPolicy Bypass -File messenger\installer\tests\Run-Tests.ps1
node messenger/installer/tools/check-encoding.mjs
```

Windows PowerShell 5.1에서 돈다(가짜 실행 파일을 `Add-Type`으로 컴파일한다). 이 PC의 서비스·방화벽·`C:\FolioMessenger`를 건드리지 않는다. 실제 ACL 시험(`Acl.Tests.ps1`)만 임시 폴더에 진짜 ACL을 건다.

## 서버 실행 파일과의 계약

설치·운영 스크립트는 판단이 들어가는 일을 `folio-messenger.exe <하위 명령>`에 맡긴다(설계 12.1). 서버 구현은 아래를 지킨다.
모든 하위 명령은 표준 출력에 **JSON 객체 한 개**를 쓰고, 성공이면 종료 코드 0이다. 실패면 0이 아닌 코드와 `{"ok":false,"error":"..."}`.
**백업 암호는 표준 입력 첫 줄로만 받는다**(`--passphrase-stdin`). 명령줄 인자·로그·오류 문장에 넣지 않는다.

| 하위 명령 | 출력 | 쓰는 곳 |
| --- | --- | --- |
| `serve --config <config.json> --exit-with-parent` | (서비스) | `FolioMessenger` 서비스(WinSW). 중지 신호에 1012로 닫고 WAL 체크포인트 뒤 끝난다. 부모(WinSW)가 사라지면 스스로 끝난다(0단계 결과 6.1) — **서버에 있음** |
| `backup-service --config <config.json> --exit-with-parent [--once]` | (서비스) | `FolioMessengerBackup`(WinSW). 매일 `backup.daily_at`에 백업하고, `<data>\backups\run-now.json`이 생기면 곧바로 한 번 한다(5초 안에 보기). `--once`는 요청 하나를 처리하고 끝난다 |
| `version` | `{ok, version, schema?}` | 설치 2단계(Defender 첫 검사용 실행), 업데이트·되돌리기. **`schema`(DB 스키마 번호)를 더해야** 되돌리기가 스키마 변경을 안다. 없으면 `rollback-info`의 `schema_changed`만 쓴다 — 서버에 `version`은 있음 |
| `check-config --config <p>` | `{ok}` | 설치 2단계 — **서버에 있음** |
| `backup-keygen --recovery-out <p> --passphrase-stdin` | `{ok, public_key}` | 설치 7단계. 파일이 있으면 덮어쓰지 않고 실패 |
| `backup-key-info --recovery <p> --passphrase-stdin` | `{ok, public_key}` / 암호 틀림 3 | 새 PC 설치(기존 recovery-key.age 다시 쓰기) |
| `backup-verify --config <p> --latest --passphrase-stdin` | `{ok, checked}` | 설치 검증 7번: 방금 만든 백업을 풀어 manifest와 대조 |
| `backup-list --config <p>` | `{ok, dates:[yyyy-MM-dd…]}` | 복구 날짜 고르기 |
| `restore --config <p> --date <d> --target <빈 폴더> --caddy-data <p> --passphrase-stdin` | `{ok, files, caddy_files}` | 복구. target에 데이터 폴더 구조로 풀고, 해시 대조, `integrity_check`+FTS 검사, `sessions`·`used_tickets` 비우기, `instance_epoch` 새로. 사설 CA는 caddy-data의 `pki\authorities\local\`에 되돌리고, CA를 되돌렸으면 `certificates\local\`(지금 CA가 낸 서버 인증서)을 지운다 |
| `verify-release --zip <p> --sig <p>` | `{ok}` | 업데이트 서명 검증(minisign 공개 키는 실행 파일 안) |
| `rollback-info --config <p> --snapshot <db 사본>` | `{ok, messages_since, schema_changed}` | 되돌리기 전 잃을 메시지 수 |
| `folio-serve --config <folio.json> --exit-with-parent` | (서비스) | Folio 서버(docs/design/folio-server-design.md). 설명은 `messenger/folio/src/ops/cli.ts` |
| `folio-check-config --config <folio.json>` | `{ok, ticket}` | 설정·비밀 파일·저장 폴더·DB 접속 확인 |
| `folio-db-passwords --admin-url-file <f> --secrets-dir <d> [--bootstrap <sql>]` | `{ok, roles, created, db_created}` | 로그인 역할 4개(postgres, authenticator, folio_server, folio_backup) 비밀번호를 없으면 만들고 정한다. `<d>\<역할>.url`에 접속 주소. `--bootstrap`이면 먼저 DB를 만들고 부트스트랩해 역할을 둔다(새 클러스터) |
| `folio-db-migrate --admin-url-file <f> --owner-url-file <f> --bootstrap <sql> --migrations <dir>` | `{ok, applied, skipped, created}` | DB 만들기 → 부트스트랩(슈퍼유저) → 마이그레이션(postgres) |
| `folio-restore-db --admin-url-file <f> --pg-bin <d> --dump <p> --bootstrap <sql>` | `{ok, restored, previous, profiles}` | `restore`가 푼 `<target>\folio\folio.dump`로 새 DB를 만들어 바꿔 넣는다. 이전 DB는 `folio_before_<시각>`으로 남는다 |
| `folio-dump-db --admin-url-file <f> --pg-bin <d> --out <p>` | `{ok, bytes}` | 업데이트 직전 Folio DB 사본(pg_dump -Fc). 파일이 있으면 실패 |
| `folio-import --bundle <d> --recovery <recovery-key.age> --passphrase-stdin --admin-url-file <f> --pg-bin <d> --bootstrap <sql> --storage-dir <d> --work <d>` | `{ok, problems, tables, rows, files, previous, source_host}` | 이전 묶음을 빈 Folio DB에 넣고 점검한다. 비어 있지 않으면 바꾸지 않고 실패, 점검 실패는 종료 코드 5. 나머지 이전 명령(개발 PC에서 쓰는 `folio-export-cloud` 등)은 `messenger/server/src/main.ts` 머리 주석 |

스크립트와 서버가 주고받는 파일:

| 파일 | 쓰는 쪽 → 읽는 쪽 | 내용 |
| --- | --- | --- |
| `C:\FolioMessenger\config\config.json` | 스크립트 → 서버·백업 | 아래 "설정 파일". 비밀 없음 |
| `C:\FolioMessenger\config\proxy-secret` | 스크립트 → 서버 | 프록시 비밀 한 줄. Caddy는 Caddyfile에 박힌 같은 값을 `X-Folio-Proxy-Secret` 헤더로 보낸다. 서버는 이 헤더가 다르면 **403**(검증 4번이 401/403을 기대) |
| `<data>\backups\run-now.json` | 스크립트 → 백업 서비스 | `{request_id, requested_at}`. 처리 뒤 지운다 |
| `<data>\backups\last_backup.json` | 백업 서비스 → 스크립트·서버 | `{request_id?, ok, finished_at(ISO), db_snapshot, files_added, caddy_files, caddy_warning?, error?}`. `caddy_files`는 백업에 담은 사설 CA 파일 수(`caddy\data\pki\authorities\local`, 백업 계정은 이 폴더만 읽기). 읽지 못하면 백업은 만들고 0과 까닭을 남긴다. 원자적으로 쓴다 |
| `<data>\run\status.json` | 서버 → `messenger.bat status` | `{connections, db_bytes, files_bytes, version, updated_at}`. 30초마다(선택. 없으면 status가 DB 크기만 보인다) |
| `<data>\backups\backup.lock`, `<data>\messenger.lock` | 서버·백업 | 서버 브랜치가 정한 잠금 파일. 스크립트는 만들거나 지우지 않는다(권한만 건다) |
| `C:\FolioMessenger\logs\messenger\` | 서버 → `logs` 명령 | 날짜별 JSON 줄 로그. 가장 최근에 바뀐 파일을 보인다 |
| `C:\FolioMessenger\endpoint.json` | 스크립트 → 오너 → Folio 앱 | 설계 4.3 모양 `{urls, tls:{mode, ca_pem[]}, updated_at}` |

### 설정 파일 (`config.json`, schema 1)

```json
{
  "schema": 1,
  "public_ip": "203.0.113.10", "external_port": 8443, "server_port": 8443, "lan_ip": null, "internal_port": 8787,
  "data_dir": "D:\\FolioMessengerData", "cloud_dir": "C:\\Users\\owner\\My Drive\\Folio 백업", "tls_mode": "pinned",
  "ticket": { "aud": "folio-messenger:<workspace>", "public_keys": [ { "kid": "...", "alg": "Ed25519", "key": "..." } ] },
  "backup": { "public_key": "age1...", "daily_at": "03:30", "local_keep": 24 },
  "limits": { "storage_max_gb": 50, "files_total_bytes": 53687091200 },
  "reverify_hours": 2,
  "workspace": "<workspace>", "release_repo": "FREVIQ-Studio/PlanningTool",
  "install_root": "C:\\FolioMessenger", "proxy_secret_file": "C:\\FolioMessenger\\config\\proxy-secret",
  "log_dir": "C:\\FolioMessenger\\logs\\messenger", "backup_log_dir": "C:\\FolioMessenger\\logs\\backup",
  "caddy_data_dir": "C:\\FolioMessenger\\caddy\\data",
  "listen": { "host": "127.0.0.1", "port": 8787 }, "aud": "folio-messenger:<workspace>",
  "ticket_public_keys": [ { "kid": "...", "key": "..." } ], "workspace_name": "<workspace>",
  "created_at": "...", "updated_at": "..."
}
```

- 백업은 `cloud_dir\FolioMessenger\`에 쓴다(설계 12.5의 폴더 구조).
- `folio`(선택): `{pg_bin, backup_db_url_file, storage_dir, config_dir}`. 있으면 백업에 Folio DB(`folio\<stamp>.dump.age`, pg_dump -Fc), 첨부(`files\` 공용 저장소), 설정 폴더(`folio\<stamp>.config.json.age`)를 함께 담는다. `restore`는 `<target>\folio\`에 `folio.dump`, `storage\`, `config\`를 푼다.
- 서버가 모르는 키는 무시한다(서버 설정 검사는 zod 비엄격). 키를 지우거나 뜻을 바꿀 때는 `schema`를 올린다.
- `listen`, `aud`, `ticket_public_keys`, `workspace_name`, `limits.files_total_bytes`는 messenger-server 브랜치의 설정 형식이다. 스크립트가 `internal_port`·`ticket`·`workspace`·`limits.storage_max_gb`에서 **설정을 쓸 때마다 다시 만든다**(`Set-FmServerKeys`). 손으로 고치지 않는다.
- 파일 한 개 상한(25MB)은 서버가 정한다. 설정에 두지 않는다.

### `defaults.json` (릴리스에 넣는다)

```json
{ "ticket_aud": "folio-messenger:<workspace>", "ticket_public_keys": [ { "kid": "k1", "alg": "Ed25519", "key": "<공개 키>" } ],
  "workspace": "<workspace>", "release_repo": "FREVIQ-Studio/PlanningTool" }
```

### 배포물 (`folio-messenger-server-X.Y.Z-win-x64.zip`)

`New-ReleaseLayout.ps1 -ServerExe … -CaddyExe … -WinswExe … -Defaults … -Version X.Y.Z -Zip`가 설계 12.1의 구조를 만들고 `bin\versions.json`에 파일별 sha256을 적는다(`{server_version, schema, files:{"<상대 경로>":{sha256}}}`). 서명(`<zip>.minisig`)은 오너가 기존 minisign 키로 한다.

## 설계에서 정한 것과 이 구현이 고른 것

- 메신저·백업 서비스는 WinSW 래퍼 `C:\FolioMessenger\services\<서비스 이름>\<서비스 이름>.exe` + `.xml`(WinSW 2·3 모두 되는 방식). **Caddy는 WinSW 없이** `sc.exe create FolioMessengerCaddy binPath= "\"…\caddy.exe\" run --config … --adapter caddyfile"`로 직접 등록한다(0단계 결과). 세 서비스 모두 계정(`NT SERVICE\<이름>`)·지연 자동 시작·실패 시 5·30·60초 뒤 재시작·`failureflag 1`·`sidtype unrestricted`를 `sc.exe`로 맞춘다.
- 방화벽 규칙은 셋: `FolioMessenger-In`(caddy.exe + TCP 서버 포트), `FolioMessenger-Out-Block`·`FolioMessengerBackup-Out-Block`(**서비스 기준** 나가는 연결 차단. 두 서비스가 같은 exe를 쓰므로 프로그램 기준이 아니다 — 0단계 결과). 그룹 `Folio Messenger`.
- Caddyfile(0단계 결과 반영): `admin off`, `persist_config off`, `https_port <서버 포트>`, `default_sni <공인 IP>`, `skip_install_trust`, `protocols tls1.2 tls1.3`, `issuer internal { lifetime 72h }`(중간 인증서 기본 7일보다 짧게). `http_port`는 쓰지 않는다(`auto_https disable_redirects`라 80을 듣지 않는다). 프록시 비밀은 Caddyfile에 직접 넣는다(`caddy\`는 Caddy 계정만 읽는다. `{file.*}`는 0단계에서 확인하지 않았다).
- 실행 파일을 바꿀 때(설치 2단계, update)는 같은 exe를 쓰는 메신저·백업 서비스를 **둘 다 멈춘 뒤** 바꾼다.
- 설치 2단계는 복사한 exe를 한 번 실행하고 방금 잡힌 Defender 탐지(`Get-MpThreatDetection`)가 설치 폴더에 있으면 경고한다.
- 제거는 가상 서비스 계정 프로필(`ProfileList\<서비스 SID>`, `C:\Windows\ServiceProfiles\<이름>`)도 지운다. 쓰는 중이라 못 지우면 다시 시작한 뒤 지울 명령을 보인다.
- 음성(LiveKit, `docs/design/selfhost-voice-design.md` 4장): 배포물에 `bin\livekit-server.exe`가 있을 때만 켠다(`New-ReleaseLayout.ps1 -LivekitExe`, 시험은 `-Stub -StubVoice`). 서비스 `FolioLiveKit`(WinSW), 방화벽 `FolioLiveKit-In-TCP`(7881)·`FolioLiveKit-In-UDP`(7882, livekit-server.exe 기준). 신호는 127.0.0.1:7880에서만 듣고 Caddy가 같은 8443 사이트의 `/rtc*`를 넘긴다. `/v1/voice/webhook*`은 바깥에서 404(LiveKit이 메신저 내부 포트로 직접 부른다). API 비밀은 `config\livekit-secret`(메신저만)과 `config\livekit.yaml`의 `keys`(LiveKit만) 두 곳. LiveKit의 `key_file`은 Windows에서 권한 비트 검사가 늘 실패해 쓰지 않는다. 비밀은 없을 때만 만들고 백업하지 않는다.
- 443은 이 서버 PC에서 SVN이 쓴다(오너 확인). 443은 고를 수 없고, 고른 포트를 다른 프로그램이 쓰면 설치가 멈춘다. 다른 프로그램은 멈추거나 바꾸지 않는다. 기본 포트는 8443.
- 같은 망용 내부 주소(`lan_ip`)는 `endpoint.json`의 둘째 주소로만 들어가고, Caddy 인증서는 공인 IP 하나로만 낸다. 둘째 주소로 붙는 클라이언트는 **인증서 이름과 Host를 공인 IP로** 검증·전송해야 한다(앱 전송 계층과 `pt`가 맞춘다).
- 클라우드 폴더는 Google Drive for desktop의 **미러링 폴더**여야 한다. 스트리밍 드라이브(G: 같은 가상 드라이브)는 로그인한 사용자 세션에만 보여서 백업 서비스가 쓰지 못한다. 설치가 스트리밍 드라이브를 거부한다.
- 제거는 `config\`·`caddy\`(사설 CA)·`logs\`를 남긴다. 다시 설치하면 같은 루트로 이어져 다시 등록할 것이 없다. `/purge`는 이것과 데이터 폴더까지 지운다(클라우드 백업은 남긴다).
- 확인 낱말은 한글(복구·되돌리기·제거)과 영문(RESTORE·ROLLBACK·UNINSTALL) 둘 다 받는다. 콘솔에서 한글 입력이 안 되는 경우를 위해서다.

## Folio 서버 (`docs/design/folio-server-design.md` 3, 5, 6)

배포물에 `bin\postgrest.exe`가 있으면 켠다(`New-ReleaseLayout.ps1 -PostgrestExe … [-PgsqlDir <PostgreSQL 17 폴더>]`, 시험은 `-Stub -StubFolio [-StubNoPgsql]`). 한 번 켠 Folio는 배포물에서 빠져도 지우지 않는다(데이터가 있다).

- 배포물: `bin\postgrest.exe`, `folio\db\bootstrap.sql`, `folio\migrations\*.sql`(저장소의 `supabase/migrations` 전부), `pgsql\{bin,lib,share}`(PostgreSQL 17, 약 300MB라 **처음 설치용 배포물에만** 넣는다. 업데이트 배포물에 없으면 설치된 것을 그대로 쓴다).
- 서비스 셋(모두 127.0.0.1, `NT SERVICE\<이름>`, 지연 자동 시작, 실패 시 재시작): `FolioPostgres`(pg_ctl `runservice`를 `sc.exe`로 직접 등록, 5432), `FolioPostgREST`(WinSW, 3000, `PATH`에 `pgsql\bin`: libpq.dll), `FolioServer`(WinSW, `folio-messenger.exe folio-serve`, 8090). 뒤 둘은 `FolioPostgres`에 의존한다. 시작은 DB → PostgREST → FolioServer → 메신저 쪽, 멈춤은 메신저 쪽 → FolioServer → PostgREST → Caddy → DB.
- 방화벽: 받는 규칙은 없다(바깥은 Caddy 8443 하나). 셋 다 서비스 기준 나가는 연결 차단(`FolioPostgres-Out-Block`·`FolioPostgREST-Out-Block`·`FolioServer-Out-Block`).
- Caddy: 같은 사이트에서 `/rest/v1* /auth/v1* /storage/v1* /realtime/v1* /functions/v1*`을 127.0.0.1:8090으로 넘긴다. 프록시 비밀은 보내지 않고(FolioServer는 apikey·JWT로 막는다) `X-Forwarded-For`를 접속 주소로 다시 쓴다. 본문 한도 60MiB.
- 파일과 권한(메신저 서비스는 Folio 설정·DB·첨부에 권한이 없다):

| 위치 | 내용 | 읽는 서비스 |
| --- | --- | --- |
| `config\folio\` | `folio.json`, `jwt-secret`, `postgrest.conf`(비밀은 `@파일`), `messenger-ticket.pem` | 파일마다 쓰는 서비스, 백업 서비스(설정 폴더 전체를 암호화 백업에 담는다) |
| `config\folio-db\` | `admin.password`·`admin.url`(initdb 슈퍼유저 `folio_admin`), 역할별 `<역할>.password`·`.url` | `authenticator.url`은 PostgREST만, `folio_server.url`은 FolioServer만, `folio_backup.url`은 백업 서비스만. 나머지는 관리자만. 백업에 넣지 않는다 |
| `<데이터>\folio\pg` | PostgreSQL 클러스터(`postgresql.folio.conf`: 127.0.0.1, scram, 로그는 `logs\postgres`) | PostgreSQL 서비스만(백업은 pg_dump로 한다) |
| `<데이터>\folio\storage` | 첨부 | FolioServer 쓰기, 백업 서비스 읽기 |
| `pgsql\` | PostgreSQL 바이너리 | DB·PostgREST·백업 서비스, 사용자 그룹 읽기(initdb·pg_ctl은 관리자 권한을 버린 제한 토큰으로 자기를 다시 실행한다) |

- 설치 4b단계: 티켓 키 복사(응답 파일 `folio_ticket_key_file` 또는 대화형, 있으면 그대로. kid는 `folio_ticket_kid` 또는 공개 키가 하나면 그것) → 비밀(없을 때만) → `initdb`(없을 때만: UTF8, 로케일 C, scram. 비밀번호 파일은 지금 사용자의 임시 폴더에 잠시 두고 지운다) → 권한 → DB 시작 → `folio-db-passwords --bootstrap`(DB·역할을 먼저 만든다) → `folio-db-migrate` → `folio-check-config`. 티켓 키가 없으면 경고만 한다.
- 메신저 설정의 `folio`(백업 서비스가 읽는다)를 `Set-FmServerKeys`가 쓴다. 공개 키(`anon_key`)는 `config\folio\folio.json`에 있다. JWT 비밀에서 정해지므로(HS256, 만료 없음) 다시 설치해도 같다. 앱 빌드에 넣는다.
- 검증 13번: FolioServer `/healthz`와 PostgREST가 127.0.0.1에서 답한다. 사전 점검 0.9: 5432·3000·8090을 다른 프로그램이 쓰면 멈춘다.
- 업데이트: Folio DB 사본(`folio-dump-db`, `<데이터>\update\<시각>\folio.dump`) → 교체 → `folio-db-migrate` → 시작 → 점검. 마이그레이션을 시작한 뒤 실패하거나 점검이 실패하면 자동 되돌리기가 그 사본으로 Folio DB를 되살린다(`folio-restore-db`, 이전 DB는 `folio_before_<시각>`으로 남는다). `bin\previous\folio\`에 이전 마이그레이션 파일을 통째로 보관했다가 되돌린다. 손으로 하는 `rollback`도 새 마이그레이션이 있었으면 Folio DB를 사본으로 되돌린다(그 뒤 바뀐 내용은 사라진다고 알린다).
- 복구: 메신저 데이터와 함께 첨부를 되살리고, DB 클러스터 폴더는 이전 데이터에서 제자리로 옮긴 뒤 `folio-restore-db`로 덤프를 넣고 평문 덤프를 지운다. 되살린 Folio 설정(평문 비밀)은 `state\folio-restored-config-<시각>`(관리자만)에 두고 지금 설정을 쓴다(DB 비밀번호가 지금 클러스터와 맞는다). 지금 티켓 키가 없으면 백업의 것을 가져온다.
- 제거: Folio 서비스·규칙·`pgsql\`·`folio\`를 지운다. DB 클러스터와 `config\folio-db`는 남긴다(`/purge`는 지운다).
