# 0.7.1 진행 체크리스트 (설정창·테마·음성 고도화·DM 통화·채널 초대, 메신저 서버 0.3.0)

오너 승인(Orca 142): PR #37·#40·#39·#38·#41과 위쪽 아이콘 정리 #43을 머지하고, 서버 0.3.0과 앱 0.7.1을 낸다. 0.8.0은 Supabase 이전용으로 남겨 둔다.

## A. 머지 (끝남)

- [x] 순서 #37(설정창) → #40(테마) → #39(음성) → #38(채널 초대·순서) → #41(DM 통화·플로팅) → #43(위쪽 아이콘 정리). 각 PR을 최신 main에 맞추고 전체 시험 뒤 merge commit.
- [x] 남은 연결: 음성 설정 패널을 `settings/slots/voice.tsx`에, 통화 창 테마를 `startTheme()`로, 음성 CSS 색을 토큰으로.

## B. 버전 (이 PR)

- [x] 앱·CLI 0.7.1(`package.json`, `package-lock.json`, `cli/package.json`, `cli/src/core/envelope.ts`, `src-tauri/Cargo.toml`·`Cargo.lock`, `tauri.conf.json`).
- [x] 메신저 서버 0.3.0(`messenger/server/package.json`, `src/version.ts`). DB 스키마 2 → 3(채널 초대·채널 순서).
- [x] 전체 검증: `npm run test:db:lite`, `npx vitest run`, `npx tsc -p app/tsconfig.json --noEmit`, `cargo test --offline --manifest-path src-tauri/Cargo.toml`, `npm run check-secrets`, `npx tsc -p cli/tsconfig.json --noEmit`, `npm run cli:test`, 메신저 `tsc`·`vitest`, 설치기 `messenger\installer\tests\Run-Tests.ps1`.

## C. 서버 배포물 (이 PC)

- [x] `node messenger/server/scripts/build-sea.mjs` → `folio-messenger.exe`.
- [x] 0.2.0 배포물과 같은 `caddy.exe`(2.11.9)·`winsw.exe`(2.14.2)·`livekit-server.exe`(1.14.0)·`defaults.json`으로 `New-ReleaseLayout.ps1 -Version 0.3.0 -Zip`.
- [x] 앱 업데이트 키로 zip 서명 → `<zip>.minisig`. **설치된 0.2.0 실행 파일**의 `verify-release`로 먼저 확인한다(서버 PC에서 확인하는 것이 그 실행 파일이다).
- [x] 리허설(실제 배포물, 2026-12-11 통과): 0.2.0 서버로 DB(스키마 2)를 만들고 데이터를 넣는다 → 0.3.0으로 바꿔 시작(스키마 3, 데이터 그대로, 기존 공개 채널이 '팀원 모두' 초대로 바뀜) → `rollback-info` → DB 사본과 0.2.0 실행 파일로 되돌려 다시 시작. 설치 스크립트의 `update`·`rollback`도 test 방식으로 실제 zip에 돌린다.
  - 실행 파일 리허설은 `FM_OLD_EXE=<0.2.0 exe> FM_NEW_EXE=<0.3.0 exe> npx vitest run --config messenger/vitest.config.ts release.rehearsal`(`messenger/server/test/release.rehearsal.test.ts`, 두 값이 없으면 건너뜀). 0.2.0 실행 파일은 스키마 3 DB를 열지 않는 것도 확인했다(되돌릴 때 DB 사본이 필요한 이유).
- [x] GitHub 릴리스 `messenger-v0.3.0`(latest 아님)에 zip·`.minisig`·`SHA256SUMS.txt`. 다시 받은 파일의 해시와 0.2.0 실행 파일의 서명 확인 통과.

## D. 서버 PC 업데이트 (오너, 중단 1~3분, 채팅만)

- [x] (오너, 2026-12-11) `messenger.bat backup` 성공 확인 → `messenger.bat update`(0.2.0 → 0.3.0) → `status`(서비스 넷 Running, 버전 0.3.0) → `verify`.
- [x] 바깥 확인(이 PC): `https://14.37.84.73:8443/v1/meta`가 0.3.0, `/rtc/validate` 401(LiveKit), TCP 7881 열림.

## E. 앱 릴리스 (서버 0.3.0 확인 뒤)

- [x] **서버를 먼저 올린다.** 0.7.1 앱이 옛 서버(0.2.0)를 만나면 채팅·음성 채널은 되지만, 통화·화면 공유·초대가 "서버 업데이트 필요"로 보이고 채널 순서는 이 PC에만 저장된다. '고른 사람만' 초대로 만든 공개 채널은 아무도 초대되지 않는다.
- [x] `npm run release:build -- --notes "…"`(서명, CSP 주입) → `node scripts/release-latest-json.mjs --notes …` → GitHub 릴리스 `v0.7.1`(latest).
- [x] `app_meta.latest_app_version` = 0.7.1. `min_app_version`은 그대로(0.6.0).

## F. 동작 확인 (오너, 설치본)

- 두 PC DM 통화: 전화 걸기, 상대 PC의 수신 창·벨(트레이에 숨긴 상태 포함), 받기 → 양쪽 플로팅 창, 부재중·거절 기록.
- 화면 공유: 창/화면 전체, 소리 공유, 크게 보기·팝아웃.
- 푸시투톡: 키를 정하고 다른 프로그램 창에서 눌러 말하기.
- 테마: 설정 → 모양에서 테마 바꾸기, 알림 창·통화 창도 같은 테마인지.
- 채널 초대: 공개 채널을 만들면 다른 계정에 '초대됨', 참여·거절, 참여 전 알림 없음. 기존 공개 채널도 '초대됨'.
- 채널 순서: 끌어 옮기기, 다른 PC에서 같은 순서.
- 설정창: 카테고리 이동, 검색, Esc. 위쪽 아이콘이 탭 안 보기로 옮겨졌는지.

## 되돌리기

- 서버: `messenger.bat rollback`(스키마가 바뀌었으므로 DB도 업데이트 직전 사본으로, 그 뒤 메시지는 사라짐).
- 앱: 0.7.1은 옛 서버에서도 채팅·음성 채널이 된다. 급하면 `latest.json`을 0.7.0으로 되돌린다(이미 받은 PC는 그대로).
