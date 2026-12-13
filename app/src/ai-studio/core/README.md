# Folio AI 스튜디오

앱의 AI 스튜디오 메뉴에서 기획서를 고르고 오른쪽의 AI 연결 탭에서 제공자를 선택한다. 처음에는 AI 미연결 상태이고 제공자 선택 전에는 전송이 차단된다. Codex는 gpt-5.4, Claude는 claude-sonnet-4-6, Gemini는 gemini-2.5-pro로 고정한다. 설치 확인은 파일 존재만 확인한다. 질문에 사용할 자료만 입력하고 전송 내용 확인을 누른다. 제시된 대상과 본문을 검토한 뒤 이번만 동의하고 전송을 눌러야 실행된다. 직접 질문의 응답은 텍스트 미리보기로만 표시한다.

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

Windows 기본 사용자 홈의 `.local/bin/{codex,claude,gemini}.exe` 또는 사용자 전역 npm 공식 패키지와 Program Files의 node.exe 조합만 허용한다. 사용자가 공식 CLI에 먼저 로그인해야 한다. 파일 기반 로그인 위치는 `.codex/auth.json`, `.claude/.credentials.json`, `.gemini/oauth_creds.json`이다. 다른 경로, OS 키체인 전용 로그인, 사용자 지정 서버와 프록시 설정은 지원하지 않는다.

온라인 사용자 상태를 다시 조회한다. 호출별 별도 홈과 빈 작업 폴더에 선택한 로그인 파일만 임시 복사하고 Windows 핸들이 닫히면 복사본을 지운다. CLI가 갱신한 인증 상태를 원래 홈에 쓰지 않는다. 표준입력 최대 128 KiB, 120초, 출력 최대 1 MiB, 최종 응답 최대 256 KiB다. 셸·사용자 인자·추가 브릿지 서버는 사용하지 않는다. CLI의 기본 제공 도구 제한과 설정 격리에 의존하므로 설치 파일과 시스템 관리 정책을 신뢰할 수 있는 PC에서 사용한다. Windows 작업 개체는 프로세스 종료를 관리한다. 전체 OS 파일 접근을 가상화하지 않는다.

가상 자료 검증은 `npx vitest run app/src/ai-studio/core cli/test/studio-source.test.ts cli/test/matrix.test.ts`와 `cargo test --offline --manifest-path src-tauri/Cargo.toml --lib studio::tests`로 수행한다. CLI 테스트 전 `npm run cli:build`로 명령 레지스트리를 갱신한다.
