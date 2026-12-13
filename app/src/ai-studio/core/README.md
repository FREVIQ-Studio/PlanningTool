# Folio AI 스튜디오

설정 → AI 연결에서 로그인한 뒤 모델과 기본 AI를 고른다. 계정별로 공급자와 모델 이름만 브라우저 저장소에 보관한다. 처음에는 미연결 상태이며 로컬 AI는 선택 사항이다. 스튜디오의 AI 연결 탭에서도 기본 AI를 바꿀 수 있다. 외부 AI를 사용하면 매번 전송 대상과 본문을 검토한 뒤 이번만 동의하고 전송을 누른다. 응답은 미리보기나 초안으로만 표시한다.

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

## 실행 범위와 확인

2026-12-13에 확인한 공식 문서에 따른다.

- [Anthropic 정책](https://code.claude.com/docs/en/legal-and-compliance)은 제3자 제품의 Claude.ai 로그인과 구독 인증 대행을 금지한다. 개인 API 키로 [모델 목록](https://platform.claude.com/docs/en/api/models/list)을 조회하고 Messages API에 직접 요청한다.
- [Google의 Gemini CLI 약관 안내](https://google-gemini.github.io/gemini-cli/docs/tos-privacy.html)에서 외부 앱의 구독 로그인 재사용 허용을 확인하지 못했다. Gemini API 키로 [모델 목록](https://ai.google.dev/api/models)을 조회한다. generateContent를 지원하는 Gemini 중 전용 이미지·음성·로봇 모델 등을 제외한다. 두 키는 검증 뒤 Windows 자격 증명 관리자에만 저장하며 키 발급 계정 이메일은 모델 API가 제공하지 않는다.
- [OpenAI app-server](https://developers.openai.com/codex/app-server/)는 제품 통합용 인증을 지원한다. [로그인과 저장소](https://developers.openai.com/codex/auth/)는 공식 Codex CLI에 맡긴다. 별도 API 과금과 키 관리를 피하기 위해 Codex에는 ChatGPT 로그인만 제공한다. Windows 기본 설치, 사용자 .local/bin 또는 사용자 전역 npm 패키지를 찾는다. Folio 프로필별 CODEX_HOME과 keyring을 지정해 기존 CLI 계정과 분리한다. account/read로 계정을 표시하고 model/list에서 숨긴 모델을 뺀다. 실행은 빈 작업 폴더에서 codex exec --ephemeral로 수행한다. 설치 파일과 시스템 정책을 신뢰할 수 있는 PC에서 사용한다.

로그인과 연결 확인 때 목록을 갱신한다. 선택했던 모델이 없으면 Codex 추천 모델 또는 조회 결과의 첫 모델을 선택한다. 목록 조회만으로 실제 생성 권한이나 잔여 한도까지 보장하지 않는다. 외부 전송 직전에 온라인 사용자 상태와 선택 대상을 다시 검사한다. 입력 최대 128 KiB, 120초, 출력 최대 1 MiB, 최종 응답 최대 256 KiB다.

가상 자료 검증은 `npx vitest run app/src/ai-studio/core cli/test/studio-source.test.ts cli/test/matrix.test.ts`와 `cargo test --offline --manifest-path src-tauri/Cargo.toml --lib studio::`로 수행한다. CLI 테스트 전 `npm run cli:build`로 명령 레지스트리를 갱신한다.
