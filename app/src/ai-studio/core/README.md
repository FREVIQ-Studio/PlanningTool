# Folio AI 스튜디오

설정 → AI 연결에서 공식 프로그램에 로그인하고 기본 AI를 고른다. 모델은 각 프로그램에서 고른다. 처음에는 미연결 상태이며 로컬 AI는 선택 사항이다. 스튜디오의 AI 연결 탭에서도 기본 AI를 바꿀 수 있다. 외부 AI를 사용하면 매번 전송 대상과 본문을 검토한 뒤 이번만 동의하고 전송을 누른다. 응답은 미리보기나 초안으로만 표시한다.

탭을 다른 탭 위에 놓으면 그 앞에, 영역의 빈 곳에 놓으면 맨 뒤에 들어간다. 위치 선택으로도 왼쪽·오른쪽·하단을 선택할 수 있다. 경계를 끌어 크기를 조절한다. 계정별 탭 위치·순서·활성 탭·비율과 제공자만 로컬에 저장한다. 같은 창 안에서 이동할 때는 마운트를 유지한다. 창을 분리하거나 다시 붙이면 도구가 새로 시작하므로 저장할 내용은 먼저 저장한다. 스튜디오에서 나가면 분리 창도 닫힌다. 다음 방문에는 도킹 상태로 복원한다.

## 등록과 수명

- 앱의 `App.tsx`에서 로그인된 `/studio`와 `/studio-window/:panel`을, `components/Layout.tsx`에서 메뉴를 등록한다.
- `src-tauri/src/lib.rs`에 `mod studio`, 명령 `studio_window`, `studio_check`, `studio_team`, `studio_generate`, `studio_reply`, `studio_retry`, `studio_cancel`과 창 파괴 시 취소 처리를 유지한다. Windows Job Objects 사용에 필요한 기능은 Cargo.toml에 지정했다.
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
- [Google 이용 조건](https://geminicli.com/docs/resources/tos-privacy/)은 다른 소프트웨어로 Gemini CLI의 백엔드를 직접 호출하는 것을 금지한다. [개인 계정 전환 안내](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals)에 따라 Google의 Antigravity CLI에서 Gemini를 선택한다. `agy login`과 `agy login --status`를 사용한다. [작업 폴더별 MCP 설정](https://antigravity.google/docs/cli/mcp/)은 이번 창의 임시 폴더에만 쓴다.
- [OpenAI app-server 인증 조건](https://developers.openai.com/codex/app-server/#auth-endpoints)은 기존 로컬 또는 오픈소스 앱에 계속 사용을 허용하고 상업용 또는 호스팅 서비스는 제외한다. [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/)는 로컬·오픈소스 앱에 [동적 등록](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)을 안내한다. 유료 또는 원격 호스팅 앱은 별도 문의 대상이다. Folio는 내부용 로컬 앱이고 공개 저장소에 라이선스가 없어 오픈소스 자격이나 상업적 사용 범위를 단정할 수 없다. 직접 연동에는 앱의 인증 정보 관리가 필요해 이번에는 공식 Codex CLI에서 `codex login`과 `codex login status`를 사용한다.

Windows 별도 콘솔에서 각 공식 프로그램의 대화형 화면을 그대로 띄운다. 내장 터미널은 인증 중 키 입력과 출력까지 앱을 통과하므로 사용하지 않는다. 상태 명령 외에는 프로그램 출력을 읽지 않는다. 로그인 표시는 프로그램이 확인하는 계정 상태이며 구독 등급이나 잔여량을 보장하지 않는다. 모델과 후속 대화는 공식 프로그램에서 직접 관리한다. 로그인 정보와 대화 기록은 해당 프로그램 정책을 따른다.

### 이번 대화에서 공유하는 범위

1. 기본 AI는 계정별로 선택한다. 스튜디오 직접 질문에는 선택한 리비전의 읽을 수 있는 원문을, 시나리오에는 저장 전 원고를 포함한 관련 문장 최대 10개를 붙인다. 사용자는 외부로 보낼 내용을 확인한다. 입력은 최대 128 KiB다.
2. 앱이 현재 서버에서 사용자 권한을 다시 확인한다. 번들 pt의 서버와 앱 주소가 다르면 중단한다. 기존 pt 프로필이 다른 팀이나 계정인 경우 현재 팀으로 이번만 연결하는 단추를 표시한다. 기본 프로필은 바꾸지 않는다. 창을 열기 전과 자료 전달 전에 해당 앱의 로그인 계정을 대조한다.
3. 첫 메시지에는 이번 대화의 `pt_context`를 읽으라는 고정 안내만 전달한다. 승인한 원문과 질문은 명령줄이나 임시 파일에 넣지 않는다. Claude Code는 `--mcp-config`, Codex CLI는 실행별 `-c`, Antigravity CLI는 작업 폴더의 `.agents/mcp_config.json`으로 번들 `pt mcp serve --folio-session`을 연결한다. Windows 로컬 명명된 파이프에 연결한 프로세스의 작업 개체와 실행 경로가 이번 대화의 pt인지 검사한다.
4. 팀 기획서 검색과 읽기는 기본으로 끈다. 사용자가 동의한 대화에서만 현재 계정으로 제목 검색(10건)과 최신 본문 읽기(앞 3만 자, 응답 최대 128 KiB)를 허용한다. 서버 조회에 기존 읽기 권한을 적용하고 결과를 신뢰하지 않는 자료로 표시한다. 회사 프로그램의 자체 파일·셸 도구나 별도로 설치한 도구의 권한 요청은 직접 확인한다.
5. 공식 창에서 “이 내용으로 초안 넣어 줘”라고 요청할 때마다 제안(최대 256 KiB)을 받는다. 현재 Folio 창에서 최근 20개를 메모리에 보관한다. 직접 질문과 시나리오는 처음 선택한 문서와 원고 장면에 연결한다. 수신·적용 때 계정과 원본 리비전을 확인하고 편집 잠금을 가진 원본 편집 화면에서만 사용자가 초안에 추가할 수 있다. 저장과 확정은 별도다.
6. 첫 연결을 2분 기다리면 다시 연결 안내를 띄운다. 제안 도착이나 화면 이동으로 창을 닫지 않는다. 공식 창이나 Folio 창을 닫거나 끝내기, 로그아웃, 계정·권한 변경으로 종료한다.
