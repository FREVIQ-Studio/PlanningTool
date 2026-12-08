# 기획툴 설계 문서 (v0.3 — Supabase Free + Windows 설치형 앱)

- 작성일: 2026-12-09
- 상태: 승인됨 (2026-12-09), 구현 중
- 요구사항 원문: 노션 "기획툴" 페이지 (https://mammoth-tea-ad3.notion.site/430cb4b667f98088872be1d35e7cf045, 2026-12-08 직접 확인)
- 저장소: `C:\Users\minsung\Documents\PlanningTool` (원격 없음)
- 변경 내역
  - v0.1: 자체 호스팅 Node 서버 + SQLite안 (폐기)
  - v0.2: Supabase(Postgres + Auth + Storage) + 웹 SPA안
  - v0.3: 오너 결정(Supabase **Free**, 웹 호스팅 없이 **Windows 설치형 앱(Tauri + React)**, 이메일 인증 없이 **가입 → 관리자 승인**, 완료 빌드는 관리자만 되돌림)과 리뷰 3건(Codex 1차, Codex 재검토, Antigravity)을 반영했다. 반영·미반영 내역은 19장에 있다.

표기: **[확정]** 오너 결정, **[추천·대기]** 추천안을 기본값으로 쓰되 오너 결정 대기.

---

## 1. 목표

빌드 버전별로 반영 예정인 기능·리소스와 관련 기획서를 분류해 전달하고, 개발·3D·공통 직군이 **같은 기획 명세(같은 확정 버전)** 를 기준으로 개발하게 한다. Confluence처럼 "좌측 트리 + 우측 문서" 구조로 만든다.

사용자는 기획 4명, 개발 3~4명, 아트 2~3명으로 약 10명이다. 전원 Windows PC를 쓴다 **[확정]**. 모두 같은 데이터를 본다.

| 단위 | 뜻 |
| --- | --- |
| 빌드 버전 | 개발 주기 단위. 예: `0.0.2` |
| 반영 항목 | 한 빌드에 들어가는 기능·리소스 한 건. 기획서 1개의 확정 버전을 가리킨다 |
| 기획서 버전 | 기획서 원본이 "확정"될 때마다 생기는, 바뀌지 않는 스냅샷 |

### 1.1 가장 중요한 설계 원칙

> **원본 기획서는 하나만 둔다. 빌드(정확히는 반영 항목)는 그 기획서의 "확정 버전"을 가리킨다. 최신 문서를 고치거나 새로 확정해도 과거 빌드가 가리키는 버전은 바뀌지 않는다.**

- 문서를 빌드마다 복사하지 않는다.
- 빌드가 가리키는 것은 문서가 아니라 문서의 특정 확정 리비전(불변 행)이다. 제목·본문·첨부 목록까지 그 리비전 기준으로 보여 준다.
- 가리키는 버전을 바꾸는 갱신(repin)은 사람이 사유를 적고 명시적으로 하며, 이력이 남는다.
- 이 규칙은 **DB가 보장한다** (제약·트리거·RPC). 설치형 앱에서도 키는 추출될 수 있으므로 클라이언트는 신뢰하지 않는다 (3.3절).

---

## 2. 범위

### 2.1 1차

| 기능 | 노션 우선순위 | 1차 | 비고 |
| --- | --- | --- | --- |
| 빌드 버전 관리 (명명·생성·종료) | 필수 | O | 명명 규칙 [확정], 완료·되돌림 규칙 [확정] |
| 빌드 스코프 관리 | 필수 | O | 빌드 → 카테고리 → 반영 항목 |
| 기획서 관리 (등록·수정·계층·검색) | 필수 | O | 라이브러리 부모-자식 계층 |
| 기획서 배정 (반영 항목↔기획서, 미배정) | 필수 | O | 미배정 항목을 빌드에 넣는 RPC 포함 |
| 문서 버전 관리 (이전 버전 보존) | 필수 | O | 저장 리비전 + 확정 버전, 모두 불변 |
| 변경 이력 (내용·사유·작성자·일시) | 필수 | O | 전달 기준이 바뀌는 동작은 사유 필수 |
| 빌드 이관 | 필수 | O | 원본 항목은 남기고 새 항목 생성 |
| 배포 관리 (작성 중 vs 확정) | 필수 | O | |
| 상태 관리 | 권장 | O | 빌드·항목 상태 |
| 직군별 분류 | 권장 | O | 개발 / 3D / 공통 |
| 권한 관리 | 권장 | O | 관리자 / 작성자 / 열람자, RLS·RPC로 강제 |
| 회원가입·로그인 | 오너 추가 | O | 이메일 인증 없이 가입 → 관리자 승인 [확정] |
| 버전 비교 (diff) | 검토 | O | 줄 단위 |
| 통합 검색 | 권장 | O | |
| 사이드바 순서 변경 | 권장 | O | 위/아래 버튼 + 카테고리 선택 (드래그는 1.5차) |
| 신규·수정 표시 | 권장 | O | 최근 3일 |
| 사이드바 너비 조절 | 추가 검토 | O | |
| 문서 공유 | 권장 | O | 짧은 코드(`DOC-12@v3`) + 딥링크 |
| 헤더 팀 로고·워크스페이스명, breadcrumb | 필수/권장 | O | 13장 인수 조건 |

### 2.2 2차 (미룸)

| 기능 | 미루는 이유 | 1차에서 열어 두는 것 |
| --- | --- | --- |
| 이메일 인증·비밀번호 재설정 메일 | SMTP 미연결 [확정] | OTP 코드 입력 방식으로 켤 수 있게 설계 (5.6절) |
| 자동 업데이트 | 서명 키·배포 서버 필요 | `app_meta.min_app_version` 검사 (12.4절) |
| 실시간 갱신·편집 중 표시 (Realtime) | 10명 규모에서 비용 대비 효과 낮음 | 폴링 + 수동 새로고침 |
| 변경 알림 | 채널 미정 | `change_log`가 원천 |
| 열람 확인·댓글 | 범위 큼 | 테이블을 미리 만들지 않음. 리비전 id가 불변이라 나중에 붙이기 쉬움 |
| 드래그 정렬 | 1차 비용 | 같은 RPC(`move_item`, `move_category`)를 드래그 UI가 재사용 |
| 구글 로그인 | 데스크톱 OAuth 처리 필요 | |
| 코드 서명 인증서 | 비용 | [확정] 미구매 (16장 D5) |

---

## 3. 아키텍처

### 3.1 구성

```
  팀원 Windows PC (설치형 앱 PlanningTool.exe — Tauri 2 + React)
      │  supabase-js (프로젝트 URL + publishable 키 + 사용자 세션)
      │  HTTPS
      ▼
  ┌──────────────── Supabase 프로젝트 (Free, 리전: 서울 권장) ────────────────┐
  │ Auth      : 이메일+비밀번호. 이메일 인증 끔(1차)                              │
  │ PostgREST : 읽기는 테이블·뷰·SECURITY INVOKER RPC, 쓰기는 DEFINER RPC만        │
  │ Postgres  : 스키마·RLS·제약·트리거·RPC ← 핵심 규칙                           │
  │ Storage   : 비공개 버킷 attachments (용량·형식 제한)                         │
  │ Edge Function: admin-reset-password (service 키는 여기에만)                  │
  └──────────────────────────────────────────────────────────────────────────┘
      ▲                                     ▲
  팀 PC 1대 (운영 담당)                     사내 공유 폴더
  - 매일 백업 스크립트 (= 정지 방지 활동)     - 설치 파일 PlanningTool_x.y.z_x64-setup.exe
  - 마이그레이션 배포 (supabase CLI)         - 백업 사본(암호화)
```

- 자체 서버도 웹 호스팅도 없다. 앱을 설치한 사람만 쓴다 **[확정]**.
- 사내·재택 구분 없이 인터넷만 되면 접속한다.

### 3.2 클라이언트: Tauri 2 + React 설치형 앱 [확정]

| 항목 | 결정 |
| --- | --- |
| 대상 OS | Windows 10/11 x64만 [확정]. macOS·Linux 빌드 없음 |
| 셸 | Tauri 2 (WebView2). Electron보다 설치 파일이 작고 권한 모델(capabilities)이 있다 |
| UI | React 19 + Vite + TypeScript |
| 라우터 | `HashRouter`. 로컬 번들(`tauri://localhost`)에서 새로고침·딥링크 이동이 안전 |
| 서버 상태 | TanStack Query. `refetchOnWindowFocus` + 60초 폴링 + 수동 새로고침 버튼 |
| 단일 실행 | `tauri-plugin-single-instance`. 두 번째 실행·딥링크는 기존 창으로 전달 |
| 딥링크 | `tauri-plugin-deep-link`, 스킴 `planningtool://` (콘텐츠 열기 전용. 인증에는 쓰지 않음) |
| 외부 링크 | `tauri-plugin-opener`로 `https://`만 시스템 브라우저에서 연다. 열기 전 주소 확인 |
| 세션 저장 | Windows 자격 증명 관리자 (Rust `keyring` 크레이트 + 전용 명령 3개 get/set/delete). supabase-js의 `auth.storage` 어댑터로 연결 |
| 첨부 캐시 | `%LOCALAPPDATA%\PlanningTool\cache\<user_id>\att\<attachment_id>` (Rust 전용 명령으로만 읽기·쓰기) |

### 3.3 신뢰 경계와 쓰기 방식

설치 파일에서 프로젝트 URL과 publishable 키는 쉽게 꺼낼 수 있다. 그래서 "설치한 사람만 쓴다"는 보안 경계가 아니다. 누구든 키로 API를 직접 부를 수 있다고 가정하고, 보안은 **Auth 세션 + profiles 상태 + RLS + RPC**가 맡는다.

| 작업 | 방식 |
| --- | --- |
| 읽기 | 테이블·뷰 SELECT (RLS), 또는 `SECURITY INVOKER` 읽기 RPC (`get_home`, `search`) |
| 쓰기 | 도메인 테이블의 INSERT/UPDATE/DELETE/TRUNCATE를 `anon`·`authenticated`에서 회수. 쓰기는 `SECURITY DEFINER` RPC만 |
| DEFINER RPC 공통 | `SET search_path = ''`, 모든 객체 이름을 스키마로 완전 수식. 첫 줄에서 `auth.uid()`가 NULL이거나 활성 프로필이 없으면 거부 → 역할 확인 → 대상 행 잠금(6.7절 순서) → 규칙 재검사 → 변경 → `app.log()` |
| 작성자 | 함수 안에서 `auth.uid()`. 클라이언트가 보낼 수 없음 |
| 관리자 전용 정보 | 별도 RPC (`list_users_admin`, `get_usage_admin`) |

추가 방어: 불변 테이블(`doc_revisions`, `change_log`)과 동결 규칙(완료 빌드)은 트리거로도 막는다. 대시보드 SQL 편집기에서 실수로 고치는 경우까지 막기 위해서다.

### 3.4 함수 실행 권한 (리뷰 차단 지적 반영)

Postgres는 새 함수에 `PUBLIC` EXECUTE를 기본으로 준다. 첫 마이그레이션 맨 앞에서 기본값을 바꾸고, 필요한 것만 연다.

```sql
alter default privileges in schema public, app revoke execute on functions from public;
revoke all on schema app from public;
grant usage on schema app to authenticated;                  -- RLS 정책이 app 함수를 부르기 위해
grant execute on function app.current_role(), app.is_member() to authenticated;
-- app.log, app.require_role, app.require_build_writable, app.bootstrap_admin 등: 어떤 클라이언트 역할에도 EXECUTE 없음
revoke all on function app.bootstrap_admin(text) from public, anon, authenticated, service_role;  -- postgres만
-- public 쓰기 RPC: grant execute ... to authenticated (anon 없음)
-- public.ping(): anon에 허용 (정지 방지·접속 확인용, 데이터 없음)
```

- 테이블 권한도 SELECT부터 명시한다: `revoke all on all tables in schema public from anon, authenticated;` 후 필요한 SELECT만 부여.
- RLS 정책은 `using ((select app.is_member()))`처럼 감싸 질의당 한 번만 평가되게 한다.
- `app.seed_demo()` 같은 시연 함수는 운영 마이그레이션에 넣지 않는다. 시드는 로컬 `seed.sql`에만 둔다.

### 3.5 Tauri 보안 (리뷰 차단 지적 반영)

데스크톱 앱에서는 WebView의 XSS가 IPC를 통해 PC 권한으로 번질 수 있다.

| 항목 | 설정 |
| --- | --- |
| `app.withGlobalTauri` | `false` |
| capabilities | 메인 창 하나에 `deep-link`, `single-instance`, `opener`(https만), 전용 명령(세션 3개, 캐시 3개)만. `shell`·일반 `fs`·`http` 플러그인 없음 |
| CSP | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src https://<ref>.supabase.co; object-src 'none'; frame-src 'none'; base-uri 'none'` |
| 마크다운 렌더 | `marked`로 HTML 생성 → `att:<uuid>`는 **렌더 단계에서** `data-att-id="<uuid>"` 속성(이미지는 빈 `src`)으로 변환 → `DOMPurify`로 정화(`data-att-id`만 추가 허용) → 정화된 DOM에서 `[data-att-id]` 노드를 찾아 캐시의 `blob:` URL을 넣는다. **정화 뒤 HTML 문자열 치환은 하지 않는다.** |
| 링크 | 본문의 `https://` 링크만 클릭 시 opener로 연다. `javascript:` 등은 DOMPurify가 제거. `planningtool://` 링크는 앱 안에서 해석 |
| 첨부 열기 | 이미지 외 첨부(PDF 등)는 "다운로드 폴더에 저장" 후 탐색기에서 보여 주기만 한다. 앱이 직접 실행하지 않는다 |

### 3.6 기술 선택

| 영역 | 선택 | 근거 |
| --- | --- | --- |
| DB·인증·파일 | Supabase Free [확정] | |
| 앱 셸 | Tauri 2 [확정] | |
| 문서 형식 | 마크다운 (GFM) | diff가 텍스트로 깔끔하다. 블록 편집기는 diff·버전 고정과 궁합이 나쁘다 |
| 렌더 | `marked` + `DOMPurify` | |
| diff | `diff` (jsdiff) | |
| 검색 | 제목은 `pg_trgm` GIN, 본문은 최신 리비전만 `ILIKE` | 2글자 한국어("장비")는 트라이그램 인덱스를 못 탄다. 수백 건 규모에선 순차 탐색도 수 ms. 구현 후 실행 계획을 측정해 본문 인덱스 여부를 정한다 |
| DB 테스트 | pgTAP (`supabase test db`) + 동시성은 Node 스크립트(연결 2개) | |
| 앱 테스트 | Vitest | |

### 3.7 저장소 구조

```
PlanningTool/
├─ supabase/
│  ├─ config.toml
│  ├─ migrations/          # 00 권한 기본값, 01 스키마, 02 app 도우미, 03 불변·동결 트리거,
│  │                       # 04 RLS·권한, 05 문서 RPC, 06 빌드·항목 RPC, 07 인증·프로필,
│  │                       # 08 Storage, 09 읽기 RPC·뷰
│  ├─ functions/admin-reset-password/index.ts
│  ├─ seed.sql             # 로컬 전용
│  └─ tests/*.test.sql     # pgTAP
├─ app/                    # React (Vite)
├─ src-tauri/              # Tauri (Rust): capabilities, 세션·캐시 명령
├─ scripts/
│  ├─ check-secrets.mjs    # 빌드 전후 비밀 키 검사
│  ├─ backup.mjs           # DB 덤프 + Storage 동기화
│  ├─ restore-storage.mjs
│  └─ concurrency-test.mjs
├─ .env.example
└─ docs/DESIGN.md
```

---

## 4. 데이터 모델

### 4.1 ERD

```
auth.users ──1:1── profiles (역할·직군·상태·must_change_password)

builds ──< categories ──< build_items >── documents ──< doc_revisions ──< revision_attachments >── attachments
   │           ▲            │   │  ▲          │  ▲            ▲                                     │
   │           └(category_id, build_id) 복합 FK│  │            │                                     └─> storage.objects
   │                        │   │  └ carried_from_item_id (UNIQUE, 한 방향)
   │                        │   └──── (pinned_revision_id, document_id) 복합 FK ─┘ (확정 리비전만)
   └────────────────────────┘ (build_id NULL = 미배정)
documents.parent_id ──> documents
documents.(head_rev_id | latest_published_rev_id, id) ──> doc_revisions(id, document_id)
change_log (모든 변경)            app_meta (단일 행: 워크스페이스명·앱 최소 버전)
```

공통: 도메인 키는 `bigint generated always as identity`, 사용자는 `uuid`, 시각은 `timestamptz`. **모든 FK는 `ON DELETE RESTRICT`** (대시보드 실수 삭제 시 연쇄 삭제 방지).

### 4.2 테이블

**profiles**

| 컬럼 | 설명 |
| --- | --- |
| id | uuid PK, FK → auth.users |
| display_name | 1~40자, 앞뒤 공백 제거 |
| role | `admin` / `editor` / `viewer` |
| discipline | `planning` / `dev` / `art3d` / NULL |
| status | `pending` / `active` / `disabled` |
| must_change_password | 관리자 재설정 후 첫 로그인에 변경 강제 |
| approved_at, approved_by, created_at | |

- 이메일 사본을 두지 않는다. 관리자 화면은 `list_users_admin()`이 `auth.users.email`을 직접 읽는다 (사본이 낡거나 노출될 일이 없다).
- 역할을 JWT `user_metadata`에 두지 않는다 (사용자가 바꿀 수 있는 값).
- 읽기 노출: 컬럼 권한으로 `id, display_name, role, discipline, status`만. RLS는 본인 행 + 멤버에게 `status in ('active','disabled')` 행 (비활성자 이름은 이력 표시에 필요). **pending 행은 관리자 RPC로만 보인다.**

**app_meta** (단일 행): `workspace_name`, `min_app_version`, `latest_app_version`, `download_note`(설치 파일 위치 안내 문구), `last_backup_at`, `updated_at`.

**app_settings** (단일 행, 관리자 RPC로만 읽고 씀): `signup_code_hash`, `require_email_confirmed`(2차용, 기본 false). 팀 로고는 앱 번들에 넣는다.

**builds**

| 컬럼 | 설명 |
| --- | --- |
| id | |
| name | UNIQUE. CHECK `^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(-[a-z0-9]{1,20})?$` [확정: 숫자.숫자.숫자 + 선택 접미사]. 앞자리 0·5자리 이상 금지 → `0.0.2`와 `0.0.02` 동률·정수 범위 문제 없음 |
| ver_major, ver_minor, ver_patch | 생성 열 `split_part(...)::int` (IMMUTABLE) |
| ver_suffix | 생성 열. 접미사 없으면 NULL |
| title, description, target_date | |
| status | `planned` / `active` / `done` / `archived` |
| first_done_at | 처음 완료된 시각. NULL이 아니면 이후 이 빌드 쓰기는 관리자만 (6.4절) |
| closed_at, closed_by, created_at, created_by | |

정렬(최신순): `ver_major desc, ver_minor desc, ver_patch desc, (ver_suffix is not null) desc, created_at desc, id desc`. 같은 숫자면 접미사 빌드(hotfix 등)를 기본 빌드보다 나중 것으로 본다. 결과가 항상 하나로 정해진다.

**categories**: `id`, `build_id`, `name`, `sort_order`, `UNIQUE(build_id, name)`, `UNIQUE(id, build_id)`(복합 FK 대상). 빌드 종속 [확정], 새 빌드 생성 시 이전 빌드 카테고리 복사 옵션.

**documents**

| 컬럼 | 설명 |
| --- | --- |
| id | 공유 코드 `DOC-<id>` |
| parent_id | 계층. 순환 금지 (6.7절 잠금) |
| sort_order, discipline | |
| title | 최신 리비전 제목 사본 (목록·검색용, RPC만 갱신) |
| head_rev_no, head_rev_id | 최신 리비전. `head_rev_no`가 낙관적 잠금 기준 |
| latest_published_rev_id | 최신 확정 리비전 |
| deleted_at, deleted_by | 소프트 삭제 |
| created_*, updated_* | |

복합 FK `(head_rev_id, id)`, `(latest_published_rev_id, id)` → `doc_revisions(id, document_id)`. 순환 참조라 `DEFERRABLE INITIALLY DEFERRED`.

**doc_revisions** (불변)

| 컬럼 | 설명 |
| --- | --- |
| id, document_id, rev_no | `UNIQUE(document_id, rev_no)`, `UNIQUE(id, document_id)` |
| title, content | 스냅샷. content ≤ 1MB |
| change_note | 저장 메모 (선택) |
| created_at, created_by | |
| version_no, published_at, published_by, publish_note | 확정 정보. CHECK: **넷 다 NULL이거나 넷 다 NOT NULL**. `UNIQUE(document_id, version_no)` |

트리거: 확정 정보를 NULL → 값으로 한 번 채우는 UPDATE만 허용하고, 그 외 모든 열(저장 메모 포함)의 변경과 DELETE를 거부한다.

**attachments**

| 컬럼 | 설명 |
| --- | --- |
| id | uuid |
| document_id | |
| storage_path | `UNIQUE`. `docs/<document_id>/<uuid>.<ext>` |
| original_name | |
| mime, size_bytes, sha256 | **서버가 `storage.objects`에서 읽은 값** (클라이언트 값을 믿지 않음) |
| created_at, created_by | |

**revision_attachments**: `(revision_id, attachment_id)` PK. `save_document`가 본문의 `att:<uuid>` 참조를 서버에서 파싱해 채운다. 참조가 같은 문서의 등록된 첨부가 아니면 저장 거부. 과거 리비전의 첨부 목록은 이 표로 정확히 재현된다 (나중에 올린 첨부가 옛 빌드 화면에 섞이지 않음).

**build_items**

| 컬럼 | 설명 |
| --- | --- |
| id | 공유 코드 `ITEM-<id>` |
| build_id | NULL = 미배정 |
| category_id | 복합 FK `(category_id, build_id)` → `categories(id, build_id)` |
| title, discipline, kind(`feature`/`resource`) | |
| status | `todo` / `in_progress` / `done` / `carried_over` / `dropped` |
| scope_note | 반영 범위 |
| document_id, pinned_revision_id | 복합 FK `(pinned_revision_id, document_id)` → `doc_revisions(id, document_id)` |
| carried_from_item_id | 이관 원본. `UNIQUE` (한 항목은 한 번만 이관됨). 반대 방향(이관 대상)은 저장하지 않고 조회로 구한다 → 양방향 불일치가 생기지 않음 |
| sort_order, created_*, updated_* | |

CHECK:
- `category_id IS NULL OR build_id IS NOT NULL`
- `pinned_revision_id IS NULL OR document_id IS NOT NULL`
- `carried_from_item_id IS NULL OR carried_from_item_id <> id`
- `status <> 'done' OR pinned_revision_id IS NOT NULL` — 반영 완료 항목은 확정 버전이 반드시 있다

트리거: `pinned_revision_id`는 확정 리비전(`version_no IS NOT NULL`)만.

**change_log** (불변)

| 컬럼 | 설명 |
| --- | --- |
| id, at | |
| actor_id | uuid. 시스템 작업(`bootstrap_admin`, Edge Function)만 NULL 허용. 일반 RPC는 `auth.uid()` 필수 |
| entity_type, entity_id, build_id, document_id | |
| action | `create` / `update` / `delete` / `restore` / `status` / `reopen` / `complete` / `save_revision` / `publish` / `assign_doc` / `repin` / `unassign_doc` / `assign_build` / `unassign_build` / `carry_over` / `move` / `approve_user` / `set_role` / `set_status` / `reset_password` |
| summary, reason | |
| data | jsonb 전/후 값. **본문 전문은 넣지 않는다** (리비전 id·rev_no·제목·바이트 수만). Free 500MB 절약 |

1차에 만들지 않는 것: `comments`, `doc_reads` (2차 마이그레이션에서 리비전 id를 참조해 추가).

### 4.3 뷰 (`security_invoker = true`)

| 뷰 | 용도 |
| --- | --- |
| v_documents | 문서 + 배포 상태(`draft` / `published` / `published_with_changes`) + 버전 번호 |
| v_build_items | 항목 + **고정 리비전의 제목** + 고정 버전 번호 + 최신 확정 번호 + `is_outdated` + 이관 대상 id(조회) |
| v_unassigned_items | 미배정 세 목록 (`unassigned_reason`: no_build / no_document / no_pin) |
| v_unlinked_documents | 어느 빌드 항목에도 연결되지 않은 기획서 (미배정 네 번째 목록) |
| v_change_log | 이력 + 작성자 이름 |
| v_revisions | 리비전 목록(본문 제외) + 작성자·확정자 이름 + 크기 |

- 구현 메모: v_tree는 만들지 않았다. 사이드바는 `builds`, `categories`, `v_build_items`를 각각 읽어 앱에서 조립한다 (작은 팀 규모라 충분).

---

## 5. 회원가입·로그인

### 5.1 방식 [확정]

- 이메일 + 비밀번호. Supabase Auth의 "Confirm email"은 **끈다**. SMTP를 연결하지 않는다.
- 비밀번호 최소 10자.
- 세션은 supabase-js가 관리하고, 저장소는 Windows 자격 증명 관리자 (3.2절).

### 5.2 가입 → 승인 흐름

```
[가입 화면] 이메일·비밀번호·표시 이름·직군·가입 코드
     │ supabase.auth.signUp()  → 이메일 인증이 꺼져 있어 바로 세션 발급
     │ auth.users INSERT 트리거 → profiles(status='pending', role='viewer') 생성
     ▼
[승인 대기 화면] 데이터는 RLS로 아무것도 안 보임. 로그아웃만 가능
     │ 관리자: 사용자 관리 → 승인 대기 목록(이메일 포함) → 본인 확인(메신저·대면) → [승인] + 역할·직군
     ▼
[정상 사용]
```

- 이메일 인증이 없으므로 남의 주소로도 가입할 수 있다. **관리자가 승인 전에 본인에게 직접 확인하는 것이 인증을 대신한다.** 승인 화면에 "본인 확인 후 승인" 안내를 둔다.
- 가입 트리거의 입력 정제: 표시 이름 공백 제거·길이 1~40(없으면 이메일 앞부분), 직군은 허용 목록 밖이면 NULL, 이메일 소문자 비교. 잘못된 메타데이터로 가입이 500 오류가 나지 않게 한다.
- **가입 코드 [확정]**: publishable 키는 설치 파일에서 꺼낼 수 있어 외부인이 가입 요청을 넣을 수 있다. 데이터는 못 보지만 승인 대기 목록이 지저분해진다. `app_settings.signup_code_hash`가 설정돼 있으면 트리거가 코드 불일치 가입을 거부한다. 코드는 팀에 구두·메신저로 전달하고 관리자가 바꿀 수 있다.
- 관리자에게 승인 대기 알림: 앱 홈 상단 배지 "승인 대기 n명".

### 5.3 첫 관리자 지정

1. 오너가 앱에서 일반 가입한다 (pending).
2. 오너가 Supabase 대시보드 SQL 편집기에서 실행:
   ```sql
   select app.bootstrap_admin('owner@example.com');
   ```
   - `postgres`만 실행 가능.
   - `auth.users`에서 이메일로 Auth 사용자를 찾아 그 uuid의 프로필을 `active` + `admin`으로 바꾼다 (프로필 사본이 아니라 Auth 원본과 매칭).
   - 활성 관리자가 한 명도 없을 때만 동작 (관리자 잠금 아래 검사).
3. 이후 관리자 지정은 앱에서만 한다.

### 5.4 역할·상태 관리

| RPC | 규칙 |
| --- | --- |
| `approve_user(user_id, role, discipline)` | 관리자. **pending인 사용자만** (재승인으로 역할 변경을 대신할 수 없음) |
| `set_user_role(user_id, role, reason)` | 관리자. 자기 자신 불가. 마지막 활성 관리자 강등 불가 |
| `set_user_status(user_id, status, reason)` | 관리자. 자기 자신 불가. 마지막 활성 관리자 비활성화 불가 |
| `update_my_profile(display_name)` | **active만**. pending·disabled는 거부 (퇴사자가 이름을 바꿔 과거 이력을 오염시키는 것 방지) |
| `list_users_admin()` | 관리자. 이메일·가입일·상태 포함 |

- 관리자 수 검사는 `pg_advisory_xact_lock(hashtext('admins'))` 아래에서 한다 (두 관리자가 동시에 서로를 강등하는 경쟁 방지).
- disabled 사용자는 Auth 로그인은 되지만 RLS·RPC가 모두 막는다 (`app.is_member()`가 status를 매번 읽음). 앱은 "비활성 계정" 화면만 보여 준다.

### 5.5 비밀번호 재설정 [확정: 관리자가 처리]

SMTP가 없으므로 사용자가 스스로 재설정 메일을 받을 수 없다.

- **Edge Function `admin-reset-password`** (기본안):
  1. 앱(관리자)이 사용자 JWT로 함수 호출 `{ user_id }`.
  2. 함수가 호출자 JWT를 검증하고 `profiles`에서 활성 관리자인지 확인.
  3. 임시 비밀번호(16자 무작위)를 만들어 `auth.admin.updateUserById(user_id, { password })` 호출. 대상 `profiles.must_change_password = true`.
  4. `change_log`에 `reset_password` 기록 (actor = 호출 관리자, 비밀번호는 기록하지 않음).
  5. 임시 비밀번호를 관리자 화면에 **한 번만** 보여 준다. 관리자가 본인에게 직접 전달.
  6. 사용자가 로그인하면 "비밀번호 변경" 화면으로 강제 이동 → `auth.updateUser({ password })` → RPC `clear_must_change_password()`.
- service 키는 Supabase가 Edge Function 실행 환경에 주입하는 값만 쓴다. 저장소·앱·백업 PC에 두지 않는다. Edge Function은 Free 플랜에서 쓸 수 있다.
- 대안(비상): 대시보드 Authentication 화면에서 오너가 직접 처리.
- 택하지 않은 안: SQL로 `auth.users.encrypted_password`를 직접 고치는 RPC. Auth(GoTrue) 내부 테이블을 직접 건드려 업그레이드 때 깨질 수 있다.

### 5.6 나중에 이메일 인증을 켤 때 (2차 확장 여지)

- 커스텀 SMTP 연결 → "Confirm email" 켬 → 이메일 템플릿에 `{{ .Token }}`(6자리 코드)만 넣는다.
- 앱은 링크 대신 **코드 입력 화면**에서 `verifyOtp({ email, token, type: 'signup' | 'recovery' })`를 부른다. 딥링크·리다이렉트 URL에 의존하지 않으므로 메일을 휴대폰에서 열어도 된다.
- `approve_user`는 설정값 `require_email_confirmed`가 켜지면 `auth.users.email_confirmed_at IS NOT NULL`을 확인한다.
- 1차 데이터 모델·화면 흐름은 바뀌지 않는다 (가입 화면 뒤에 코드 입력 단계 하나 추가).

---

## 6. 핵심 규칙 (DB에서 보장)

**RPC** = 함수 안 검사, **제약** = CHECK/UNIQUE/FK, **트리거** = BEFORE 트리거.

### 6.1 확정 버전 고정

| # | 규칙 | 보장 위치 |
| --- | --- | --- |
| 1 | 저장하면 새 리비전이 생기고 기존 리비전은 바뀌지 않는다 | RPC `save_document` + 트리거 |
| 2 | 확정은 문서의 최신 리비전에만, 사유 필수, 번호는 문서별 1부터 | RPC `publish_document` (문서 행 잠금 후 `rev_no = head_rev_no`·미확정 확인) + UNIQUE |
| 3 | 확정 리비전은 수정·삭제·확정 취소 불가 | 트리거 + CHECK(확정 정보 넷 동시) |
| 4 | 확정 시 본문의 모든 `att:` 참조가 같은 문서의 등록된 첨부인지 검사 | RPC |
| 5 | 항목은 같은 문서의 확정 리비전만 고정 | 복합 FK + 트리거 |
| 6 | 빌드 문맥 화면은 고정 리비전의 **제목·본문·첨부 목록**을 보여 준다 | 뷰 `v_build_items` + `revision_attachments` |
| 7 | 더 새 확정본이 생겨도 자동으로 따라가지 않는다. "최신 확정 v3 있음 (현재 v2)" 표시만 | 뷰 `is_outdated` |
| 8 | 갱신(repin)은 작성자 이상, 사유 필수, 호출 시 알고 있던 현재 고정 리비전(`expected_revision_id`)과 같을 때만 | RPC `repin_item` |
| 9 | 기획서 연결(`assign_document`)은 **문서가 연결되지 않은 항목에만**. 이미 연결된 항목은 `repin_item` 또는 `unassign_document`(사유 필수)로만 바꾼다 | RPC |
| 10 | 반영 완료(`done`) 항목은 확정 버전이 반드시 있다 | CHECK |
| 11 | 확정본이 없는 문서도 연결할 수 있으나 "확정 버전 없음" 배지. 빌드를 `active`로 바꿀 때 경고 | 뷰 + RPC warnings |
| 12 | 어떤 항목이든 연결된 문서, 살아 있는 자식이 있는 문서는 삭제 불가. 삭제된 문서는 저장·확정·연결 불가 | RPC |

### 6.2 작성 중 / 확정 구분 [확정]

- 기획서 상단 배지: `작성 중` / `확정 vN` / `확정 vN + 작성 중 변경 있음`.
- 열람자(개발·아트)도 확정 전 초안을 볼 수 있다 **[확정]**. 초안을 볼 때는 화면 상단에 **"확정 전 초안 — 개발 기준이 아님"** 경고 띠를 항상 붙인다.
- 라이브러리의 문서 화면은 확정본이 있으면 최신 확정본을 먼저 보여 주고, "최신 초안 보기" 탭을 둔다. 확정본이 없으면 초안을 경고 띠와 함께 보여 준다.
- **빌드 문맥(`ITEM-…`) 화면은 항상 고정된 확정본만 보여 준다 [확정].**
- 검색 결과도 초안을 포함하되 "초안" 표시를 붙인다.

### 6.3 빌드 이관 (RPC `carry_over_items`)

인자: `source_build_id, target_build_id, item_ids (NULL = 미완료 전체), repin_latest boolean, reason`.

1. **대상은 반드시 빌드다.** 대상이 `planned` 또는 `active`여야 하고, 원본과 같으면 안 된다. 미배정으로 빼는 일은 이관이 아니라 `unassign_item_from_build`로 한다 (v0.2의 "대상 NULL" 분기는 규칙이 서로 충돌해 제거했다).
2. 원본 빌드는 `planned`/`active`여야 한다. 완료 빌드에서는 이관하지 않는다. 완료 전에 이관하고 닫는 순서다 (6.4절).
3. 대상 항목은 `todo`/`in_progress`만. 다른 상태가 섞이면 거부.
4. 원본 항목은 원래 빌드에 남고 상태만 `carried_over`가 된다. 이 상태는 이 RPC만 설정할 수 있다 (`update_item`으로는 불가).
5. 대상 빌드에 새 항목을 만든다. 제목·직군·종류·범위·문서·고정 버전을 복사하고 `carried_from_item_id`를 채운다. `UNIQUE(carried_from_item_id)`로 중복 이관이 불가능하다.
6. 카테고리는 대상 빌드에서 이름으로 찾고 없으면 만든다.
7. 고정 버전은 그대로 복사한다. `repin_latest`면 `repin` 이력이 따로 남는다.
8. 원본·대상 빌드 양쪽에 `carry_over` 이력을 남긴다. 사유 필수.
9. 잠금: 두 빌드를 id 오름차순으로 잠근 뒤(6.7절) 상태를 다시 검사한다.

### 6.4 빌드 생명주기 [확정]

```
planned(예정) ──> active(개발 중) ──> done(완료) ──> archived(보관)
                       ▲                 │
                       └── reopen ───────┘  관리자만, 사유 필수
```

| 전환 | 권한 | 조건·기록 |
| --- | --- | --- |
| planned → active | 작성자 | 확정본 없는 연결 항목이 있으면 경고 |
| active → done (완료) | 작성자 (재완료는 관리자) | `todo`/`in_progress` 항목이 0개여야 함. 남아 있으면 거부하고 개수를 돌려줌 → 앱이 "이관 / 제외(사유)" 화면으로 안내. 강제 완료 옵션은 없다. 첫 완료 시 `first_done_at` 기록. 매 완료 시 `change_log(action='complete')`의 data에 **그 시점 전체 항목의 문서·고정 리비전·상태·범위 스냅샷**을 남긴다 |
| done → active (되돌림) | **관리자만** [확정] | 사유 필수. `change_log(action='reopen')` |
| done → archived | 관리자 | 완료 빌드 변경이므로 관리자만 |
| planned → archived (취소) | 작성자 | 항목이 없거나 전부 이관·제외된 경우 |

**완료 빌드 동결 (트리거)**: 빌드가 `done`/`archived`이면 그 빌드의 `build_items`·`categories`에 대한 INSERT·UPDATE·DELETE를 **전부** 거부한다 (항목 추가·삭제·이름·카테고리 이동 포함). 예외 없음.

**한 번 완료된 빌드 (`first_done_at IS NOT NULL`)**: 관리자가 되돌려 `active`가 된 동안에도 그 빌드의 쓰기는 **관리자만** 할 수 있다 [확정: 일반 작성자는 완료 빌드를 바꿀 수 없다]. 되돌림 → 수정 → 재완료가 전부 이력에 남고, 각 완료 시점 스냅샷이 남으므로 "처음 완료했을 때의 기준"은 이력에서 언제든 재현된다.

> 리뷰 의견 차이: Codex는 첫 완료 후 영구 봉인(되돌림 불가, 정정은 별도 기록), Antigravity는 관리자가 사유와 함께 되돌림을 권했다. 오너가 후자로 확정했고, Codex가 지적한 위험(되돌린 뒤 일반 작성자가 기준을 바꾸는 것, 완료 당시 기준 소실)은 위 두 장치(관리자 전용 쓰기, 완료 시점 스냅샷)로 막는다.

- 빌드 삭제: 관리자만, 항목이 하나도 없을 때만.
- 이름 변경: `planned`/`active`이고 한 번도 완료되지 않았을 때만.

### 6.5 변경 이력

- 모든 쓰기 RPC는 같은 트랜잭션에서 `app.log()`를 1회 이상 호출한다.
- **사유 필수**: 확정, repin, 기획서 연결 해제, 빌드 배정·해제, 이관, 빌드 완료·되돌림·보관, 항목 제외(`dropped`)·삭제, 문서 삭제, `active` 빌드 항목의 반영 범위 변경, 역할·상태 변경, 비밀번호 재설정.
- **사유 선택**: 초안 저장 메모, 계획 단계(`planned`) 빌드의 항목 수정, 이름·정렬 변경.
- 이력 화면 필터: 기간, 빌드, 기획서, 작성자, 동작.

### 6.6 미배정 관리

| 목록 | 조건 | 처리 RPC |
| --- | --- | --- |
| 반영 빌드 미정 항목 | `build_id IS NULL` | `assign_item_to_build(item_id, build_id, category_id, reason)` — **같은 항목 id·연결·고정 버전을 유지**한 채 빌드·카테고리 지정. 대상은 `planned`/`active`, 한 번 완료된 빌드는 관리자만 |
| 기획서 미연결 항목 | 빌드는 있으나 `document_id IS NULL` | `assign_document` |
| 연결됐지만 확정 버전 없는 항목 | `document_id` 있음, `pinned_revision_id` 없음 | 문서 확정 후 `repin_item` |
| 어떤 항목에도 연결되지 않은 기획서 | | 항목 생성 |

빌드에서 미배정으로 빼기: `unassign_item_from_build(item_id, reason)` — 같은 행을 `build_id = NULL, category_id = NULL`로 옮긴다. 빌드가 `planned`/`active`일 때만 (완료 빌드는 동결).

### 6.7 동시성: 잠금 순서와 경쟁 조건

한 RPC가 한 트랜잭션이어도 서로 다른 RPC가 동시에 돌면 경쟁이 생긴다. 모든 RPC가 같은 순서로 잠근다.

1. `builds` (여러 개면 id 오름차순) `FOR UPDATE`
2. `categories` (id 오름차순)
3. `build_items` (id 오름차순)
4. `documents` `FOR UPDATE`

- 항목을 만들거나 옮기는 모든 RPC는 먼저 대상 빌드 행을 잠그고 상태를 다시 읽는다 → "완료 검사 통과 직후 새 미완료 항목이 끼어드는" 경쟁이 없다.
- `save_document`·`publish_document`는 같은 문서 행을 잠근다 → 저장 중 확정 경쟁이 없다.
- 문서 계층(`parent_id`) 변경은 `pg_advisory_xact_lock(hashtext('documents_hierarchy'))` 아래에서 순환을 검사한다.
- 정렬 변경(`move_item`, `move_category`)은 한 번에 한 칸 이동이라 두 행만 바꾼다. 바꾸는 두 행도 id 오름차순으로 잠근다.
- 검증: `scripts/concurrency-test.mjs`가 DB 연결 2개로 동시 이관, 완료 직전 항목 추가, 저장 중 확정, 같은 요청 중복 전송을 재현한다 (14장).

---

## 7. 권한

### 7.1 권한 표

| 동작 | admin | editor | viewer | pending | disabled |
| --- | :-: | :-: | :-: | :-: | :-: |
| 열람 (빌드·항목·확정본·이력) | O | O | O | X | X |
| 확정 전 초안 열람 | O | O | O (경고 띠) [확정] | X | X |
| 기획서 생성·저장·확정 [확정: 작성자 전원] | O | O | X | X | X |
| 기획서 삭제(소프트) | O | 본인 작성 + 연결 없음 | X | X | X |
| 기획서 복원 | O | X | X | X | X |
| 반영 항목 생성·수정·배정·repin·이관 (미완료 빌드) | O | O | X | X | X |
| 한 번 완료된 빌드의 쓰기 | O | X | X | X | X |
| 빌드 생성·시작·완료·보관 | O | O (재완료는 admin) | X | X | X |
| 빌드 되돌림(done → active)·삭제 | O | X | X | X | X |
| 카테고리 관리·순서 변경 | O | O | X | X | X |
| 첨부 업로드 | O | O | X | X | X |
| 사용자 승인·역할·상태·비밀번호 재설정 | O | X | X | X | X |
| 내 표시 이름 변경 | O | O | O | X | X |
| 내 비밀번호 변경 (Auth) | O | O | O | O | X |

직군은 권한이 아니라 분류다.

### 7.2 RLS 요약

```sql
create function app.current_role() returns text
  language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.status = 'active'
$$;
create function app.is_member() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'active')
$$;

-- 도메인 테이블 공통
alter table public.builds enable row level security;
revoke all on public.builds from anon, authenticated;
grant select on public.builds to authenticated;
create policy builds_read on public.builds for select to authenticated using ((select app.is_member()));

-- profiles
revoke all on public.profiles from anon, authenticated;
grant select (id, display_name, role, discipline, status) on public.profiles to authenticated;
create policy profiles_self on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy profiles_members on public.profiles for select to authenticated
  using ((select app.is_member()) and status in ('active', 'disabled'));
```

- 읽기 RPC `get_home()`, `search(q)`는 `SECURITY INVOKER` → 위 RLS를 그대로 받는다. 승인 대기 수 같은 관리자 집계는 `get_admin_badges()`(DEFINER, 관리자 확인)로 분리.
- 테스트는 anon / pending / disabled / viewer / editor / admin 여섯 상태로 모든 뷰·읽기 RPC·쓰기 RPC를 확인한다 (14장).

### 7.3 Storage (`attachments` 버킷, 비공개)

버킷 설정은 마이그레이션에서 직접 한다:

```sql
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('attachments', 'attachments', false, 10485760,
        array['image/png','image/jpeg','image/webp','image/gif','application/pdf']);
```

| 동작 | 정책 |
| --- | --- |
| 읽기(다운로드) | `bucket_id = 'attachments'` + `app.is_member()` |
| 업로드 | `bucket_id = 'attachments'` + 작성자 이상 + 경로가 정확히 `docs/<숫자>/<uuid>.<확장자>`(`storage.foldername(name)` 길이 2, 첫 칸 `docs`, `..` 없음) + 그 숫자가 삭제되지 않은 문서 id |
| 수정·덮어쓰기·삭제 | 정책 없음 = 불가 |

용량 정책 (Free Storage 1GB 고려):
- 이미지는 업로드 전 앱이 **긴 변 2000px로 줄이고 WebP로 변환**한다. 이미지 상한 5MB(앱 검사), 전체 상한 10MB(버킷 검사).
- ZIP·영상·원본 3D 파일은 올리지 않는다. 사내 NAS·드라이브 링크를 본문에 적는다.
- 관리자 화면에 DB 크기·첨부 총용량·한도 대비 비율을 보여 준다 (`get_usage_admin()`). 70%에서 경고.

업로드 순서:
1. 앱이 Storage에 업로드 (`upsert: false`).
2. RPC `register_attachment(document_id, storage_path, original_name)` — **`storage.objects`에서 해당 객체를 직접 읽어** 존재·`owner = auth.uid()`·경로의 문서 id 일치를 확인하고, 실제 MIME·크기를 저장한다. `storage_path` UNIQUE.
3. 등록되지 않은 고아 파일은 관리자 정리 대상(2차).

다운로드와 캐시:
- **서명 URL을 쓰지 않는다.** 앱이 사용자 세션으로 `storage.download()`를 호출한다 → 비활성화된 사용자는 즉시 못 받는다 (서명 URL 유효 시간 동안 접근이 남는 문제 없음).
- 받은 파일은 첨부 id로 로컬 캐시에 저장한다. 첨부는 불변이라 캐시 무효화가 필요 없다 → Free Egress 절약, 종일 켜 둬도 이미지가 깨지지 않는다.
- 캐시는 사용자별 폴더. 로그아웃 시 그 사용자 캐시를 지운다.

---

## 8. 키와 비밀 관리

| 값 | 어디에 | 비고 |
| --- | --- | --- |
| 프로젝트 URL, **publishable 키**(`sb_publishable_…`) | 앱 빌드 시 `.env.production` → 번들 | 공개 값. 설치 파일에서 추출 가능하다고 가정 |
| service_role / secret 키(`sb_secret_…`) | **Edge Function 실행 환경에만** (Supabase가 주입) | 앱·Rust 코드·설치 파일·저장소·백업 PC 어디에도 없음 |
| DB 비밀번호 (Session Pooler 접속 문자열) | 운영 담당 PC의 Windows 자격 증명 관리자 | 백업·마이그레이션용 |
| 백업용 viewer 계정 비밀번호 | 같음 | Storage 백업용 |
| 백업 암호화 비밀번호 | 오너 + 운영 담당 보관 | |

강제 장치:
1. `.gitignore`에 `.env*` (`.env.example` 제외).
2. 앱 환경 변수는 허용 목록(`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`)만 번들에 넣는다.
3. `scripts/check-secrets.mjs` — 빌드 전과 **최종 설치 파일·번들 생성 후** 두 번 실행:
   - 값·파일에 `sb_secret_`가 있으면 실패.
   - JWT 형태(`eyJ…` 3마디) 문자열을 찾아 payload를 디코딩하고 `role`이 `service_role`이면 실패 (레거시 키는 평문 검색으로 안 잡힘).
   - `sb_publishable_…`과 URL은 통과 (v0.2안의 "anon이 아니면 실패" 오탐 제거).
4. 업데이트 서명 개인키(2차 자동 업데이트 시)도 같은 검사 대상.

---

## 9. API (RPC와 읽기 대상)

오류는 `raise exception using errcode = 'PT4xx'` → HTTP 403(권한) / 404 / 409(충돌) / 422(규칙 위반). 앱 호환을 위해 RPC 인자 추가는 항상 `DEFAULT`를 준다 (12.4절).

### 9.1 읽기

| 대상 | 모드 | 용도 |
| --- | --- | --- |
| `get_home()` | INVOKER | 현재 개발 빌드(진행률·직군별 미완료), 다음 예정 빌드, 최근 변경 20건, 미배정 수 |
| `get_admin_badges()` | DEFINER(관리자) | 승인 대기 수 |
| `search(q)` | INVOKER | 빌드명·항목 제목·문서 제목·최신 리비전 본문. 삭제 문서 제외, 초안 표시, 최대 50건 |
| `v_build_items`, `v_documents`, `v_unassigned_items`, `v_unlinked_documents`, `v_change_log`, `v_revisions` | 뷰(INVOKER) | 4.3절 |
| `builds`, `categories`, `doc_revisions`, `revision_attachments`, `attachments`, `profiles`, `app_meta` | 테이블 SELECT | |
| `list_users_admin()`, `get_usage_admin()` | DEFINER(관리자) | |
| `ping()` | anon 허용 | 접속 확인·정지 방지. 데이터 없음 |

### 9.2 쓰기 (모두 DEFINER)

| 함수 | 권한 | 비고 |
| --- | --- | --- |
| `update_my_profile(display_name)` | active | |
| `clear_must_change_password()` | 본인 | |
| `approve_user`, `set_user_role`, `set_user_status` | admin | 5.4절 |
| `set_signup_code(code)` | admin | |
| `record_backup()` | active | `app_meta.last_backup_at`만 갱신 (11.4) |
| `update_app_meta(workspace_name, min_app_version, latest_app_version, download_note)` | admin | |
| `create_build(name, title, description, target_date, copy_categories_from)` | editor | |
| `update_build(id, title, description, target_date)` | editor | |
| `rename_build(id, name, reason)` | editor | 미완료 이력 빌드만 |
| `set_build_status(id, status, reason)` | 6.4절 표 | |
| `delete_build(id)` | admin | 빈 빌드만 |
| `create_category(build_id, name)`, `rename_category(id, name)`, `delete_category(id)` | editor | 빈 카테고리만 삭제 |
| `move_category(id, direction)` | editor | 위/아래 한 칸 |
| `create_item(build_id, category_id, title, discipline, kind, scope_note, document_id)` | editor | 문서를 주면 최신 확정본 자동 고정 |
| `update_item(id, title, discipline, kind, scope_note, status, reason)` | editor | `carried_over`는 설정 불가. `done`은 핀 필수 |
| `move_item(id, direction, category_id)` | editor | 한 칸 이동 또는 같은 빌드 안 카테고리 변경 |
| `assign_item_to_build(item_id, build_id, category_id, reason)` | editor | 미배정 항목만 |
| `unassign_item_from_build(item_id, reason)` | editor | |
| `delete_item(id, reason)` | editor | 이관 관계 없음 + `todo`/`dropped` + 동결 아님. 그 외는 `dropped`로 |
| `assign_document(item_id, document_id, revision_id)` | editor | 문서 미연결 항목만 |
| `repin_item(item_id, revision_id, expected_revision_id, reason)` | editor | |
| `unassign_document(item_id, reason)` | editor | |
| `carry_over_items(source_build_id, target_build_id, item_ids, repin_latest, reason)` | editor | 6.3절 |
| `create_document(parent_id, discipline, title, content)` | editor | 리비전 1 |
| `save_document(id, base_rev_no, title, content, change_note)` | editor | 10장 |
| `publish_document(id, rev_no, publish_note)` | editor | |
| `update_document_meta(id, parent_id, discipline)`, `move_document(id, direction)` | editor | |
| `delete_document(id, reason)` | editor(본인)/admin | |
| `restore_document(id, reason)` | admin | |
| `register_attachment(document_id, storage_path, original_name)` | editor | 7.3절 |
| Edge Function `admin-reset-password` | admin | 5.5절 |

---

## 10. 동시 편집 충돌

- 실시간 공동 편집·편집 중 표시는 1차에 없다. **낙관적 잠금은 `save_document`에만** 둔다 (빌드·항목은 RPC 안의 잠금 순서와 상태 재검사로 충분).
- `save_document(id, base_rev_no, …)`: 문서 행 `FOR UPDATE` → `base_rev_no = head_rev_no`이면 새 리비전, 아니면 `PT409` + 최신 리비전 번호·작성자·시각.
- 충돌 대화상자 "○○님이 14:02에 먼저 저장했습니다":
  1. 내 변경과 최신본 diff 보기
  2. 내 내용을 클립보드에 복사하고 최신본으로 다시 열기
  3. 내 내용으로 저장 — 대화상자가 받은 **최신 `rev_no`를 새 `base_rev_no`로** 다시 보낸다. 그 사이 또 누가 저장했으면 다시 409. 상대 내용은 이전 리비전에 남는다 (유실 없음). 이력에 "충돌 후 저장" 표시.
- 편집을 시작할 때 최신 리비전이 10분 안에 다른 사람이 저장한 것이면 "○○님이 방금 수정했습니다" 안내만 띄운다 (Presence 대신).
- 편집 중 내용은 앱 로컬 저장소에 자동 임시 저장. 키 `draft:<user_id>:<doc_id>:<base_rev_no>` (계정·문서·기준 리비전별 격리). 저장 성공 시 삭제. 로그아웃 시 저장 안 된 초안이 있으면 경고한다.
- 네트워크 오류·서버 정지 중에는 저장 버튼이 "저장 실패"를 표시하고 로컬 초안을 지키며, 재연결 후 같은 `base_rev_no` 검사로 저장한다.

---

## 11. Supabase Free 운영: 정지 대응·백업·복구

### 11.1 Free 제약 (프로젝트 생성 시 최신 값 재확인)

| 제약 | 대응 |
| --- | --- |
| 7일간 활동이 적으면 프로젝트 일시 정지 | 11.2 정지 방지 + 11.3 정지 안내·재개 |
| 자동 백업을 내려받을 수 없음 | 11.4 자체 백업 |
| DB 500MB | 이력에 본문 전문 미기록, 리비전 1MB 상한, 사용량 화면 |
| Storage 1GB, 월 전송량 제한 | 7.3 리사이즈·형식 제한·로컬 캐시 |
| 직접 DB 연결(5432)은 IPv6 전용 | 백업·마이그레이션은 **Session Pooler**(IPv4) 접속 문자열 사용 |

### 11.2 정지 방지

- 운영 담당 PC의 Windows 작업 스케줄러가 **매일 백업 스크립트**를 돌린다. 백업이 DB를 읽으므로 그 자체가 활동이다.
- 추가로 스크립트 첫 단계에서 `ping()`을 호출하고 실패하면 담당자에게 알린다 (작업 스케줄러 실패 기록 + 바탕화면 알림).
- 연휴에 담당 PC가 꺼질 수 있으면 두 번째 PC에도 `ping()`만 하는 작업을 3일 간격으로 등록한다.
- 택하지 않은 안: GitHub Actions 예약 실행. 원격 저장소가 없고 외부 서비스에 접속 정보를 둬야 한다.

### 11.3 정지됐을 때

- 앱: 시작 시와 요청 실패 시 `ping()`으로 확인. 연결은 되는데 프로젝트가 응답하지 않으면 **"서버가 일시 정지 상태입니다. 운영 담당(○○)에게 알려 주세요"** 화면을 보여 준다. 편집 중이던 내용은 로컬 초안으로 지킨다. 오프라인과 정지를 구분해 문구를 다르게 쓴다.
- 담당자: Supabase 대시보드 → 프로젝트 → **Resume/Restore project** → 몇 분 뒤 앱에서 로그인·고정 버전 열람·첨부 표시 확인.
- 대시보드에서 재개할 수 없는 경우(오래 정지되면 재개 기간이 지날 수 있음): 11.5 절차로 새 Free 프로젝트에 복구하고, 새 URL·키로 앱을 다시 빌드해 배포한다.

### 11.4 자체 백업 (`npm run backup`, 매일 + 마이그레이션 배포 직전)

| 대상 | 방법 |
| --- | --- |
| 스키마 | 원천은 Git의 `supabase/migrations`. 확인용으로 `supabase db dump --db-url <session pooler>`도 함께 저장 |
| 도메인 데이터 | `supabase db dump --db-url <pooler> --data-only --schema public` |
| 계정 | `--data-only --schema auth` 중 `auth.users`, `auth.identities` (비밀번호 해시 포함 → 복구 후 기존 비밀번호로 로그인 가능) |
| Storage 메타 | `storage.objects` 목록(경로·크기·해시)을 manifest로 저장 |
| 첨부 파일 | **viewer 권한 백업 계정**으로 로그인해 내려받는다 (service 키 불필요, 백업 PC가 털려도 쓰기 불가). 첨부는 불변이므로 `attachments/<id>` **단일 미러 폴더에 추가만** 하고 지우지 않는다. 날짜별 manifest가 그 시점에 필요한 파일 목록·해시를 가리킨다 |

- 결과: `backups/<YYYYMMDD-HHmm>/`(SQL 3개 + manifest) + `backups/attachments/` 미러.
- SQL 파일은 비밀번호 해시를 포함하므로 **암호화 압축**(AES)한 뒤 사내 공유 폴더에 사본을 둔다.
- 보관: 일일 30개, 월말 12개. 오래된 날짜 폴더는 지우지만 미러의 파일은 지우지 않는다.
- 실패 시: 스크립트가 0이 아닌 코드로 끝나고 작업 스케줄러 기록 + 알림. 백업이 끝나면 스크립트가 viewer 백업 계정으로 RPC `record_backup()`을 호출한다. 이 함수는 활성 멤버 누구나 부를 수 있지만 `app_meta.last_backup_at`을 현재 시각으로 바꾸는 일만 한다. 앱 운영 화면에 마지막 백업 시각을 보여 주고 3일 넘으면 경고한다.

### 11.5 복구

- **일상 실수**: 앱 안에서 해결 (이전 리비전 내용을 새로 저장, 소프트 삭제 복원).
- **프로젝트 전체 복구** (새 Free 프로젝트):
  1. 새 프로젝트 생성(서울), Auth 설정(이메일 인증 끔, 비밀번호 정책).
  2. `supabase link` → `supabase db push` (마이그레이션으로 스키마·RLS·트리거·버킷·함수 생성).
  3. `psql`(pooler)로 `set session_replication_role = replica;` 후 auth 데이터 → public 데이터 순서로 적용, 시퀀스 값 재설정, `session_replication_role` 원복. (불변·동결 트리거가 복구 INSERT를 막지 않게 하기 위함)
  4. `scripts/restore-storage.mjs`로 manifest 기준 첨부를 같은 경로에 업로드(복구 전용 관리자 계정) 후 해시 대조.
  5. Edge Function 배포.
  6. 새 URL·publishable 키로 앱 재빌드·배포, 팀원 재로그인 (기존 비밀번호).
  - 계정 데이터 복구가 실패하면 대안: 팀원 재가입 → 관리자가 이메일 기준으로 옛 uuid와 새 uuid를 매핑하는 복구 스크립트 실행.
- **복구 리허설**: 1차 완료 전에 한 번, 이후 분기마다 로컬(`supabase start`)에 최신 백업을 복구해 확인한다. 확인 항목: 기존 계정 로그인, 가입 트리거 동작, 과거 완료 빌드의 고정 리비전 본문·첨부 해시 일치, Storage 정책, 이력 건수.

---

## 12. 개발·배포

### 12.1 로컬 개발

필요: Node 22+, Rust(stable), Docker Desktop, WebView2(Windows 기본 포함).

```
npm install
npx supabase start        # 로컬 Postgres·Auth·Storage·Studio
npx supabase db reset     # 마이그레이션 + seed.sql
copy app\.env.example app\.env.local   # supabase start가 출력한 로컬 URL·publishable 키
npm run tauri dev
```

### 12.2 마이그레이션 (supabase CLI)

- 스키마 변경은 `supabase/migrations/*.sql`로만 한다. 운영 대시보드에서 테이블을 손으로 고치지 않는다.
- `npx supabase migration new <이름>` → SQL → `db reset` → `test db`.
- 대시보드에서 실수로 고쳤다면 `supabase db diff --linked`로 마이그레이션에 옮긴다.
- 운영 반영: 백업 실행 → `supabase db push` (Session Pooler). CLI 버전은 `devDependencies`로 고정.
- 타입: `supabase gen types typescript --local > app/src/db.types.ts`.

### 12.3 설치 파일 배포 [확정: Windows NSIS]

- `npm run tauri build` → `PlanningTool_<버전>_x64-setup.exe` (NSIS, 사용자 단위 설치, 관리자 권한 불필요). 설치 시 `planningtool://` 스킴이 등록된다.
- 빌드 후 `check-secrets.mjs`로 설치 파일·번들 검사.
- 사내 공유 폴더 `\\…\PlanningTool\releases\`에 **버전이 붙은 파일명**으로 올리고, 이전 설치 파일도 보관한다 (문제 시 이전 버전으로 복귀).
- 팀원은 설치 파일을 실행해 덮어 설치한다 (1차 수동 업데이트). 로컬 초안·세션은 유지된다.
- 코드 서명이 없으면 Windows SmartScreen이 "알 수 없는 게시자" 경고를 띄운다. 1차는 README에 "추가 정보 → 실행" 안내 [확정: 16장 D5].

### 12.4 버전 호환 (구버전 앱 대응)

- `app_meta.min_app_version`: 앱 시작 시와 쓰기 전에 비교. 낮으면 **"새 버전이 필요합니다 — 설치 파일 위치: (download_note)"** 화면을 띄우고 쓰기를 막는다 (읽기는 허용).
- DB 변경은 **하위 호환 순서**로 한다:
  1. 추가만 하는 마이그레이션 배포 (새 열은 NULL 허용·기본값, 새 RPC 인자는 `DEFAULT`, 옛 RPC 유지).
  2. 새 앱 배포.
  3. 팀원 업데이트 확인 후 `min_app_version` 올림.
  4. 그다음에 옛 RPC·열 제거.
- 앱 화면 구석에 앱 버전을 표시한다.

---

## 13. 화면

### 13.1 레이아웃

```
┌──────────────────────────────────────────────────────────────────┐
│ [팀 로고] 워크스페이스명   [ 검색 / 코드로 열기 Ctrl+K ]  [↻]  김기획(작성자)▾ │
├───────────────┬┬─────────────────────────────────────────────────┤
│ 홈            ││ Build 0.0.2 › 조사 › 조사 시스템                  │ breadcrumb
│ 변경 이력      ││ ┌ 확정 v2 · 김기획 · 2026-12-01 14:02           ┐ │
│ 미배정 (3)     ││ │ 이 빌드 기준 v2 / 최신 확정 v3 있음 [갱신]      │ │
│ 기획서 라이브러리││ └ [코드 복사 ITEM-45@v2] [이력] [비교] [편집]   ┘ │
│ ───────────── ││                                                 │
│ ▾ Build 0.0.3 ││  본문 (고정 리비전의 제목·본문·첨부)               │
│   ▾ 괴이  ↑↓  ││                                                 │
│      ● 괴이 반응 N ││                                            │
│ ▸ Build 0.0.2 ││                                                 │
│ [+ 빌드]       ││                                                 │
└───────────────┴┴─────────────────────────────────────────────────┘
```

- 사이드바: 빌드 최신순 → 카테고리 → 항목(고정 리비전 제목 + 버전 배지). 접기·펼치기·너비는 로컬 저장. 직군 색 점. 신규 `N`·수정 `U` (3일). 항목·카테고리 옆 `↑↓` 버튼과 `⋯` 메뉴(이름 변경·카테고리 이동·삭제). 다른 빌드로는 "이관"으로만.
- 인수 조건(헤더): 팀 로고(번들)와 `app_meta.workspace_name`이 항상 보인다. 모든 콘텐츠 화면에 breadcrumb.

### 13.2 공유 코드와 딥링크

| 코드 | 열리는 것 |
| --- | --- |
| `DOC-12` | 라이브러리 문서 (최신 확정본, 초안 탭) |
| `DOC-12@v3` | 문서 12의 확정 v3 — 이후 수정·확정과 무관하게 항상 v3 |
| `ITEM-45` | 빌드 문맥 항목 (현재 고정 버전) |
| `ITEM-45@v2` | 항목 45를 **공유한 시점의 고정 버전** v2. 이후 repin돼도 v2를 보여 주고 "현재 이 항목은 v3 고정" 안내 |
| `BUILD-0.0.3` | 빌드 상세 |

- [코드 복사] 버튼은 `[기획툴] 조사 시스템 기획 v2 — ITEM-45@v2  planningtool://open/ITEM-45@v2` 형식의 텍스트를 복사한다. 메신저에서 딥링크가 클릭되지 않아도 코드를 앱의 `Ctrl+K`에 붙여 넣으면 열린다.
- 딥링크는 앱이 꺼져 있을 때(실행 인자)와 켜져 있을 때(single-instance 전달) 모두 처리한다. 로그인 전이면 로그인 후 이어서 연다. 열 때마다 서버에서 권한과 문서·리비전 관계를 확인한다.
- 딥링크는 콘텐츠 열기 전용이다. 인증 토큰·코드를 딥링크로 받지 않는다.

### 13.3 화면 목록

| 화면 | 경로(해시) | 내용 |
| --- | --- | --- |
| 로그인 | #/login | 이메일·비밀번호. "비밀번호를 잊었으면 관리자에게 요청" 안내 |
| 가입 | #/signup | 이메일·비밀번호·표시 이름·직군·가입 코드 |
| 승인 대기 / 비활성 | #/pending, #/disabled | |
| 비밀번호 변경 강제 | #/change-password | |
| 서버 정지·오프라인·업데이트 필요 | 오버레이 | 11.3, 12.4 |
| 홈 | #/ | 현재 개발 빌드, 다음 예정 빌드, 최근 변경 20건, 미배정 수, (관리자) 승인 대기·백업 경고·용량 |
| 빌드 관리 | #/builds | 표, 생성, 상태 전환 |
| 빌드 상세 | #/builds/:id | 카테고리별 항목 표, 직군 필터, 이관, 완료(미완료 처리 안내), 이 빌드 이력, 완료 스냅샷 |
| 카테고리 상세 | #/builds/:id/categories/:cid | |
| 반영 항목 | #/items/:id(@vN) | 고정 리비전, 범위, 이관 사슬, 갱신 |
| 라이브러리 | #/docs | 계층, 필터, 새 기획서 |
| 기획서 | #/docs/:id(@vN) | 열람(확정본/초안 탭), 문서 정보, 이 문서를 쓰는 빌드, 첨부 |
| 기획서 편집 | #/docs/:id/edit | 마크다운 + 미리보기, 이미지 붙여넣기(자동 리사이즈), 저장 메모, 확정 |
| 리비전·비교 | #/docs/:id/revisions, #/docs/:id/diff | |
| 변경 이력 | #/history | |
| 미배정 | #/unassigned | 6.6절 네 목록 |
| 사용자 관리 | #/admin/users | 승인 대기(이메일), 역할·직군·상태, 비밀번호 재설정, 가입 코드 |
| 운영 | #/admin/ops | 워크스페이스명, 최소 앱 버전, 용량, 마지막 백업 |
| 내 정보 | #/me | 표시 이름, 비밀번호 |

### 13.4 주요 흐름

- **A. 기획 → 빌드 반영**: 작성 → 저장 → 확정 v1(사유) → 빌드 0.0.3 "항목 추가" → v1 자동 고정 → 개발·아트가 사이드바에서 v1 열람.
- **B. 개발 중 수정**: 원본 v2 확정 → 0.0.3 항목에 "최신 v2 있음" → 기획자가 [갱신](사유) → 팀원이 diff로 v1↔v2 확인. 완료된 0.0.2는 v1 그대로.
- **C. 마감·이관**: 0.0.2 완료 시도 → 미완료 2건이라 거부 → 이관(사유) 또는 제외(사유) → 완료, 스냅샷 기록.
- **D. 완료 빌드 정정**: 관리자가 0.0.2 되돌림(사유) → 관리자가 수정 → 재완료. 이력에 되돌림·수정·재완료와 두 번의 스냅샷.
- **E. 신규 팀원**: 설치 → 가입(가입 코드) → 승인 대기 → 관리자가 본인 확인 후 승인.
- **F. 비밀번호 분실**: 팀원이 관리자에게 요청 → 관리자 재설정 → 임시 비밀번호 직접 전달 → 첫 로그인 시 변경.

---

## 14. 테스트 계획

### 14.1 DB (pgTAP)

| 영역 | 테스트 |
| --- | --- |
| 권한 기본값 | `public`·`app`의 모든 함수에 대해 anon/authenticated의 EXECUTE가 허용 목록과 정확히 일치. 도메인 테이블에 INSERT/UPDATE/DELETE/TRUNCATE 권한 없음 |
| RLS 6상태 | anon·pending·disabled: 모든 뷰·테이블 0행, 읽기 RPC 빈 결과/거부 / viewer: 읽기 O(초안 포함), 쓰기 RPC 전부 거부 / editor: 관리자 RPC·완료 이력 빌드 쓰기 거부 / admin: 전부 |
| profiles | 일반 멤버가 email을 못 읽음, pending 행을 못 읽음, disabled의 `update_my_profile` 거부 |
| 인증 | 가입 트리거가 pending/viewer 생성, 이상한 메타데이터에도 가입 성공, 가입 코드 불일치 거부, `bootstrap_admin`은 authenticated 실행 불가·관리자 존재 시 거부, `approve_user`는 pending만, 마지막 관리자 보호 |
| 버전 고정 | 원본 저장·확정 후에도 기존 핀의 제목·본문·첨부 목록 불변. 확정 리비전 UPDATE/DELETE를 postgres 권한에서도 거부. 확정 4열 부분 채우기 거부. 다른 문서·미확정 리비전 핀 거부 |
| 확정 | 최신 아닌 리비전 거부, 사유 없음 거부, 등록되지 않은 `att:` 참조 거부, v1→v2 연속 |
| 배정 | `assign_document`는 이미 연결된 항목에 409. `repin_item`의 `expected_revision_id` 불일치 409. `done` 상태는 핀 없으면 거부. `assign_item_to_build`가 id·핀 유지 |
| 이관 | 원본 `carried_over`로 남음, 새 항목 `carried_from_item_id`, 카테고리 자동 생성, 같은 항목 두 번 이관 거부, 완료 빌드에서·으로 이관 거부, 연쇄 사슬 |
| 빌드 생명주기 | 미완료 있으면 완료 거부, 완료 빌드의 항목·카테고리 INSERT/UPDATE/DELETE 전부 거부, 되돌림은 관리자만·사유 필수, 한 번 완료된 빌드는 active여도 editor 쓰기 거부, 완료 스냅샷 기록 |
| 이력 | 쓰기 RPC 전체 목록을 돌며 이력의 동작·대상·actor·시각·사유 값을 검증. change_log UPDATE/DELETE 거부. 본문 전문 미포함 |
| Storage | viewer 업로드 거부, 잘못된 경로·삭제된 문서 경로 거부, 덮어쓰기·삭제 거부, `register_attachment`가 남의 업로드·없는 객체 거부, 크기·MIME을 서버 값으로 저장 |
| 빌드명 | 정규식 경계값(`0.0.02`, `10000.0.0` 거부), 정렬 `0.0.10 > 0.0.9`, `0.0.2-hotfix > 0.0.2` |
| 미배정 | 네 목록 정확성 |

### 14.2 동시성 (`scripts/concurrency-test.mjs`, 연결 2개)

동시 이관 두 건 / 완료 직전 항목 추가 / 저장 중 확정 / 같은 저장 요청 두 번 / 서로를 강등하는 두 관리자 / 문서 계층 A→B와 B→A 동시 변경.

### 14.3 앱 (Vitest)

`att:` → `data-att-id` → DOMPurify → DOM 대입 순서에서 스크립트·이벤트 속성 제거 확인, 충돌 대화상자 분기, 공유 코드 파서, `check-secrets` 탐지(secret 키, service_role JWT)와 오탐 없음(publishable 키).

### 14.4 설치본 수동 검증 (1차 완료 조건)

| 항목 | 확인 |
| --- | --- |
| 설치 | 새 PC 설치, 덮어쓰기 업그레이드, 이전 버전 재설치 후 동작 |
| 딥링크 | 앱 꺼짐·켜짐 상태 각각에서 `planningtool://open/ITEM-45@v2` |
| 버전 호환 | `min_app_version`을 올리면 구버전이 업데이트 안내 + 쓰기 차단 |
| 초안 보존 | 편집 중 강제 종료 → 재실행 후 복구 |
| 정지·오프라인 | 네트워크 차단 시 오프라인 안내, 프로젝트 정지 상태에서 정지 안내 |
| 계정 | 가입 → 승인, 비밀번호 재설정 → 강제 변경, 비활성화 즉시 차단(첨부 다운로드 포함) |
| 백업·복구 | 11.5 리허설 1회 |
| 비밀 검사 | 최종 설치 파일에 secret 키·service_role JWT 없음 |
| 화면 | 홈, 빌드 상세, 기획서 열람(초안 경고)·편집, diff, 이력, 미배정, 사용자 관리 스크린샷 |

### 14.5 시드 (로컬 `seed.sql`, 노션 예시)

| 빌드 | 상태 | 카테고리 → 항목 |
| --- | --- | --- |
| 0.0.1 | 완료 | 캐릭터 → 캐릭터 이동, 기본 상호작용 |
| 0.0.2 | 개발 중 | 조사 → 조사 시스템, 장비 → 장비 사용 |
| 0.0.3 | 예정 | 괴이 → 괴이 반응, 조사 → 조사 결과 기록 |
| 미배정 | — | 반영 빌드 미정 기획 2건 |

일부 기획서는 v1·v2를 만들어 "0.0.2는 v1 고정, 최신은 v2"와 이관 1건을 넣는다. 계정: 관리자 1, 기획 2(editor), 개발 1·아트 1(viewer), pending 1.

---

## 15. 리스크

| 리스크 | 대응 |
| --- | --- |
| RLS·DEFINER 실수 | 쓰기는 RPC만, 함수 권한 기본값 회수, 6상태 RLS 테스트, `supabase db lint` 보안 검사 |
| publishable 키로 외부 가입 시도 | pending은 아무것도 못 봄 + 가입 코드 + 관리자 본인 확인 |
| 이메일 미인증으로 남의 주소 가입 | 관리자 본인 확인 후 승인. 2차에 OTP 인증 |
| service 키 유출 | Edge Function에만, 빌드 산출물 검사, 유출 시 키 재발급 |
| Free 정지 | 매일 백업 = 활동, 보조 ping, 정지 안내 화면, 재개·복구 절차 |
| Free 용량 초과 | 리사이즈·형식 제한·이력 경량화·사용량 경고 |
| Supabase 장애·계정 문제 | 자체 백업 + 분기 복구 리허설 |
| 구버전 앱 | `min_app_version` + 하위 호환 마이그레이션 |
| SmartScreen 경고로 설치 혼란 | README 안내, 코드 서명은 18장 |
| WebView XSS | CSP·capabilities 최소화·DOMPurify 후 DOM 대입 |

---

## 16. 오너 결정 내역 [확정]

| 번호 | 질문 | 결정 |
| --- | --- | --- |
| Q1 | 빌드 명명 | `숫자.숫자.숫자` + 선택 접미사 (각 숫자 0~9999, 앞자리 0 금지, 접미사 소문자·숫자 1~20자) |
| Q2 | 확정 권한 | 작성자(editor) 전원. 확정 사유 필수 |
| Q3 | 카테고리 범위 | 빌드 종속 + 새 빌드 생성 시 이전 빌드 카테고리 복사 옵션 |
| Q4 | 완료 빌드 | 관리자만 사유와 함께 done → active로 되돌려 수정 후 재완료. 일반 작성자는 완료(이력) 빌드를 바꿀 수 없음. 되돌림·재완료는 사유와 함께 이력에 |
| Q5 | 열람자 초안 노출 | 보여 줌 + "확정 전 초안" 경고. 빌드 화면은 항상 고정 확정본 |
| Q6 | Supabase 플랜 | Free |
| Q7 | 클라이언트·배포 | 웹 호스팅 없음. Tauri + React 설치형 앱, Windows(NSIS)만 |
| Q8 | 이메일 인증·SMTP | 1차는 인증 없이 가입 → 관리자 승인. SMTP 미연결. 비밀번호 재설정은 관리자. 나중에 SMTP·OTP를 켤 수 있게 확장 여지 |
| Q11 | 항목 : 기획서 | 1 : 1 |
| 팀 OS | | 전원 Windows |
| D1 | 운영 담당·운영 PC | 오너 PC, 오너가 담당 (매일 백업·정지 방지·재개·마이그레이션 배포). 오너 PC가 오래 꺼질 때를 대비해 다른 PC에 3일 간격 ping 작업을 추가하는 것은 선택 |
| D2 | 설치 파일 배포 | 팀 드라이브 공유 폴더 (`PlanningTooleleases`) |
| D3 | 백업 사본 보관처·암호화 비밀번호 보관자 | 오너. 구체 위치는 README에 자리만 표시 |
| D4 | 가입 코드 | 사용. 팀 공유 가입 코드를 요구하고 관리자가 변경 |
| D5 | 코드 서명 인증서 | 1차 미구매. SmartScreen 경고 대처를 README에 안내 |
| D6 | 비밀번호 재설정 | Edge Function `admin-reset-password` (관리자 화면 버튼). 대시보드 수동은 비상용 |

## 17. 추천 기본값으로 진행하는 항목 (별도 결정 없으면 이대로)

| 번호 | 항목 | 기본값 |
| --- | --- | --- |
| Q9 | 가입 도메인 제한 | 제한 없음 (가입 코드 + 관리자 승인으로 대체) |
| Q10 | 구글 로그인 | 2차 |
| Q12 | 역할을 JWT에 넣는 Hook | 쓰지 않음 (profiles 조회로 즉시 차단) |
| Q13 | 미확정 중간 리비전 정리 | 1차 전부 보존 (수동 저장만 리비전 생성) |
| Q14 | 신규·수정 표시 | 최근 3일 |
| Q15 | 기존 문서 가져오기 | 마크다운 붙여넣기 + 이미지 붙여넣기 |
| Q16 | 리전 | 서울 |
| — | 세션 저장 위치 | Windows 자격 증명 관리자 |
| — | 자동 업데이트 | 2차 |

## 18. 오너 결정 대기

없음. v0.3의 D1~D6은 2026-12-09 오너가 확정해 16장으로 옮겼다.

--- | --- | --- |
| D1 | **운영 담당자**와 운영 PC: 매일 백업·정지 방지 작업이 도는 PC, 정지 시 재개, 마이그레이션 배포 | 상시 켜 두는 팀 PC 1대 + 담당 1명(정), 1명(부). 부 담당 PC에는 3일 간격 ping 작업 |
| D2 | **배포 담당자**와 설치 파일 공유 폴더 위치 | 운영 담당과 같은 사람. 사내 NAS 또는 팀 공유 드라이브의 `PlanningTool\releases` |
| D3 | 백업 사본 보관 위치와 암호화 비밀번호 보관자 | 사내 공유 폴더 + 오프라인 사본 1개. 비밀번호는 오너와 운영 담당 |
| D4 | 가입 코드 사용 여부 | 사용 (관리자가 화면에서 변경) |
| D5 | 코드 서명 인증서 구매 | 1차 미구매, SmartScreen 안내로 운영. 팀 밖 배포가 생기면 재검토 |
| D6 | 비밀번호 재설정 방식 | Edge Function(관리자 화면 버튼) 기본, 대시보드 수동은 비상용 |

---

## 19. 리뷰 반영 내역

리뷰: Codex 1차(v0.2, 발견 10건 + Q1–Q16), Codex 재검토(Free·설치형 전제, 5건), Antigravity(차단 9 · 중요 6 · 사소 3).

### 19.1 반영한 지적

| 지적 | 출처 | 반영 위치 |
| --- | --- | --- |
| 완료 빌드 되돌림 시 기준 변경 위험, 동결 범위 불명확 | Codex1 #1, AG #7·#12 | 6.4 전면 동결 트리거, 한 번 완료된 빌드는 관리자만, 완료 스냅샷, 강제 완료 제거, done 항목 핀 필수 |
| 미배정 항목을 빌드에 넣는 RPC 없음 | Codex1 #2, AG #7 | 6.6 `assign_item_to_build`·`unassign_item_from_build` |
| `category_id`·`build_id` 일치 | Codex1 #2, AG #12 | 4.2 복합 FK + CHECK |
| 이관 대상 NULL 분기 모순 | Codex1 #2, AG #7 | 6.3 대상은 빌드만, 미배정으로 빼기는 별도 RPC |
| 중복 이관·이관 사슬 불일치 | Codex1 #5, AG #7 | `carried_from_item_id` UNIQUE, 반대 방향은 조회 |
| 읽기 RPC 권한 모드, app 함수 PUBLIC 실행권한 | Codex1 #3, AG #4 | 3.4, 7.2, 9.1 (읽기는 INVOKER, 기본 권한 회수) |
| 테이블 잔여 권한(TRUNCATE 등) | Codex1 #3 | 3.4, 7.2 |
| `bootstrap_admin`을 Auth 원본과 매칭, postgres만 | Codex1 #3·#6, AG #4 | 5.3 |
| 시드 함수 운영 배포 금지 | AG #4 | 3.4 |
| profiles email·pending 노출 | Codex1 #3, AG #14 | 4.2 이메일 사본 제거, 컬럼 권한, pending은 관리자 RPC |
| 가입 트리거 시점·입력 정제 | Codex1 #6, AG #1·#14 | 5.2 |
| `approve_user`는 pending만, 마지막 관리자 잠금 | Codex1 #6 | 5.4 |
| disabled 사용자 표시명 변경 금지 | AG #6, Codex1 #6 | 5.4, 7.1 |
| `assign_document`로 사유 우회 | AG #8, Codex1 #5 | 6.1-9 미연결 항목만 |
| `update_item`으로 `carried_over` 지정 금지 | Codex1 #5 | 6.3-4, 9.2 |
| 빌드명 정규식·정렬·IMMUTABLE·오버플로 | AG #9, Codex1 Q1 | 4.2 |
| 고정 리비전의 제목·첨부까지 고정 | Codex1 #4 | 4.2 `revision_attachments`, 4.3 뷰, 6.1-6 |
| 확정 시 `att:` 참조 검사 | Codex1 #4 | 6.1-4 |
| 확정 정보 4열 동시성 CHECK, 최신 확정 포인터 복합 FK, 확정 후 메모 동결 | AG #12, Codex1 #4 | 4.2 |
| Storage 메타 위조, 버킷 제한, 경로 검증 | AG #5, Codex1 #4 | 7.3 |
| 잠금 순서·경쟁 조건·계층 순환 | AG #13, Codex1 #5 | 6.7, 14.2 |
| force 저장 시 2차 충돌 | AG #13 | 10장 |
| 삭제 RPC 누락, 문서 삭제 일관성, 복원 권한 | AG #12 | 9.2 `delete_item`, 6.1-12, 7.1 |
| FK ON DELETE RESTRICT | AG #12 | 4.1 |
| change_log actor NULL·본문 미기록 | AG #12 | 4.2 |
| 사유 필수·선택 범위 명시 | Codex1 #9 | 6.5 |
| 헤더 로고·워크스페이스명, breadcrumb 인수 조건 | Codex1 #9, AG #18 | 2.1, 13.1, `app_meta` |
| 이메일 인증·재설정의 딥링크 의존 | AG #1, Codex2 | 1차는 이메일 없음 [확정], 2차는 OTP 코드 입력(5.6) |
| 기본 SMTP 한도 | AG #1, Codex2 | 1차 SMTP 미사용, 2차 커스텀 SMTP 전제(5.6) |
| 설치물에는 publishable 키만, 패키지 검사 | Codex2, AG #11 | 8장 |
| `check-env` 오탐, JWT payload 검사 | AG #11, Codex1 #7 | 8장 `check-secrets.mjs` |
| 세션 토큰 저장 위치 | Codex2 | 3.2 Windows 자격 증명 관리자 |
| Tauri XSS·CSP·capabilities·withGlobalTauri | AG #3 | 3.5 |
| DOMPurify 뒤 문자열 치환 금지 | AG #3 | 3.5 |
| 서명 URL 만료·비활성 후 접근 잔존 | Codex1 #7, AG #17 | 7.3 서명 URL 미사용, 세션 다운로드 + 로컬 캐시 |
| 초안·캐시 계정별 격리, 로그아웃 정리 | Codex1 #7, AG #17 | 10장, 7.3 |
| Free 정지 방지·안내 UX·재개·복구 | AG #2, Codex2 | 11.2, 11.3, 11.5 |
| IPv6 직접 연결 → Session Pooler | AG #2 | 11.1, 11.4 |
| 백업: public 데이터 + Storage 동기화, viewer 계정, 암호화, 파일 보존, 리허설 | AG #2, Codex1 #8, Codex2 | 11.4, 11.5 |
| 복구 시 트리거 충돌 | AG #2 | 11.5-3 |
| 첨부 용량 축소·리사이즈·로컬 캐시·사용량 표시 | AG #2, Codex2 | 7.3 |
| NSIS 수동 배포, 이전 설치본 보관 | AG #10, Codex2 | 12.3 |
| `min_app_version`, 하위 호환 마이그레이션 | AG #10, Codex2 | 12.4 |
| 공유 코드 + 딥링크, 리비전까지 포함한 공유 | AG #10, Codex2 | 13.2 |
| HashRouter | AG #10 | 3.2 |
| 딥링크 앱 꺼짐·켜짐 처리, 인증 경로와 분리 | Codex2 | 13.2 |
| 정지·오프라인 중 저장 실패 처리 | Codex2 | 10장 |
| Realtime·Presence 제거 | AG #15, Codex1 #10, 오너(코디네이터) 지시 | 2.2, 3.2, 10장 |
| comments·doc_reads 테이블 2차 | AG #15, Codex1 #10 | 2.2, 4.2 |
| 낙관적 잠금은 `save_document`만 | AG #15 | 10장 |
| 드래그 → 위/아래 버튼 | AG #15 | 2.1, 13.1 |
| RLS `(select …)` 패턴 | AG #17 | 3.4, 7.2 |
| 검색: 삭제 제외·초안 표시·2글자 한국어 측정 | AG #16, Codex1 #10 | 3.6, 9.1 |
| 테스트: 6상태 RLS, 이력 값 검증, 동시성, 설치본 검증 | Codex1 #3·#5·#9, Codex2 | 14장 |

### 19.2 반영하지 않았거나 다르게 반영한 지적

| 지적 | 출처 | 처리와 이유 |
| --- | --- | --- |
| 완료 빌드 영구 봉인 (되돌림 불가) | Codex1 #1, Q4 | 오너가 "관리자만 되돌림"으로 결정. 대신 관리자 전용 쓰기와 완료 시점 스냅샷으로 Codex가 지적한 위험을 막음 (6.4) |
| 운영은 Pro 플랜 | Codex1 Q6 | 오너가 Free로 결정. 11장 대책으로 보완 |
| 정적 웹 호스팅 (Cloudflare Pages 등) | Codex1 Q7 | 오너가 설치형 앱으로 결정 |
| 이메일 인증 켬 + PKCE 딥링크 콜백 | Codex2 | 1차는 이메일 인증 자체가 없음 [확정]. 2차에 켤 때도 딥링크 대신 OTP 코드 입력 (AG #1 안) |
| Q1 숫자 세 부분만 (접미사 불허) | Codex1 Q1 | 오너가 접미사 허용으로 결정. 정렬 규칙을 명시해 동률 문제 해결 |
| Presence를 private 채널 + `realtime.messages` 정책으로 유지 | Codex1 #7 | Realtime 자체를 1차에서 제거 |
| 짧은 TTL 서명 URL | Codex1 #7 | 서명 URL을 아예 쓰지 않고 세션 다운로드 + 캐시 (더 강한 방식) |
| 정지 방지용 GitHub Actions | AG #2 | 원격 저장소가 없고 외부에 접속 정보를 둬야 함. 팀 PC 작업 스케줄러로 대체 |
| Private GitHub Releases 배포 | AG #10 | 원격 저장소 없음. 사내 공유 폴더 |
| 복구 시 재가입 후 이메일로 재매핑 (기본안) | AG #2 | `auth.users`·`auth.identities`를 백업해 기존 비밀번호로 로그인하는 안을 기본으로 (Codex 권고), 재매핑은 대안으로만 |
| `carried_to_item_id` 저장 + 상태 CHECK | AG #7 | 한 방향만 저장 (Codex1 #5). 양방향 불일치 가능성 제거 |
| 세션을 WebView 저장소에 (1차) | AG #11 | Windows 자격 증명 관리자 (Codex2). 전용 명령 3개로 범위 제한 |
| 앱 런타임 키 검사 제거 | AG #11 | 동의. 런타임 검사는 두지 않고 빌드 산출물 검사만 |
| 배정·상태 변경에도 기대 버전(row_version) 비교 | Codex1 #2·#5 | 코디네이터 지시대로 낙관적 잠금은 `save_document`만. 대신 RPC 안의 잠금 순서·상태 재검사로 경쟁을 막고, repin만 `expected_revision_id` 비교 (값 하나라 비용이 작고 사유 있는 기준 변경이므로) |
| 첨부 원본 다운로드를 `Content-Disposition`으로 강제 | AG #3 | Storage 다운로드를 앱이 받아 파일로 저장하므로 같은 효과. 앱이 첨부를 직접 실행하지 않음 (3.5) |
| `documents.head_rev_id` FK | AG #16 | 반영 (4.2). 표에 적지 않은 사소 지적 |

### 19.3 리뷰어 의견이 갈린 곳

| 주제 | Codex | Antigravity | 결론 |
| --- | --- | --- | --- |
| 완료 빌드 | 영구 봉인 | 관리자가 사유와 함께 되돌림 | 오너 확정: 관리자 되돌림 + 보완 장치 |
| 인증 복귀 경로 | PKCE 딥링크 + 코드 입력 보조 | OTP 코드 입력 | 오너 확정: 1차 이메일 없음, 2차 OTP |
| 이관 사슬 저장 | 한 방향 FK | 양방향 + CHECK | 한 방향 (추천 기본값) |
| 세션 저장 | OS 자격 증명 저장소 | 1차 WebView 저장 허용 | OS 자격 증명 (추천 기본값) |
| 복구 시 계정 | auth 데이터 복구로 기존 로그인 | 재가입 + 이메일 재매핑 | auth 복구 기본, 재매핑은 대안 |
| 빌드명 접미사 | 초기엔 불허 | 허용 | 오너 확정: 허용 |

---

## 20. 구현 현황 (2026-12-09)

### 20.1 만든 것

| 영역 | 위치 | 상태 |
| --- | --- | --- |
| DB 마이그레이션 9개 | `supabase/migrations/` | 개발용 원격 프로젝트에 적용 완료 (`npm run db:push`) |
| pgTAP 10개 파일·152 단언 | `supabase/tests/` | 원격 개발 DB·오프라인(PGlite) 모두 통과. 파일마다 BEGIN…ROLLBACK |
| 동시성 테스트 5종 | `scripts/concurrency-test.mjs` | 통과. 커밋하지 않는 방식(아래 20.2) |
| Edge Function | `supabase/functions/admin-reset-password` | 코드 완성, **배포 전** (액세스 토큰 필요 — 오너 작업) |
| 앱 (React) | `app/` | 13.3절 화면 전부 |
| 데스크톱 셸 (Tauri 2) | `src-tauri/` | NSIS 설치 파일 빌드 확인, 키링 세션·딥링크·단일 인스턴스 실제 동작 확인 |
| 스크립트 | `scripts/` | 시드, 마이그레이션 배포, DB 테스트, 비밀 키 검사, 백업·복구, 화면 캡처 |

### 20.2 설계와 다르게 구현한 점

- **로컬 Supabase(Docker) 대신 개발용 원격 Free 프로젝트** (오너 결정). pgTAP은 `scripts/db-test.mjs --remote`가 pg로 직접 실행하고, Docker 없는 오프라인 확인용으로 PGlite 실행(`--lite`)을 둔다.
- **백업은 `supabase db dump` 대신 pg로 직접 읽어 JSON으로 저장**하고 AES-256-GCM으로 암호화한다 (`db dump`가 Docker를 요구). 복구는 `scripts/restore-db.mjs`(session_replication_role=replica, 한 트랜잭션)와 `scripts/restore-storage.mjs`.
- **비밀번호 재설정에 사유 필수** (마이그레이션 9): `admin_mark_password_reset(user, actor, reason)`. 승인 대기자는 거부.
- **동시성 테스트는 커밋하지 않는다**: 개발 DB에 지울 수 없는 이력이 남지 않도록 "A 실행 → B 대기 확인 → A 롤백 → B 교착 없이 종료 → B 롤백"으로 직렬화만 확인한다. 커밋 뒤 재검사 규칙은 pgTAP이 확인한다.
- **개발 시드 계정은 auth.users에 직접 만든다** (확인 메일을 보내지 않기 위해). 가입 트리거·가입 코드 검사는 그대로 탄다. 예시 데이터는 전부 실제 RPC로 만든다.
- **세션 저장**: Windows 자격 증명 하나의 크기 제한(2560바이트) 때문에 세션 JSON을 1200자 단위로 나눠 저장한다.

### 20.3 남은 일

- 개발 프로젝트의 **Authentication → Confirm email 끄기** (현재 켜져 있음 — 가입 확인 메일이 나가려다 실패한다). 오너 대시보드 작업.
- Edge Function 배포 (`npx supabase login` → `npx supabase functions deploy admin-reset-password --project-ref <ref>`).
- 운영 프로젝트 생성·배포, 백업 계정·작업 스케줄러 등록, 복구 리허설 (11장).
- 14.4절 설치본 수동 검증 (여러 PC, SmartScreen, 업데이트 덮어 설치).
