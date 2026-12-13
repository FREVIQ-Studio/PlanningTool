# Folio AI 스튜디오

설정 → AI 연결에서 공식 프로그램에 로그인하고 기본 AI를 고른다. 로컬 AI는 선택 사항이다. 회사마다 처음 한 번 팀 자료 공유에 동의한다. 공유를 끄면 해당 회사의 대화를 종료하고 이후 전송을 중지한다. 채팅은 같은 창에서 문서를 옮겨도 유지된다.

탭을 다른 탭 위에 놓으면 그 앞에, 영역의 빈 곳에 놓으면 맨 뒤에 들어간다. 위치 선택으로도 왼쪽·오른쪽·하단을 선택할 수 있다. 경계를 끌어 크기를 조절한다. 계정별 탭 위치·순서·활성 탭·비율과 제공자만 로컬에 저장한다. 같은 창 안에서 이동할 때는 마운트를 유지한다. 창을 분리하거나 다시 붙이면 도구가 새로 시작하므로 저장할 내용은 먼저 저장한다. 스튜디오에서 나가면 분리 창도 닫힌다. 다음 방문에는 도킹 상태로 복원한다.

## 등록과 수명

- 앱의 `App.tsx`에서 로그인된 `/studio`와 `/studio-window/:panel`을, `components/Layout.tsx`에서 메뉴를 등록한다.
- `src-tauri/src/lib.rs`에 `mod studio`, 명령 `studio_window`, `studio_check`, `studio_generate`, `studio_cancel`과 창 파괴 시 취소 처리를 유지한다. Windows Job Objects 사용에 필요한 기능은 Cargo.toml에 지정했다.
- `app/src/ai-studio/{search,knowledge,story}` 각각에 `index.ts` 또는 `index.tsx` 하나를 두면 Vite가 빌드 시 발견한다. 등록된 도구는 탭을 처음 열 때 불러온다. 추가 Rust 명령과 pt 명령은 각각 앱 명령 목록과 CLI 레지스트리에 등록한다.
- 진입점은 다음 구조를 사용한다. 실제 타입은 `model.ts`에 있다. 독립 React 루트에는 상위 React 컨텍스트가 전파되지 않는다. 필요한 공급자를 설치하거나 기존 API 모듈을 직접 사용한다. 구독, 이벤트, 요청, 자체 루트는 정리 함수에서 해제한다.

```ts
interface StudioContext {
  readonly providerLabel?: string;
  readonly aiTarget?: string;
  readonly canEdit?: boolean;
  reportDirty?(dirty:boolean): void;
  generate(request: { task: string; prompt: string; signal?: AbortSignal }): Promise<string>;
  openSource(ref: { docId: string; revision?: string; blockId?: string }): void;
  notify(message: string): void;
}
export declare function mount(host: HTMLElement, ctx: StudioContext): () => void;
```

`generate`의 task는 사용자에게 보이는 작업 이름이다. prompt에 외부로 보낼 본문을 전부 넣는다. 로컬에서 우선 처리하고 사용자의 명시적 조작으로만 요청한다. 취소 시 AbortError가 발생한다. 제공자 결과와 문서 본문은 신뢰하지 않는다. 응답은 텍스트로 출력하거나 기존 정제 렌더러에 전달한다. 수정은 사용자가 변경점을 검토하고 승인한 뒤 기존 권한 검사를 받는 초안 RPC로만 적용한다. 확정하지 않는다.

## 출처와 pt

`openSource({docId:'42', revision:'r3', blockId:'전투/보상#1'})`처럼 문서 번호와 기준 리비전을 고정한다. `DOC-42`도 받는다. 숫자 또는 rN은 문서별 rev_no, vN은 확정 버전, id:N은 doc_revisions.id다. head와 published는 각각 최신과 최신 확정본이다. blockId는 pt doc blocks의 제목 경로와 0부터 시작하는 경로별 순번이다. 본문이 바뀌어도 다른 버전으로 대체하지 않는다.

```powershell
pt doc blocks DOC-42 --rev r3
pt studio source DOC-42 --rev r3 --block '전투/보상#1'
```

읽기 전용 명령 `studio.source`는 현재 세션으로 문서와 리비전을 조회하고 캐시 접근 전 권한을 검사한다. 반환하는 data.ref를 그대로 openSource에 줄 수 있다. CLI에서 외부 AI 호출은 하지 않는다.

검색 탭이 넘기는 숫자는 확정 버전으로 변환하고 위키의 숫자는 문서별 리비전으로 변환한다. 검색 문단 p1, p1-2는 빈 줄 단위 문단과 900자 조각을 가리킨다. 캔버스는 삭제되지 않은 텍스트 요소를 순서대로 센다. 위키 L1은 첫 줄이다. 별도 창의 편집 상태는 reportDirty로 전달한다. 편집 창은 원고를 저장하거나 변경을 취소한 다음 분리할 수 있다.

## 구독 연결과 실행 범위

2026-12-13에 확인한 공식 문서와 설치된 프로그램의 도움말을 기준으로 한다.

- [Anthropic 이용 조건](https://code.claude.com/docs/en/legal-and-compliance)의 “Can customers offer Claude Code in their products?”에 따르면 제품 안에서 실행하려면 별도 합의가 없는 한 조직이 상업 이용약관에 동의해야 한다. 이 동의 여부는 배포 전에 오너가 확인한다. Folio는 Claude.ai 로그인이나 구독 중계를 제공하지 않는다. 사용자가 설치한 원본 Claude Code에서 직접 인증하며 프로그램의 인증 수단은 제한하지 않는다. 이름은 일반 텍스트로 표시한다. 로그인은 `claude auth login`, 상태는 `claude auth status --json`의 로그인 여부와 인증 방식으로 확인한다.
- [Google 이용 조건](https://geminicli.com/docs/resources/tos-privacy/)은 다른 소프트웨어로 Gemini CLI의 백엔드를 직접 호출하는 것을 금지한다. [개인 계정 전환 안내](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals)에 따라 Google의 Antigravity CLI에서 Gemini를 선택한다. `agy login`과 `agy login --status`를 사용한다.
- [OpenAI app-server 인증 조건](https://developers.openai.com/codex/app-server/#auth-endpoints)은 기존 로컬 또는 오픈소스 앱에 계속 사용을 허용하고 상업용 또는 호스팅 서비스는 제외한다. [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/)는 로컬·오픈소스 앱에 [동적 등록](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)을 안내한다. 유료 또는 원격 호스팅 앱은 별도 문의 대상이다. Folio는 내부용 로컬 앱이고 공개 저장소에 라이선스가 없어 오픈소스 자격이나 상업적 사용 범위를 단정할 수 없다. 직접 연동에는 앱의 인증 정보 관리가 필요해 이번에는 공식 Codex CLI에서 `codex login`과 `codex login status`를 사용한다.

## Folio 채팅

- [Claude Code](https://code.claude.com/docs/en/cli-reference)는 안전 모드와 제한 모드에서 도구를 비우고 stream-json의 본문 조각을 읽는다. 시작 응답의 도구와 MCP 목록이 비어 있는지 확인한다. 조직이 관리하는 정책과 플러그인 훅은 안전 모드에서도 적용될 수 있다.
- [Codex exec](https://developers.openai.com/codex/noninteractive/)는 개인 설정과 규칙을 읽지 않고 임시 읽기 전용 세션에서 실행한다. [기능 설정](https://developers.openai.com/codex/config-reference/)으로 셸, 웹, 앱, 플러그인과 훅을 끈다. JSONL의 완성된 메시지 단위로 표시한다.
- [Antigravity CLI](https://antigravity.google/docs/cli/headless/)는 빈 사용자 폴더에서 stream-json을 쓴다. [엄격한 권한](https://antigravity.google/docs/agent-permissions/)과 실행별 거부 규칙을 적용한다. 도구 시도를 만나면 중단한다. 도구 목록 자체는 남는다. ACP는 이 PC에서 쓰기를 차단하지 못해 쓰지 않는다.
- 공식 프로그램이 인증을 담당한다. Folio는 인증 파일이나 프로그램 화면을 읽지 않는다. 텍스트는 표준 입력으로만 보낸다. 회사 프로그램의 저장 및 사용량 정책은 그대로 적용된다. 지난 대화는 IndexedDB에 팀 주소와 계정별로 보관하고 대화별로 지운다. 저장 대상은 질문, 답변, 참고 문서 이름과 변경 내역이다. 복원할 때 다른 문서 수정 허가는 다시 받는다. 되돌리기는 저장된 리비전을 다시 읽고, 편집 중이던 저장 전 글이 있을 때에는 그 글을 로컬에 함께 보관한다. 후속 질문에는 같은 대화의 최근 12개 메시지 일부를 사용한다.
- 현재 계정 권한으로 목록과 본문, 확정본·과거 리비전을 조회한다. 검색은 한 페이지의 최신 본문을 묶어 읽는다. 본문은 신뢰할 수 없는 자료로 분리하고 1만 8천 자씩 이어 읽는다. 질문 하나당 최대 72번, 한 번에 128KiB로 제한한다.
- 기본은 바로 수정이며 읽기만 모드에서는 AI의 쓰기를 거절한다. 질문이나 조언 요청은 답변만 하도록 안내한다. 다른 문서는 대화별로 첫 수정 직전에 확인한다. 시나리오 회차·장면 삭제, 참조 제거는 별도 확인이 필요하다. 캔버스는 글자 읽기만 가능하다.
- 문서 하나에서 여러 작업을 차례로 적용해 모두 맞을 때만 한 번 저장한다. 일부가 맞지 않으면 최대 두 번 전체 요청을 다시 받는다. 저장 전 글도 팀 초안에 포함한다. 이력에는 로그인 계정과 AI 이름이 남는다.
- 저장 직전에 역할, 편집 잠금, 기준 리비전과 로컬 원고를 다시 검사하고 기존 save_document를 호출한다. 서버가 기준 리비전을 원자적으로 확인하며 마크다운 잠금은 클라이언트가 직전에 갱신한다. 되돌리기는 이전 글, AI가 저장한 글, 현재 글을 비교한다. 시나리오 구조는 고유 번호로 맞춘다. 겹치거나 안전하게 구분하기 어려우면 저장하지 않는다. 문서 확정·삭제·권한 변경은 지원하지 않는다.
