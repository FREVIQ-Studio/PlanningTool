# 기획툴 v0.3 설계 (DESIGN-v3)

[1차 설계](DESIGN.md)와 [2차 설계](DESIGN-v2.md)의 규칙을 그대로 따른다. 이 문서는 v0.3에서 더하거나 바꾼 것만 적는다.
공통 규칙은 다음과 같다.

- 쓰기는 `SECURITY DEFINER` RPC로 한다.
- 읽기 뷰는 `security_invoker`와 RLS를 따른다.
- 배포된 RPC 시그니처를 유지하고 새 인자는 `*_v2`에 둔다.
- 뷰 열은 끝에만 더한다.

## 1. 범위

| # | 기능 | 서버 | 앱 |
| --- | --- | --- | --- |
| 1 | 노션식 블록 편집기 | 없음 (저장 형식은 마크다운 유지) | `app/src/editor/` |
| 2 | 업데이트 알림 | GitHub Release `latest.json` | `v3/UpdateNotice.tsx`, `src-tauri` updater |
| 3 | 캘린더 | `calendar_events`, `get_calendar` | `v3/CalendarPage.tsx` |
| 4 | 관리자 사용자 삭제 | `admin_begin/complete_delete_user`, Edge `admin-delete-user` | 사용자 관리 |
| 5 | 내 할 일 | `documents.assignee_id·due_date`, `update_document_meta_v2` | `v3/MyTasks.tsx` |
| 6 | 보드↔목록 버그 | 없음 | `issues/IssuesBoardPage.tsx` |
| 7 | 연관 무시 삭제 | `get_delete_impact`, `delete_*_v2` | `v3/deleteFlow.tsx` |
| 8 | @멘션 자동완성 | 기존 `@[이름](uuid)` 파서 | `v3/Mention.tsx` |
| 9 | 템플릿·직군 관리자 설정 | `doc_templates`, `discipline_settings` | 새 기획서 창, `/admin/templates` |
| 10 | 반응형 | 없음 | `.page-full`, 캔버스 크기 변화 감지 |

마이그레이션 파일은 세 개다.

- `20261212000001_v3_users_docs_calendar.sql`
- `20261212000002_v3_force_delete.sql`
- `20261212000003_v3_templates_disciplines.sql`

pgTAP 테스트는 `supabase/tests/40`~`42`다.

## 2. 블록 편집기

### 2.1 라이브러리 선택: TipTap 3 (MIT)

| 기준 | TipTap 3.35 | BlockNote |
| --- | --- | --- |
| 저장 형식 | `@tiptap/markdown`(marked 기반)이 마크다운을 읽고 씀. 앱 렌더러와 같은 marked + GFM + `breaks: true` 설정을 쓸 수 있음 | 블록 JSON이 기본. 마크다운 내보내기는 공식 문서가 "lossy"로 표시 |
| 라이선스 | 핵심·확장 모두 MIT | 핵심은 MPL-2.0, XL 패키지(내보내기 등)는 GPL-3.0 또는 상용 |
| 크기 | 편집기 묶음 542KB(gzip 171KB). 편집 화면을 열 때만 불러옴 | Mantine UI 등을 포함해 더 무거움 |
| 슬래시 메뉴·끌어 옮기기 | `@tiptap/suggestion`으로 직접 구현. 공식 drag-handle 확장은 yjs·협업 확장을 요구해서 쓰지 않고 직접 만듦 | 기본 제공 |

리비전·확정·AI 초안·내보내기·비교가 모두 마크다운 문자열을 쓰므로, 저장 형식을 바꾸지 않는 TipTap을 골랐다.

### 2.2 하위 호환

- 저장 형식은 계속 마크다운이다. `save_document` RPC와 리비전 구조는 바뀌지 않는다.
- 편집기를 열면 `isBlockSafe()`로 확인한다. 마크다운을 블록으로 바꿨다가 다시 마크다운으로 돌렸을 때 앱 렌더러(marked + DOMPurify)가 그리는 HTML이 같으면 블록 편집으로 연다. 다르면 HTML 등이 섞인 문서로 보고 마크다운 편집으로 연다. 안내 배너에서 "그래도 블록 편집"을 고를 수 있다.
- 문서를 열기만 해서는 본문이 바뀌지 않는다. 편집이 일어날 때만 `tidyMarkdown()`으로 정리한 마크다운을 내보낸다. 이때 표 칸 공백과 강제 줄바꿈 두 칸을 정리하고, 빈 줄은 한 줄까지만 남긴다. 리비전 비교가 덜 시끄러워진다.
- `att:` 첨부 이미지·PDF 링크, `DOC-12@v3` 같은 공유 코드, 체크리스트, 표, 코드 블록, 인용, 구분선을 같은 마크다운으로 되돌린다. 테스트는 `editor/markdownBridge.test.ts`에 있다.
- 기본 Paragraph 파서는 이미지만 있는 문단을 블록으로 꺼낸다. 앱의 이미지는 줄 안(inline) 노드라서 문서 구조가 깨지므로, Paragraph를 바꿔 문단으로 둔다.
- 편집 방식(블록/마크다운)은 PC별로 기억한다. 키는 `localStorage pt:editor-mode`다.
- 첨부 이미지는 노드 뷰에서 사용자 세션으로 내려받는다(`loadAttachment`). 외부 이미지는 불러오지 않고 자리 표시만 한다(CSP·추적 방지).
- 마크다운 원문을 DOM에 HTML로 넣지 않는다. ProseMirror가 노드를 그린다. 마크다운 안의 HTML 토큰은 `DOMParser`(실행되지 않는 문서)로 스키마에 맞는 노드만 남긴다.

### 2.3 한글 IME

Edge 헤드리스(WebView2와 같은 Chromium)에서 CDP `Input.imeSetComposition`으로 조합 입력을 재현해 확인했다.

- "한글 입력"이 조합 과정의 글자 없이 그대로 저장된다.
- `/표`, `/제목`처럼 한글 검색어로 슬래시 메뉴를 거른다.
- 조합 중 Enter(keyCode 229)는 조합 확정에만 쓰고 메뉴를 고르지 않는다.
- 손잡이로 블록을 끌어 옮기면 마크다운 순서가 바뀐다.

화면은 `docs/screenshots/v3-01~03`에 있다.

## 3. 업데이트 알림 (Tauri updater)

- 앱은 시작할 때와 6시간마다 다음 주소를 확인한다: `https://github.com/FREVIQ-Studio/PlanningTool/releases/latest/download/latest.json`. 저장소가 공개라서 토큰이 필요 없다.
- 새 버전이 있으면 상단 안내를 띄운다. "지금 업데이트"를 누르면 내려받아 설치하고(NSIS passive) 다시 시작한다.
- 앱에는 공개 키(`plugins.updater.pubkey`)만 들어간다. 서명 개인 키와 비밀번호는 빌드 PC의 환경 변수(`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`)로만 받는다.
- 공개 키가 비어 있으면 updater 플러그인을 등록하지 않는다. 그러면 업데이트 확인을 하지 않는다.
- v0.2 앱에는 updater가 없다. 0.2 → 0.3은 한 번 수동으로 설치하고, 그다음부터 자동 알림을 받는다.

## 4. 사용자 삭제

1. Edge Function `admin-delete-user`가 호출자의 JWT를 확인한다.
2. service role로 `admin_begin_delete_user`를 부른다. 이 RPC는 관리자 확인, 자기 자신·마지막 관리자 거부, 즉시 비활성화, 이름 변경을 한다.
3. Auth 사용자를 지운다.
4. `admin_complete_delete_user`를 부른다.

프로필 행은 남기고 `deleted_at`을 기록한다. 이름은 "삭제된 사용자 xxxxxx"로 바꾼다. 그래서 작성한 문서, 댓글, 이력의 작성자 참조가 유지된다.

## 5. 연관 무시 삭제

`delete_document_v2`, `delete_item_v2`, `delete_category_v2`, `delete_build_v2`, `delete_issue_v2`를 쓴다.

- 관리자는 연관이 있어도 항상 지울 수 있다. 연관은 링크, 참조, 이슈 연결, 확정본, 빌드 고정이다.
- 관리자 경로는 `app.set_force_mode()`로 동결 트리거를 우회한다. 끊어지는 링크는 정리한다.
- 관리자가 아니면 기존 권한 규칙을 그대로 따른다. 지울 권한이 있으면 연관이 있어도 확인한 뒤 지울 수 있다.
- 확인 창은 `get_delete_impact`가 돌려준 연관만 보여 주고 막지 않는다.
- 끝난 빌드에 고정된 항목은 고정 리비전을 유지한다. 리비전과 이력은 불변이다.

## 6. 템플릿·직군 설정

- `doc_templates`에는 이름, 아이콘(허용 목록 이름), 설명, 종류(markdown/canvas), 기본 본문, 기본 직군, 순서, 숨김, `builtin_key`가 있다. 앱에 들어 있던 템플릿 5종과 캔버스 2종을 같은 순서와 본문으로 심었다.
- RLS는 구성원 모두에게 읽기를 연다. 쓰기는 관리자 RPC로만 한다: `save_doc_template`, `delete_doc_template`, `reorder_doc_templates`.
- 캔버스 템플릿 본문이 비어 있으면 앱 코드가 캔버스를 만든다. `builtin_key`가 같은 `kindOptions`를 쓰고, 없으면 빈 캔버스를 쓴다.
- 서버 표가 없으면(이전 DB) 앱에 들어 있는 기본 템플릿을 그대로 쓴다. `templateOptions`, `kindOptions` export도 유지한다.
- 새 기획서 창은 카드형이다. 카드에는 아이콘, 이름, 한 줄 설명이 있다. 문서와 캔버스는 구역을 나눈다. 고른 카드는 청록 테두리와 배경으로 표시하고, 오른쪽에 목차를 미리 보여 준다. 제목이 없으면 만들기 버튼이 막힌 상태로 보이고 이유를 안내한다.
- `discipline_settings`에는 표시 이름, 순서, 숨김만 둔다. 직군 코드(`dev`, `art3d`, `common`, `planning`)는 문서·항목·프로필의 CHECK 제약과 AI 브리지 enum이 쓰고, v0.2 앱도 같은 코드를 표시하므로 새로 만들지 않는다.
- AI 브리지는 템플릿을 쓰지 않고 `create_document_v2`에 직군 코드를 보낸다. 그래서 영향이 없다.

## 7. 반응형

- `.page`는 최대 1280px이고 가운데에 놓는다(읽기 화면).
- 편집기, 캔버스, 보드, 캘린더는 `.page-full`로 창 폭을 모두 쓴다.
- 캔버스 컨테이너에 ResizeObserver를 붙여 크기가 바뀌면 `excalidrawAPI.refresh()`를 부른다.
- 결과는 `node scripts/screenshots-v3.mjs --only=responsive`로 캡처하고, 요소 폭도 함께 기록한다.

## 8. 호환성

- v0.2 앱이 쓰는 RPC와 뷰 열은 그대로다. 확인은 `node scripts/compat-v2-http.mjs`와 `node scripts/compat-v1-http.mjs`로 한다.
- 기존 `delete_*` RPC는 그대로 두었다. v0.2 앱은 이전 규칙으로 지운다.
- 삭제된 사용자는 v0.2 앱에서도 "삭제된 사용자"로 보인다.
- 새 표 `calendar_events`, `doc_templates`, `discipline_settings`는 `scripts/backup-tables.mjs`와 `01_permissions.test.sql`에 등록했다.
