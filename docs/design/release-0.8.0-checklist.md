# 0.8.0 진행 체크리스트 (Supabase → 서버 PC 이전, 메신저 서버 0.4.0)

오너 승인(Orca 139, 2026-12-12): 설계 `docs/design/folio-server-design.md` 6.3의 순서 A~E. 전환은 준비되는 대로 바로 한다. 메신저 티켓 키는 새로 만든다.

## A. 서버 릴리스 messenger-v0.4.0 (이 PC)

- [x] 메신저 서버 0.4.0(`messenger/server/package.json`, `src/version.ts`). 메신저 DB 스키마는 3 그대로다.
- [x] 새 메신저 티켓 키(Ed25519, kid `freviq-2026-12-folio`). 개인 키는 이 PC의 `C:\Users\minsung\Tools\folio-migration`(현재 사용자만 읽음)에 두고, 오너가 서버 PC로 옮긴 뒤 지운다.
- [x] `defaults.json`의 공개 키는 둘이다. 클라우드 함수 키 `freviq-2026-12`는 전환 전과 롤백(0.8.1)용이고, 새 키는 FolioServer용이다. 설치·업데이트는 매번 이 목록으로 메신저 설정을 맞춘다.
- [x] `build-sea.mjs` → `New-ReleaseLayout.ps1 -Version 0.4.0 -Schema 3 -Zip`. caddy·winsw·livekit은 0.3.0과 같은 것을 쓰고, `-PostgrestExe`(v16.8)·`-PgsqlDir`(PostgreSQL 17)를 더한다. 첫 설치용이라 pgsql을 넣는다.
- [x] 앱 업데이트 키로 zip을 서명하고, 설치된 0.3.0 실행 파일의 `verify-release`로 확인한다.
- [x] GitHub 릴리스 `messenger-v0.4.0`(latest 아님)에 zip·`.minisig`·`SHA256SUMS.txt`를 올린다.
- [x] 서명 확인(0.3.0 실행 파일 `verify-release` ok, 다시 받은 파일 해시 일치). PR #59, 릴리스 2026-12-12.

## B. 서버 PC에 Folio 더하기 (오너, 약 15~20분, 메신저는 1~3분 끊김)

1. `messenger.bat backup`이 성공하는지 본다.
2. 개발 PC에서 USB로 두 파일을 옮긴다: `messenger-ticket-folio.pem`(비밀), `folio-answers.json`.
3. GitHub 릴리스 `messenger-v0.4.0`의 zip을 받아 서명을 확인한다: `C:\FolioMessenger\bin\folio-messenger.exe verify-release --zip <zip> --sig <zip>.minisig` (결과에 `"ok":true`)
4. zip을 풀고, 그 폴더에서 관리자 명령 프롬프트로 `install.bat --answers <USB>\folio-answers.json`을 실행한다.
   - 메신저 설정·데이터·인증서·백업 키는 그대로다. 묻는 것이 없다.
5. 끝 점검에서 "Folio 서버" 항목이 통과인지 본다. 그 뒤 USB와 서버 PC에 복사한 키 파일을 지운다. 설치기가 `config\folio`로 복사해 두었다.
6. 개발 PC로 넘길 값(둘 다 공개 값): `C:\FolioMessenger\config\folio\folio.json`의 `anon_key`, `C:\FolioMessenger\endpoint.json`.

## C. 앱 빌드 (이 PC)

- [x] 0.8.0 서버 모드: `VITE_APP_BACKEND=server`, `VITE_APP_SERVER_ENDPOINT`(서버 `endpoint.json`, 주소 `https://14.37.84.73:8443`, 사설 루트 1개 고정), `VITE_SUPABASE_PUBLISHABLE_KEY`=서버 anon_key. `.env.local`은 읽지 않아 클라우드 주소가 번들에 없다. 업데이트 서명 확인, 번들 비밀 검사 통과.
- [x] 0.8.1 클라우드 모드(롤백용)를 빌드·서명해 두었다(브랜치 `rollback/0.8.1-cloud`, 머지하지 않음).
- [x] 빈 서버 접속(이 PC, 루트 고정): `/auth/v1/health` 200, REST는 익명 거절(42501), 실시간은 익명 구독을 `Unauthorized`로 거절. 앱 설치는 D 6번에서 했다(이 PC의 0.7.2가 쓰이고 있었다).
- 메모: `release:build -- --notes "<문장>"`은 셸에서 첫 낱말만 남는다. 만든 뒤 `latest.json`의 `notes`를 고친다(서명 대상이 아니다).

## D. 전환 (2026-12-12 04:05~04:16, 약 11분)

| 순서 | 결과 |
| --- | --- |
| 1 | 클라우드 `min_app_version`·`latest_app_version` 0.8.0(`update_app_meta_v2`, 관리자 클레임 트랜잭션). 이전 값 0.6.0·0.7.2 |
| 2 | 메인 체크아웃에서 `npm run backup` 완료 |
| 3 | 읽기 전용 내보내기 79초(표 37, 2132행, 첨부 213개) → 이 PC 시험 DB 마이그레이션 45개 → 넣기·점검 문제 0 → 서버 백업 공개 키로 묶음(29MB). 0.4.0 배포물의 실행 파일·pg 도구를 썼다 |
| 4 | 덤프 뒤 쓰기 없음(`change_log` 최대 id 32218 그대로) |
| 5 | 오너가 USB로 옮겨 메뉴 13(가져오기) 완료 |
| 6 | 원격 점검 통과: 옮긴 비밀번호로 로그인, 프로필(RLS), 행 수(profiles 9, documents 39), 첨부 해시, 세션 갱신, 실시간, 로그아웃, 서버 app_meta 0.8.0, 메신저 티켓(kid `freviq-2026-12-folio`). 이 PC에 0.8.0을 설치해 오너가 로그인·문서·첨부·메신저를 확인 |
| 7 | GitHub 릴리스 v0.8.0(Latest). 받은 `latest.json`이 0.8.0, 받은 설치 파일 해시가 빌드와 같다 |

이 PC의 평문 내보내기, 시험 DB, 티켓 개인 키 사본(`usb`, `usb.zip`)은 전환 직후 지웠다.

## E. 확인과 뒷정리

- [x] 동작 확인: 04:23과 05:18(1시간 뒤)에 원격 점검 통과(로그인, 행 수, 첨부 해시, 실시간, 서버 app_meta 0.8.0, 메신저 티켓 kid `freviq-2026-12-folio`). 클라우드 `change_log` 최대 id는 32218 그대로(새 쓰기 없음).
- [x] 백업 확인과 복구 리허설(오너, 서버 PC, 2026-12-12): "모두 통과". 지금 백업에 Folio DB·첨부가 들었고, 별도 DB로 되살려 대조했다. 결과 파일은 서버 PC `C:\FolioMessenger\logs\restore-drill-<시각>.txt`에 있다(내용은 받지 못했다). 스크립트: 서버 PC 관리자 PowerShell에서 `messenger/installer/tools/Test-FolioRestoreDrill.ps1`. 지금 백업 → 최신 백업 검사 → 임시 폴더에 풀기(사설 CA도 임시 폴더로) → Folio DB를 별도 이름 `folio_drill_<시각>`으로 되살리기 → 표 목록·행 수·첨부 수·루트 CA 대조 → 임시 DB·폴더 지우기. 결과는 `C:\FolioMessenger\logs\restore-drill-<시각>.txt`.
  - 이 PC에서 0.4.0 실행 파일로 만든 진짜 백업(가짜 설치 폴더, 개발 PostgreSQL)에 돌려 통과, 틀린 암호는 멈춤, 백업 뒤 쓰기는 "참고"로만 보이는 것을 확인했다.
- [x] 이 PC 뒷정리: 평문 내보내기, 시험 DB(개발 PostgreSQL의 남은 시험 DB 포함), 티켓 개인 키 사본, 0.8.0 빌드 사본을 지웠다. 0.8.1(롤백용) 서명 빌드는 클라우드를 끄기 전까지 `C:\Users\minsung\Tools\folio-migration\app-0.8.1-cloud`에 둔다.
- [ ] 서버 PC `C:\FolioMigration`과 USB의 묶음·키 파일 지우기(오너).
- [ ] 클라우드는 2026-12-26 이후 종료(오너).
