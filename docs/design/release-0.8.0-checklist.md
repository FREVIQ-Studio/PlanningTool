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

- [ ] 0.8.0 서버 모드: `VITE_APP_BACKEND=server`, `VITE_APP_SERVER_ENDPOINT`, `VITE_SUPABASE_PUBLISHABLE_KEY`=서버 anon_key.
- [ ] 0.8.1 클라우드 모드(롤백용)를 미리 빌드·서명해 둔다.
- [ ] 시험 설치로 서버 접속(빈 DB)을 확인한다: 로그인 화면, `/auth/v1/health`, 실시간 연결.

## D. 전환 (시작 전에 코디네이터에게 알린다)

설계 6.3의 1~7, 중단 기준 그대로.

## E. 확인과 뒷정리

- [ ] 동작 확인, 백업에 Folio DB·첨부가 들어갔는지 확인, 복구 리허설 결과 기록, 클라우드는 2주 뒤 종료.
