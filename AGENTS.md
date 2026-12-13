# PlanningTool 작업 규칙

- `docs/DESIGN.md`는 1차 설계다. 공통 기반과 레인 소유권은 `docs/DESIGN-v2.md` 9장과 13장을 따른다.
- 앱 역할은 도메인 표에 직접 쓰지 않는다. 쓰기 RPC는 `SECURITY DEFINER`, 고정 `search_path`, 명시적 실행 권한을 사용한다. 읽기 뷰는 `security_invoker` 및 RLS를 따른다. 역할 판단은 `app.principal()`과 그 래퍼에 둔다.
- 쓰기 잠금 순서는 `builds → categories → build_items → issues → documents`다. 같은 종류의 행을 여럿 잠그면 ID 순서를 따른다.
- 리비전과 이력은 불변이다. 확정은 한 번만 한다. 빌드 항목은 확정 리비전을 고정한다.
- 배포된 RPC 시그니처와 호출 의미를 유지한다. 새 인자는 `*_v2`에 둔다. 오버로드를 만들지 않고 기존 뷰 열 뒤에만 열을 더한다.
- 새 RPC나 테이블의 소유 구역에 `01_permissions.test.sql`과 `scripts/backup-tables.mjs`를 동기화한다. 각 레인이 소유한 테스트에서 권한을 검증한다.
- 마크다운 HTML은 DOMPurify를 거친 다음 DOM에 넣는다. 정제한 HTML 문자열을 치환하지 않는다.
- `.env.local`을 열거나 출력하지 않는다. 비밀 값을 argv, 오류 로그, 화면 캡처, 설치 파일에 남기지 않는다.
- 원격 DB 적용·검증·시드, 백업·복구, 함수 배포는 오너 승인 범위에서 실행한다. 설치 파일은 `npm run build`로 CSP를 주입한다.

## 폴더와 소유권

| 위치 | 소유 |
| --- | --- |
| `app/src/App.tsx`, `main.tsx`, `components/Layout.tsx`, `styles.css`, `styles/{tokens,base,shell}.css`, `components/ui/` | 공통 |
| `app/src/{routes,nav,dashboard}/laneA.tsx`, `lib/queries/laneA.ts` | 레인 A |
| `app/src/{routes,nav,dashboard}/laneB.tsx`, `lib/queries/laneB.ts` | 레인 B |
| `DocExtras`, `PublishConfirm`, `BuildToolbarExtras`, `MarkdownDiff`, `templateOptions`, `NotificationSlot`, `ItemPage`, 관리자 페이지 | 레인 A |
| `DocBody`, `DocEditor`, `CanvasDiff`, `ItemExtrasB`, `kindOptions`, `embedRenderers`, `Sidebar`, `BuildDetailPage`, `DocsPage` | 레인 B |
| `supabase/migrations/20261211000101`~`…199`, `supabase/tests/20`~`29` | 레인 A |
| `supabase/migrations/20261211000201`~`…299`, `supabase/tests/30`~`39` | 레인 B |
| `app/src/lib/{types,events}.ts` | 공통 계약 뒤 레인 구역에 추가 |
| `cli/`, `scripts/lite/postgrest-lite.mjs`, `scripts/cli-link.mjs`, `supabase/functions/cli-login-link/`, `app/src/v050/` | AI CLI (`docs/DESIGN-ai-cli.md`, 에이전트 규칙 `cli/AGENTS.md`) |
| `supabase/migrations/20261213000001`~`…099`, `supabase/tests/50`~`59` | AI CLI |
| `messenger/folio/`, `supabase/migrations/20261216000001`~`…099`, `supabase/tests/70`~`79` | Folio 서버 (`docs/design/folio-server-design.md`) |
| `supabase/migrations/20261214100001`~`…199`, `supabase/tests/80`~`84` | 이슈·플레이테스트·복구 시험 결과 |

레인은 공통 파일을 직접 수정하기 전에 공통 담당과 슬롯을 조율한다. CSS는 화면 근처 또는 `styles/laneA/`, `styles/laneB/`에 두고 레인 접두어를 쓴다. DB 훅 교체와 머지 순서는 설계 9.4와 13.1을 따른다.

## 검증

- `npm run test:db:lite`
- `npx vitest run`
- `npx tsc -p app/tsconfig.json --noEmit`
- `cargo test --offline --manifest-path src-tauri/Cargo.toml`
- `npm run check-secrets`
- CLI: `npx tsc -p cli/tsconfig.json --noEmit`, `npm run cli:test` (e2e·권한 행렬은 PGlite 위 PostgREST 흉내 서버)
- 오너 승인 후 개발 환경에서 `npm run test:db`
- 쓰기 RPC를 새로 만들면 `node scripts/gen-gate-wrappers.mjs`로 AI 게이트 래퍼를 맞춘다(`test:db:lite`가 `--check`로 검사).
