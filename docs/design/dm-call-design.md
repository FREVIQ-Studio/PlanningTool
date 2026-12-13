# DM 음성 통화와 항상 위 통화 창 (0.7.1 예정)

Orca 항목 142. 음성 연결 자체(LiveKit, `app/src/chat/voice.ts`)는 음성 채널과 같다. 이 문서는 그 위에 더한 통화 신호와 통화 창을 적는다.

## 서버(메신저 0.2.x → 업데이트 필요)

| 경로 | 뜻 |
| --- | --- |
| `POST /v1/channels/{id}/call` (`callStart`) | 걸기. 이미 진행 중이면 그 통화를 돌려준다(그룹 통화에 나중에 들어오기). 벨이 울리는 사람이 걸면 받은 것으로 친다 |
| `POST …/call/answer` (`callAnswer`) | 받기. 1:1 통화는 active가 된다 |
| `POST …/call/decline` (`callDecline`) | 거절. 받을 사람이 모두 거절하면 끝난다(`declined`) |
| `POST …/call/end` (`callEnd`) | 끊기. 받기 전 건 사람이 끊으면 `canceled`, 1:1은 한쪽이 끊으면 `ended`, 그룹은 방이 비면 `ended` |

- DM·그룹 DM 구성원, 사람만(AI 거부). 상태는 메모리에만 있다(`services/calls.ts`).
- 일시 이벤트 `call.state { ch, d: { channel_id, call | null, reason } }`를 그 DM의 앱 연결에 보낸다. 접속 직후 진행 중인 통화를 한 번씩 다시 보낸다. 옛 앱의 Rust는 번호 없는 모르는 프레임을 버린다.
- DM 음성 입장(`voiceJoin`)은 진행 중인 통화가 있을 때만 준다(`no_call`). 방 이름은 음성 채널과 같은 `ch-<채널 ID>`.
- 벨은 45초. 아무도 받지 않으면 `missed`. 받은 뒤 60초 안에 아무도 음성에 들어오지 않으면 끝낸다.
- 끝나면 DM에 시스템 메시지(📞 …)로 기록한다. 받지 못한 통화(`missed`·`canceled`)는 받을 사람에게 안 읽음과 DM 알림을 남긴다.
- 옛 서버에 새 앱: 통화 경로가 404라 "메신저 서버를 업데이트해야 통화를 쓸 수 있습니다."를 보인다. 음성 채널은 그대로 된다.

## 앱

- `app/src/chat/calls.ts`: 통화 상태(CallManager)와 통화 창에 보낼 내용(callWindowView). React 밖.
- `app/src/chat/CallHost.tsx`: 본 창 쪽. 프레임을 받고, 통화 창에 상태를 보내고(`call://state`), 통화 창 버튼을 받는다(`call://action`). 전화가 오면 `call_ring`으로 벨을 울린다.
- `app/call.html`, `app/src/call/`: 통화 창. 수신 창(받기·거절), 플로팅 막대(펼침·접힘): 이름, 참여자와 말하는 사람, 마이크, 헤드셋, 화면 공유, Folio 열기, 나가기. 설정 단추에 "Folio 창이 앞에 있으면 숨기기"(기본 끔, 이 PC).
- `src-tauri/src/callwin.rs`: 통화 창을 시작할 때 숨겨 만들어 둔다. 테두리 없음, 투명, 항상 위, 작업 표시줄에 없음, 보일 때 초점을 가져가지 않음(Win32). 끌어 옮긴 자리를 `앱 설정 폴더/call-window.json`에 기억하고, 화면 밖이면 오른쪽 위로 돌아간다.
- 화면 공유 보기: DM 통화 중이면 대화 위에 공유 화면이 보인다(`CallScreens`). 통화 창 미리보기는 누르면 크게, 두 번 누르면 전체화면, 단추로 팝업창. 머리·막대를 두 번 누르면 Folio에서 통화를 여는 것은 그대로다.
- 화면 공유 단추: (A)의 `VoiceClient.startScreenShare/stopScreenShare/toggleScreenShare`가 있고 `VoiceState.canScreenShare`가 참일 때만 보인다. 누르면 `toggleScreenShare()`를 부른다.
