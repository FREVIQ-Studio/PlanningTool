# 0.7.0 진행 체크리스트 (채널 종류 + 음성)

오너 승인: 0.7.0 서버 업데이트와 서명된 앱 릴리스. **조건: 알림·메시지 방식 변경(항목 140)이 main에 머지된 뒤, 코디네이터가 알려 준 다음에 시작한다.**
설계: `docs/design/selfhost-voice-design.md` 4장. Supabase 이전(0.8.0)은 이 범위가 아니다.

## A. 시작 전 (운영을 건드리지 않음)

- [ ] 코디네이터의 "항목 140 머지" 알림을 받았다.
- [ ] `origin/main`을 받아 이 브랜치를 그 위로 맞추고, CHANGELOG 0.7.0에 항목 140 내용을 더한다.
- [ ] 전체 검증: `npm run test:db:lite`, `npx vitest run`, `npx tsc -p app/tsconfig.json --noEmit`, `cargo test --offline --manifest-path src-tauri/Cargo.toml`, `npm run check-secrets`, `npx tsc -p cli/tsconfig.json --noEmit`, `npm run cli:test`, 설치기 `messenger\installer\tests\Run-Tests.ps1`.
- [ ] 버전 올리기: 앱·CLI 0.7.0(`package.json`, `cli/package.json`, `cli/src/core/envelope.ts`, `src-tauri/Cargo.toml`·`Cargo.lock`, `tauri.conf.json`, `package-lock.json`). 메신저 서버 `messenger/server/package.json`도 다음 서버 버전으로 올린다.
- [ ] PR → 코디네이터 승인 전달 → 머지 커밋.

## B. 서버 배포물 만들기 (이 PC)

- [x] 지금 운영 서버 버전: 0.1.0(`https://14.37.84.73:8443/v1/meta`, 2026-12-11). 새 서버 버전은 0.2.0. 0.1.0은 GitHub 릴리스 없이 `_release/messenger-v0.1.0`을 서버 PC로 복사해 설치했다. 이 PC에서 서버 PC로 원격 접속할 길이 없으므로 C는 오너가 서버 PC에서 한다. 오너 결정(2026-12-11): 서버 업데이트는 GitHub 릴리스 `messenger-vX.Y.Z`로 한다(0.2.0부터).
- [ ] `node messenger/server/scripts/build-sea.mjs` → `folio-messenger.exe`.
- [ ] LiveKit 1.14.0 Windows 실행 파일을 공식 릴리스에서 받고 sha256을 맞춘다(시험 때 값 `9cb90138…d1e`).
- [ ] 지난 배포물과 같은 `caddy.exe`·`winsw.exe`·`defaults.json`으로 `New-ReleaseLayout.ps1 -ServerExe … -CaddyExe … -WinswExe … -LivekitExe … -Defaults … -Version <서버 버전> -Zip`.
- [ ] 앱 업데이트 키(minisign)로 zip에 서명해 `<zip>.minisig`를 만든다. 서버의 `verify-release`는 Tauri 서명기의 base64로 감싼 서명도 받는다.
- [ ] 새 `folio-messenger.exe verify-release --zip … --sig …`로 서명을 먼저 확인한다.
- [x] GitHub 릴리스 `messenger-v0.2.0`(latest 아님)에 zip·`.minisig`·`SHA256SUMS.txt`를 올렸다.

## C. 서버 PC 업데이트 (중단 1~3분, 채팅만)

- [ ] 팀에 시각을 알린다. Folio 본 기능(Supabase)은 끊기지 않는다.
- [ ] `messenger.bat backup`으로 매일 백업을 한 번 더 돌리고 성공을 확인한다(구글 드라이브 `FolioMessenger\`).
- [ ] `messenger.bat update`. 바꾸기 직전 DB 사본이 `<데이터 폴더>\update\<시각>`에 생긴다. 점검이 실패하면 스스로 되돌린다.
- [ ] `messenger.bat status`: `FolioLiveKit`까지 서비스 넷이 Running이어야 한다. `messenger.bat verify` 통과.
- [ ] `C:\FolioMessenger\config\livekit.yaml`의 `node_ip`가 공인 IP(14.37.84.73)인지 본다. 비밀이 든 파일이므로 내용을 화면에 띄우거나 캡처하지 않는다.
- [ ] 오너: 공유기에서 TCP 7881, UDP 7882를 172.30.1.58로 포트 포워딩한다(사무실 안에서만 쓰면 없어도 된다).

## D. 앱 릴리스

- [ ] `npm run release:build -- --notes "…"`(서명, CSP 주입) → `npm run release:latest-json` → GitHub 릴리스 `v0.7.0`(latest).
- [ ] 이 PC의 앱이 자동 업데이트로 0.7.0을 받는지 확인한다.

## E. 동작 확인

- [ ] 채팅 채널: 보내기·Enter/Shift+Enter·스레드가 예전처럼 된다.
- [ ] 포스트 채널을 하나 만들어 글(제목·이미지)과 댓글을 쓴다. 카드에 제목·댓글 수·썸네일이 보인다.
- [ ] 음성 채널을 만들어 두 사람이 들어가 서로 들린다. 사무실 안 1명 + 밖(휴대폰 테더링 등) 1명. 마이크 끄기·소리 끄기·나가기, 왼쪽 목록의 참여자가 맞다.
- [ ] 0.6.x 앱으로 채팅 채널이 여전히 된다(아직 업데이트 안 한 팀원).
- [ ] 팀원 대부분이 0.7.0이 된 뒤에 포스트·음성 채널을 공지한다. 0.6.x 앱은 그 채널에 글을 쓰지 못한다. 필요하면 서버 `min_client_version.app`을 0.7.0으로 올린다(오너 결정).

## 되돌리기

- 서버: `messenger.bat rollback`(이전 실행 파일, 스키마가 바뀌었으면 DB 사본). 남은 `FolioLiveKit` 서비스는 해롭지 않지만 지우려면 `bin\livekit-server.exe`를 뺀 배포물로 다시 `update`한다. 공유기 7881·7882는 닫는다.
- 앱: 0.7.0 앱은 옛 서버에서도 채팅이 되고 음성만 "이 서버에는 음성 기능이 아직 켜져 있지 않습니다"로 보인다. 급하면 `latest.json`을 0.6.2로 되돌린다(이미 받은 PC는 그대로).
