# 기획툴 2차 설계 (DESIGN-v2)

- 버전: **v2.1** (2026-12-09). v2.0에 리뷰 2건(Codex `msg_dc7adffc1390`, Antigravity `msg_329e4aae7d55`, 둘 다 "수정 후 진행")과 오너 결정을 반영했다.
- 기준: `main` 92c5a0f(1차 구현), `docs/DESIGN.md` v0.3, 1차 후속 제안 리뷰 2건(`msg_c98aceccb9a3`, `msg_cb3456c574d2`).
- 범위: 버그 수정 전부, AI 편집, "지금"·"다음" 기능 전부, 작업 관리(Jira 같은 기능), 디자인 캔버스(Figma 같은 기능), UI 리디자인.
- 표기:
  - **[결정]** 오너가 정한 것.
  - **[잠정]** 오너 확인 전 기본값.
  - **[추천]** 이 문서의 추천.
- 반영/미반영 내역은 17장에 있다.
- **0단계 작업 지시서는 13.2절이다.** 담당은 Codex다.

---

## 0. 요약

1. **버그 24건.** 절반 이상은 작업 트리에 있지만, 리뷰에서 B4·B5·B6·B12·B15의 빈 곳이 나왔다. 0단계에서 마저 고친다(3장).
2. **AI 편집.** 로컬 stdio MCP + CLI 구조이고, 전용 계정 `ai_drafter`는 마크다운 초안만 저장할 수 있다.
   - 권한은 `app.principal()` 한 곳에서 판정한다.
   - 위임자가 비활성·강제 교체 중·강등되면 AI의 읽기·쓰기가 모두 즉시 막힌다.
   - 사람 전용 쓰기는 `app.require_human()`으로 막는다(4장).
3. **하위 호환.** 기존 RPC 시그니처는 그대로 두고, 새 기능은 `*_v2` 이름으로 낸다.
   - 구버전 앱이 캔버스를 쓰려 하면 DB가 거절한다.
   - 캔버스는 `min_app_version`을 올린 뒤에 켠다(9장).
4. **작업 관리.** 별도 `issues` 테이블을 두고, 빌드를 스프린트로 쓴다.
   - 빌드 완료·삭제·이관과 항목 삭제는 DB 훅이 원자적으로 처리한다.
   - 기획서 연결은 확정 리비전만 받는다(NOT NULL).
   - 순서 키는 열 단위로 직렬화한 숫자 중간값이다(7장).
5. **캔버스.** `documents.kind = 'canvas'`로 만들고 Excalidraw를 **조건부**로 쓴다.
   - 착수 전에 PoC 게이트를 통과해야 한다: React 19, 로컬 한글 폰트, CSP, `att:` 왕복.
   - 동시 편집은 임대 토큰(세대 포함)과 `base_rev_no`를 저장 트랜잭션에서 함께 검사한다.
   - 확정본 안의 캔버스 참조는 버전이 고정되어야 한다(8장).
6. **Free 한도.** Egress 월 5GB를 넣었다.
   - 60초 폴링은 약 100B짜리 경량 RPC로 바꾼다.
   - DB·Storage는 최악값 기준 전역 예산과 차단 임계값을 둔다(12장).
7. **병렬 구현.** 0단계(Codex) → 레인 A(Codex) → 레인 B(Antigravity) 순서다. 겹치던 파일은 0단계에서 슬롯으로 나눈다(13장).
8. **UI 리디자인.** 토큰·셸·공통 컴포넌트는 0단계에서 만들고, 화면 적용은 레인별로 나눈다(16장).

---

## 1. 원칙

- 쓰기 규칙은 DB에 둔다. 모든 쓰기는 `SECURITY DEFINER` RPC로 하고, 도메인 테이블 직접 쓰기 권한은 주지 않는다.
- 리비전·이력은 불변이다. 빌드는 확정 리비전을 고정한다.
- **하위 호환**:
  - 이미 배포된 RPC의 이름·인자·의미를 바꾸지 않는다.
  - 기본 인자를 덧붙인 같은 이름의 오버로드를 만들지 않는다(PostgREST 호출이 모호해진다). 확장은 새 이름(`*_v2`)으로 낸다.
  - 기존 함수는 같은 검사 코어(`app.*_core`)에 위임하는 껍데기로 남긴다.
  - 뷰는 열을 **끝에 추가만** 한다.
- 권한 판정은 `app.principal()` 한 곳에서 한다. RLS, Storage, RPC가 모두 같은 함수를 쓴다(4.3).
- Free 한도(DB 500MB, Storage 1GB, Egress 월 5GB, Edge Function 월 50만 회)는 **최악값**으로 계산한다. 상한과 차단 임계값은 DB가 강제한다(12장).
- 비밀은 설치 파일·설정 파일·저장소·명령줄 인자·로그에 두지 않는다.
- Realtime은 쓰지 않는다. 60초 경량 폴링과 [↻] 버튼을 유지한다.

---

## 2. 0단계 구현 및 검증 상태 (2026-12-09)

- 작업 트리: `feature/v2-ai-and-features`, 기반 `92c5a0f`. 오너가 작업 트리를 검토하고 0단계를 합친 `main`에서 레인 A와 B를 분기한다.
- 개발 DB에 `20261209000010`, `20261210000001`, `20261210000002` 적용 완료.
- B4는 시작·Auth 변경·완료/실패로 분리했다. 구버전 재설정 RPC는 `PT426`을 반환한다. Edge 재배포는 오너가 실행한다.
- 공통 권한과 문서 버전 호환, 댓글 RPC, 후속 훅을 추가했다. 캔버스 토글 기본값은 꺼짐이다.
- 오프라인 캐시와 경량 폴링, 밝고 어두운 셸, 홈과 기획서 생성 틀을 연결했다. 레인 화면과 데이터는 13.3절의 슬롯에 붙인다.

| 완료 조건 | 확인 결과 |
| --- | --- |
| PGlite / 개발 DB pgTAP | 각각 16개 파일, 249개 단언 통과 |
| Vitest, TypeScript, Rust | Vitest 13개 파일·111개 통과, TypeScript 오류 0, Rust 4개 통과 |
| 비밀 검사와 빌드 | `check-secrets` 통과, 프로젝트별 CSP로 NSIS 빌드·번들 비밀 검사 통과 |
| v1 호환과 RPC 이름 | `14_compat_v1` 12개 통과, 원격 PostgREST 조회·동일 내용 저장·확정 충돌 검증, v1 캔버스 저장 `PT426`, public RPC 이름 중복 0 |
| UI | `docs/screenshots/v2/`에 밝은·어두운 홈과 계층 패널. 1차 스크린샷과 대조하고 로컬 예시 데이터로 로그인·빌드 탐색·문서 만들기 대화상자를 확인했다 |
| 사용량 | 용량 시드와 실측은 12.3절 참고 |

**배포 의존 검증** — 오너가 `npx supabase functions deploy admin-reset-password --project-ref <개발-project-ref>`를 실행한 뒤 `node scripts/reset-flow-test.mjs`로 실제 Auth를 검증한다. 배포 확인 요청에 구형 함수가 `PT426`을 반환했다. 현재 실행 계정에서 백업 암호 조회는 자격 증명 미등록으로 실패했다. 로컬 v1 백업 이행과 실패 시 원본 보존을 검증했다. 오너가 예약 실행 계정에 암호를 등록한 뒤 원격 백업·복구 훈련을 진행한다. 설치판 직접 실행 검증도 남아 있다. 오너가 개발 Auth 최소 비밀번호를 10자로 설정했다.

---

## 3. 버그 수정

### 3.1 목록

| ID | 심각도 | 내용 | 수정 방법 | 상태 |
| --- | --- | --- | --- | --- |
| B1 | 치명 | `move_category`가 `app.log` 인자 누락으로 항상 실패 | null 인자 보강 + pgTAP | 완료 |
| B2 | 높음 | 소프트 삭제 문서의 첨부 복구 불가 | 등록된 경로의 재업로드는 **관리자만**(복구 스크립트는 관리자 계정). 복구 후 `verify_restored_attachment(path)`로 크기·MIME을 `attachments` 행과 비교하고, 다르면 객체를 지우고 보고한다. editor는 기존대로 삭제 안 된 문서의 새 경로만 올린다 | 부분 |
| B3 | 높음 | 백업 첨부·목록 평문, 부분 백업 성공 처리, 테이블 목록 고정 | 3.3 | 남음 |
| B4 | 높음 | 임시 비밀번호 재설정의 서버 검증·원자성·동시성 | 3.2 | **재설계** |
| B5 | 높음 | 보고 있지 않은 최신 초안이 확정됨 | 완료분: `publishTarget`. 남은 것: ① `DocPage` 문서 id가 바뀌면 탭을 `published`로 초기화 ② `DocEditPage`의 저장 후 확정 경로도 같은 `PublishConfirm`(AI 경고 포함)을 씀 ③ 확정 대화상자가 열린 사이 다른 저장이 생기면 서버 409 → 화면 갱신(회귀 테스트) | 부분 |
| B6 | 중간 | 옛 ITEM 링크가 다른 문서를 엶 | 완료분: `ITEM-45@DOC-12@v2`. 남은 것: ① 최근 200건 이력 대신 서버 RPC `item_doc_history(item_id)`(전체 이력 EXISTS)로 옛 연결 문서 후보를 받고, 여럿이면 고르게 한다 ② 현재 연결이 해제돼도 공유본 출처를 표시(`i.document_id \|\| sharedVer` 분기) ③ `REF_SOURCE`를 `(?:(?:@DOC-[1-9]\d{0,17})?@v[1-9]\d{0,8})?`로 바꿔 파서와 일치 ④ 교체·해제·200건 초과·없는 버전 화면 테스트 | 부분 |
| B7 | 중간 | 가입 코드 `required` | 제거, 서버 검사 | 완료 |
| B8 | 중간 | 본문 링크 문제 | 허용 목록·앱 안 이동·주소 복사 | 완료 |
| B9 | 중간 | 편집기 무한 로딩·삭제 문서 편집 | `editorGate` | 완료 |
| B10 | 중간 | DB 연결 TLS 검증 끔, DB URL과 백업 암호 공존 | 3.4 | 남음 |
| B11 | 중간 | CSP 와일드카드 | 3.5 | 남음 |
| B12 | 중간 | 구버전 앱 관리자 쓰기 | 완료분: `permissions()`. 남은 것: `AdminUsersPage`·`AdminOpsPage`·`HomePage`에서 **열람은 `isAdminRole`, 변경 버튼은 `isAdmin`** | 부분 |
| B13 | 중간 | 버전 문자열 비교 | `hasNewerVersion` | 완료 |
| B14 | 낮음 | 딥링크 유실·리스너 누적 | 큐 + 해제 | 완료 |
| B15 | 낮음 | 오프라인/정지 구분 | 완료분: 띠 문구. 남은 것: 띠 조건 `!online \|\| offlineSince !== null`. 캐시 연결은 6.6 | 부분 |
| B16 | 낮음 | 로그아웃 시 미저장 초안 | 확인 대화상자 | 완료 |
| B17 | 낮음 | 첨부 로딩 취소 가드 | 취소 플래그 + URL 해제 | 완료 |
| B18 | 낮음 | 비밀번호 최소 길이 | 앱 10자. Auth 설정은 **오너 작업**(15장). 기존 8자 계정 로그인 호환 확인 | 앱 완료 |
| B19 | 낮음 | 백업 경고 7일 → 3일 | 홈 경고와 `AdminOpsPage:48` 안내 둘 다 | 남음 |
| B20 | 낮음 | `DESIGN.md` 18장 표 조각 | 삭제 | 남음 |
| B21 | 높음 | Confirm email, 재설정 함수 배포 | 오너 처리 완료. 3.2에 맞춰 **재배포** 필요 | 재배포 남음 |
| B22 | — | `tsc` 오류 3건 | 2.2 | 남음 |
| B23 | 사소 | `plainPaste` 초기화 안 됨, 미리보기에 CSV 버튼 | `onPaste`에서 읽은 뒤 초기화, 미리보기 `tableTools={false}` | 남음 |
| B24 | 사소 | 표 비교 첫 열 중복 키 덮어쓰기, 칸 500자 잘림 미표시 | 중복 키는 `키#2` 보조 키 + 경고. `truncated`에 칸 잘림 포함 | 남음 |

- 완료 집계에서 B3·B10·B11·B19·B20·B22~B24는 따로 센다.
- 모든 수정은 재현 테스트를 먼저 만든다.

### 3.2 B4 임시 비밀번호 재설정 (재설계)

문제(리뷰):
- Auth 변경과 DB 기록 사이에서 실패하면 비밀번호만 바뀌고 차단·감사가 없다.
- 동시 요청이 서로의 해시를 기록할 수 있다.
- 구형 Edge(기록 → 변경)와 새 DB를 섞으면 발급 전 해시를 저장한다.
- 스냅샷 없는 기존 사용자와 복원본은 검증 없이 해제된다.
- `app.is_admin()`이 강제 교체 중인 관리자를 인정한다.

```
app.password_resets(id uuid pk, user_id, state 'pending'|'applied'|'failed'|'done',
                    requested_by, reason, hash_before text, temp_hash text,
                    created_at, applied_at, done_at)
  부분 유니크: (user_id) where state in ('pending','applied')   -- 대상별 진행 중 1건
```

1. **시작** `admin_begin_password_reset(p_actor, p_target, p_reason) returns uuid`(service_role 전용):
   - `app.is_admin(p_actor)`를 확인한다. `is_admin`은 이제 `status='active' and not must_change_password`를 요구한다.
   - 대상 프로필을 `FOR UPDATE`로 잠근다. 같은 대상에 `pending`이 있으면 `PT409`다.
   - `must_change_password = true`로 접근을 즉시 막는다.
   - 현재 `auth.users.encrypted_password`를 `hash_before`에 넣고, 행을 `pending`으로 만든다.
   - 이력 `reset_password`에 `data.stage='begin'`을 남긴다.
   - 관리자당 하루 20회까지다.
2. **Auth 변경**(Edge): `auth.admin.updateUserById(target, {password: temp})`.
3. **완료** `admin_complete_password_reset(p_reset_id)`(멱등):
   - 현재 해시가 `hash_before`와 다르면 그것을 `temp_hash`에 넣고 `applied`로 바꾼다. 이력을 남긴다.
   - 같으면 `PT409`다. 이미 `applied`이면 같은 결과를 돌려준다.
4. **실패** `admin_fail_password_reset(p_reset_id, p_error)`:
   - 상태를 `failed`로 하고, `must_change_password`는 **true로 유지**한다.
   - 대상자는 원래 비밀번호로 로그인한 뒤 새 비밀번호로 바꿔야 풀린다.
5. **해제** `clear_must_change_password()`(본인):
   - `pending`: `PT409`("재설정 진행 중, 관리자에게 문의"). 관리자가 다시 재설정하면 새 `begin`이 옛 `pending`을 `failed`로 닫는다.
   - `applied`: 현재 해시가 `temp_hash`, `hash_before` 둘 다와 달라야 한다.
   - `failed`: 현재 해시가 `hash_before`와 달라야 한다.
   - 통과하면 `done`으로 하고 플래그를 내린다.
6. **기존 데이터 정규화**:
   - 마이그레이션은 재설정 행이 없는 `must_change_password = true` 사용자에게 `applied` 행을 만든다(`temp_hash = hash_before = 현재 해시`).
   - `restore-db.mjs`도 복원 끝에 `app.normalize_password_resets()`를 부른다.
7. **구형 Edge 차단**: 1차 RPC `admin_mark_password_reset`는 `PT426`("재설정 함수를 재배포하세요")만 낸다.
   - 배포 순서는 마이그레이션 → 즉시 Edge 재배포다. 그 사이 재설정은 거절될 뿐 잘못 기록되지 않는다.
8. Edge의 관리자 판정은 `admin_begin_password_reset` 한 곳에서만 한다.
9. 테스트:
   - pgTAP: 시작·완료·실패·멱등, 동시 시작 거절, 강제 교체 중 관리자 거절, pending 중 해제 거절, 정규화, 구형 RPC 거절.
   - Vitest(handler): 단계별 실패 주입. Auth 실패 시 fail을 부르는지, complete 실패 시 임시 비밀번호 없이 500을 내는지.
   - **원격 통합**(오너 승인 후 dev): 실제 Auth 교체 → 로그인 → 해제(`scripts/reset-flow-test.mjs`).

### 3.3 B3 백업

- **암호화**:
  - 백업마다 scrypt로 **마스터 키를 한 번** 만들고, 파일 키는 HKDF(info = 상대 경로)로 뽑는다.
  - AES-256-GCM이고 연관 데이터는 상대 경로다.
  - 대상은 DB JSON, 첨부, manifest 전부다.
- **원자적 게시**:
  - `backup-<ts>.partial/`에 쓴다.
  - 필수 산출물을 검사한다(DB 덤프, manifest, 첨부 수 = manifest 수).
  - 검사가 통과하면 최종 이름으로 바꾸고, 그 다음 `record_backup_v2('full')`을 부른다.
- **부분 백업**: `BACKUP_USER`가 없으면 실패한다. `--db-only`는 이름에 `-dbonly`를 붙이고 `record_backup_v2('db_only')`를 부른다. 홈 경고는 `full`만 센다.
- **테이블 목록**: `scripts/backup-tables.mjs` 고정 배열을 유지한다.
  - 0단계 테스트가 실제 `public` 베이스 테이블 + `app.password_resets`와 일치하는지 검사한다(FK 의존순).
  - 배열은 0단계 / 레인 A / 레인 B 세 구역으로 나눈다.
  - `restore-db.mjs`는 열 타입을 조회해 `text[]`(`labels`)를 배열로 넣는다.
- **변경이 없으면 덤프 생략**: `last_change_id`가 지난 백업과 같으면 DB 덤프를 건너뛰고 manifest만 갱신한다(Egress 절감, 12.2).
- **이행**: `npm run backup:migrate`가 기존 평문 미러를 암호화하고, 검증한 뒤 평문을 지운다. 복구는 v1(평문)도 읽는다.
- 복구 훈련(오너 승인, dev): 이전 계정 로그인, 고정본 첨부, 캔버스 이미지 확인.

### 3.4 B10 DB 연결 TLS·비밀

- `scripts/lib/pg.mjs` 하나로 모든 원격 연결을 통일한다. 대상은 `backup`, `restore-db`, `db-test --remote`, `seed-dev`, `screenshots`, `concurrency-test`다.
  - 기본값은 `rejectUnauthorized: true`다.
  - `SUPABASE_DB_CA`(대시보드 Database → SSL에서 받은 인증서)가 있으면 그 CA로 검증한다.
  - 접속 문자열의 SSL 매개변수(`sslmode` 등)는 제거해서 CA 설정을 덮어쓰지 못하게 한다.
  - Pooler CA 오류가 나면 인증서 받는 방법을 안내하고 끝낸다. 검증 끄기 옵션은 없다.
- 백업 암호는 Windows 자격 증명 관리자(`planningtool-backup`)를 먼저 읽는다.
  - 예약 작업 실행 계정에서 조회되는지 `npm run backup -- --check-secret`으로 확인한다.
  - README에 등록 방법을 적는다.

### 3.5 B11 CSP

- `src-tauri/tauri.conf.json` 기본 CSP에서 `*.supabase.co`와 `wss://`를 **지운다**. 기본값은 `connect-src 'self' ipc: http://ipc.localhost`로, 실패하면 닫힌 상태가 되게 한다.
- `scripts/gen-csp.mjs`가 `VITE_SUPABASE_URL`에서 정확한 `https://<ref>.supabase.co`를 뽑아 `tauri build --config`로 주입한다.
  - `beforeBuildCommand`에서 **강제 실행**하고, URL이 없으면 빌드가 실패한다.
  - IPC 항목을 보존하고, 글꼴은 `font-src 'self'`로 둔다.
- 테스트는 생성 함수 단위 테스트와 NSIS 설치판 수동 확인(Auth·Storage·오프라인·캔버스)이다.

---

## 4. AI 편집

> **0.5.0 변경**: 이 장의 `tools/ai-bridge`는 삭제되고 `cli/`의 AI용 CLI·MCP(`pt`)로 대체됐다. 현재 설계는 [DESIGN-ai-cli](DESIGN-ai-cli.md)를 따른다. 아래는 0.2–0.4의 기록으로 남긴다.

### 4.1 구조 [결정]

```
Claude Code / Codex ──stdio──> planningtool-mcp (tools/ai-bridge/mcp.mjs)
사람/스크립트 ──────────────> planningtool-ai CLI (tools/ai-bridge/cli.mjs)
                                   └─ core.mjs (supabase-js, 공개 키 + AI 계정 JWT)
                                   └─ keyring (Windows 자격 증명 관리자)
```

- **키·설정**:
  - 공개 키와 AI 계정 JWT만 쓴다. service 키와 DB URL은 쓰지 않는다.
  - `check-secrets`에 `tools/ai-bridge/**` 정적 검사를 더한다. `service_role`, `SUPABASE_DB_URL`, `sb_secret_`가 나오면 실패한다.
  - 설정 `%APPDATA%\PlanningTool\ai-bridge.json`에는 URL과 공개 키만 둔다. `login` 때 **https URL만** 받아 고정하고, 다른 URL이 오면 거절한다.
- **키링**:
  - 이름 공간은 `planningtool-ai/<project-host>/<user-id>`다.
  - 리프레시 토큰은 **1,000자 단위**로 나눠 저장한다(UTF-16LE 2,000B, 한도 2,560B).
  - 접근 토큰은 메모리에만 둔다.
- **갱신 잠금**: 리프레시 토큰은 1회용(회전)이라, MCP와 CLI가 동시에 갱신하면 세션이 폐기된다. 그래서 아래 순서를 지킨다.
  - `%APPDATA%\PlanningTool\ai-bridge.lock` 배타 생성(30초 만료)으로 잠근다.
  - 키링에서 최신 토큰을 다시 읽고, 갱신한다.
  - 새 토큰을 임시 항목에 쓴 뒤 원래 항목과 바꾼다.
  - 시작할 때 임시 항목이 남아 있으면 유효한 쪽을 남긴다.
- **비밀 노출 금지**:
  - 비밀번호는 대화형 입력만 받는다(`--password` 옵션 없음).
  - 비밀번호·토큰은 argv, stderr, 도구 응답, 로그에 나오지 않는다(테스트로 검사).
- 브리지는 `role`이 `ai_drafter`가 아닌 계정을 거부한다.
- **한계(README 명시)**:
  - 같은 Windows 사용자로 도는 셸은 그 사용자의 다른 자격 증명에도 접근할 수 있다.
  - 엄격한 격리가 필요하면 AI 에이전트를 **별도 Windows 사용자**나 샌드박스에서 돌린다.

### 4.2 AI 계정 [결정]

- 가입 코드 + 관리자 승인으로 만든다. 승인 때 역할 `ai_drafter`와 위임자를 지정한다.
- `profiles.delegate_of uuid references profiles(id)`:
  - CHECK `(role = 'ai_drafter') = (delegate_of is not null)`.
  - 트리거: 위임자는 본인이 아니고 `ai_drafter`도 아니며, 승인 시점에 `active`인 `admin`/`editor`여야 한다.
- **계정 종류는 바꿀 수 없다**:
  - `profiles.is_ai boolean`은 승인 때 정하고 이후 변경할 수 없다.
  - `set_user_role`은 AI ↔ 사람 전환을 거부한다. 그래서 브리지 JWT가 승격될 수 없다.
- 위임자 변경은 `set_ai_delegate(ai_user, delegate, reason)`(관리자)으로 하고 이력을 남긴다.
- 표시:
  - 이름에 `[AI]`를 강제하지 않는다. `role`로 UI가 AI 배지를 단다.
  - 리비전 작성자 옆에 "위임: ○○"을 표시한다.
- 승인·위임·전환 거부는 **0단계**에서 구현한다(`approve_user_v2`, `set_user_role` 강화).

### 4.3 권한 판정 [결정]

```sql
-- 0단계. 결과가 없으면 비회원과 같다.
app.principal() returns table(uid uuid, role text, is_ai boolean, delegate uuid)
  -- 사람: status='active' and not must_change_password
  -- AI:   위 조건 + 위임자도 status='active' and not must_change_password and role in ('admin','editor')
app.my_role()   = principal의 role            -- AI는 'ai_drafter'
app.is_member() = principal이 있음             -- 모든 RLS 읽기·Storage 읽기
app.actor()     = principal의 uid, 없으면 PT403
app.is_admin(p) = active and not must_change_password and role='admin' (사람만)
app.require_role(min)  -- ai_drafter는 항상 PT403
app.require_human()    -- ai_drafter면 PT403
app.require_writer()   -- editor 이상 사람, 또는 위 조건의 AI. 문서(마크다운) 생성·저장 v2만
```

| 동작 | ai_drafter |
| --- | --- |
| 읽기: 테이블 직접 SELECT(RLS), 뷰, 읽기 RPC, Storage 다운로드 | 허용(멤버와 같음) **[결정 Q1]**. 위임자 조건이 깨지면 `is_member()`가 거짓이 되어 즉시 전부 거부 |
| `create_document_v2`/`save_document_v2`(마크다운) | 허용. 사유 필수, 상한 |
| 위 RPC의 캔버스(`kind='canvas'`), 1차 `create_document`/`save_document` | 거부(`PT403`) |
| 확정, 재고정, 삭제, 복원, 빌드·카테고리·항목·이슈 쓰기, 사용자·앱 설정 | 거부 |
| `update_my_profile`, `record_backup*`, 댓글, 열람 확인, 알림 읽음, 편집 임대 | 거부(`require_human`) |
| Storage 업로드 | 거부(INSERT 정책이 사람 editor 이상) |

- 1차 `update_my_profile`과 `record_backup`은 지금 `app.actor()`만 부르므로, 0단계에서 `require_human()`을 더한다.
- **직접 읽기 우회를 막는 방법**:
  - 모든 RLS 읽기 정책과 Storage 읽기 정책이 `app.is_member()`를 쓰므로 판정이 한 곳에 모인다.
  - 0단계 pgTAP이 AI 계정으로 모든 테이블·뷰·Storage 객체를 직접 읽는다. 위임자를 비활성·강제 교체·강등시키면 0행 또는 거부가 나와야 한다.
- `01_permissions.test.sql`에 **authenticated가 실행할 수 있는 `public` 함수의 정확한 시그니처 허용 목록**을 새로 둔다. 역할별 실제 결과는 `06_rls_roles`와 각 레인 매트릭스 파일이 검사한다.

### 4.4 AI 저장 규칙

- 사유는 2자 이상이다.
- **요청 ID**:
  - `doc_revisions.request_id uuid`에 부분 유니크 `(created_by, request_id) where request_id is not null`을 둔다.
  - `documents.create_request_id`에도 같은 방식의 유니크를 둔다.
  - 재시도는 **중복 조회를 base·상한 검사보다 먼저** 해서 앞 결과를 돌려준다.
  - 같은 ID인데 내용 해시가 다르면 `PT409`다.
  - 브리지는 재시도하는 동안 같은 ID를 쓴다.
- **상한**(기능을 켜기 전에 동작해야 한다):
  - 집계는 계정별 `pg_advisory_xact_lock(hashtext('ai_quota:'||uid))`로 직렬화한다.
  - 시간당 30회, 하루 60회, 하루 합계 10MiB까지다.
  - AI 리비전 본문은 256KiB 이하다(사람은 1MB).
  - 집계 기준은 `change_log`의 `action in ('create','save_revision') and data->>'by_ai'='true'`다. **새 액션 `ai_save`는 만들지 않는다.**
  - 인덱스는 `change_log(actor_id, at)`다.
- **DB 예산**:
  - `app.db_size_cache(id=1, bytes, measured_at)`를 둔다. 10분이 지났으면 다시 잰다.
  - 임계값은 12.3 표를 따른다.
- **기록**:
  - `doc_revisions.ai_delegator`를 둔다.
  - 1차 불변 트리거(`00002:156`)의 보호 열 목록에 `ai_delegator`, `request_id`, `search_text`를 명시한다.
  - `change_log.data`에 `{"by_ai": true, "delegator": …, "request_id": …}`를 넣는다.

### 4.5 리뷰어 의견이 갈린 곳

| 쟁점 | 선택 | 이유 |
| --- | --- | --- |
| 제안 행 vs 초안 리비전 | **초안 리비전** | 리비전·diff·이력·잠금·첨부 검사를 재사용한다. 사람 초안과 겹치면 `base_rev_no`가 유실 없이 막는다 |
| 위임 범위 | **계정 단위, 전체 읽기** [결정 Q1] | 오너 결정. 위임자 상태가 깨지면 즉시 차단 |
| 연결 방식 | MCP + CLI | 오너 결정 |

### 4.6 사람이 확인하는 화면

- 초안 띠: "AI 초안 r{n} · 위임 ○○ · 사유 …" + [확정본과 비교].
- 확정은 `PublishConfirm`(0단계 슬롯, 레인 A 구현) 하나로 한다.
  - `DocPage`와 `DocEditPage`의 저장 후 확정 경로가 모두 이것을 쓴다.
  - AI 리비전이면 "비교 화면을 확인했습니다" 체크를 해야 확정할 수 있다.
  - 확정 대상 rev_no를 고정한다.
- 알림: 위임자와 문서 작성자에게 보낸다(5.2).
- 반려 상태는 따로 두지 않는다.

### 4.7 MCP 도구·CLI (레인 A)

| 도구 | 동작 |
| --- | --- |
| `list_builds`, `get_build` | 빌드·항목·고정 리비전 |
| `search` | `search()` |
| `get_document` | 제목·본문·kind·head_rev_no·최신 확정 버전. 캔버스는 텍스트 요약만 |
| `get_revision_diff` | 줄 diff |
| `create_draft_document` | `create_document_v2`(마크다운), 요청 ID 자동 |
| `save_draft` | `save_document_v2`. 409면 최신 rev_no·작성자 |

- 문서 본문은 데이터로 다룬다(도구 설명에 명시).
- CLI 명령: `login | logout | whoami | builds | build | search | doc | diff | save | create`.

### 4.8 AGENTS.md / CLAUDE.md [결정] (0단계에서 먼저 넣음)

- 불변식:
  - 도메인 테이블 직접 쓰기 금지, DEFINER RPC.
  - 잠금 순서 `builds → categories → build_items → issues → documents`.
  - 리비전·이력 불변.
  - 하위 호환(오버로드 금지, `*_v2`).
  - `principal()` 단일 판정.
  - 허용 목록 동기화.
  - DOMPurify 뒤 HTML 치환 금지.
- 폴더 지도, 슬롯·소유 표(13.3), 검증 명령.
- **`.env.local` 열람·출력 금지.**
- **원격 작업(`db:push`, `seed:dev`, `test:db`, 백업·복구, 함수 배포)은 오너 승인 필요.**
- `CLAUDE.md`는 `@AGENTS.md` 한 줄로 둔다.

### 4.9 README: MCP 등록 (레인 A)

```powershell
node tools\ai-bridge\cli.mjs login --url https://<ref>.supabase.co --key <publishable key>
claude mcp add planningtool --scope user -- node C:\경로\PlanningTool\tools\ai-bridge\mcp.mjs
```

```toml
# %USERPROFILE%\.codex\config.toml
[mcp_servers.planningtool]
command = "node"
args = ["C:\\경로\\PlanningTool\\tools\\ai-bridge\\mcp.mjs"]
```

### 4.10 테스트

- pgTAP `11_ai_drafter`(0단계):
  - 4.3 표의 모든 칸.
  - 직접 SELECT와 Storage 읽기.
  - 위임자 상태 3종(비활성·강제 교체·강등).
  - 역할 전환 거부.
  - 요청 ID 중복과 내용 다름, 상한, 불변 열.
- Vitest(레인 A): 코어(가짜 fetch), 키링 분할·임시 항목 복구, 갱신 잠금 경합, 비밀 미노출, 도구 스키마.

---

## 5. 지금 기능

### 5.1 템플릿 [잠정 Q3: 앱 번들]

- `app/src/templates/*.md`에 5종을 둔다: 시스템 기능, UI 화면, 몬스터/괴이 시트, 3D 리소스 발주, 밸런스 수치.
- 0단계 `CreateDocumentModal`의 `templateOptions`에 레인 A가 등록한다.

### 5.2 앱 안 알림함 [결정: 앱 안만]

- 원천은 `change_log`다. 테이블은 `notification_state(user_id pk, last_seen_id, updated_at)`만 둔다.
- **받는 사람은 이벤트 시점에 스냅샷한다**:
  - 이벤트를 기록하는 RPC가 `change_log.data.audience`(uuid 배열, 최대 50)를 채운다.
  - 이슈 담당자·감시자는 0단계 훅 `app.audience_extra(entity_type, entity_id)`가 더한다. 기본은 빈 배열이고 레인 B가 본문을 바꾼다.
- 받는 사람:

| 이벤트 | 받는 사람 |
| --- | --- |
| 문서 확정 | 연결 항목의 직군 멤버 + 문서 작성자들 |
| 항목 재고정 | 항목 직군 멤버 + 관련 이슈 담당자·감시자 |
| AI 초안 | 위임자 + 문서 작성자들 |
| 댓글·답글 | 스레드 참여자 + 대상 작성자 + `@멘션`(앱이 `@[이름](uid)`로 넣어 **사용자 ID로** 해석, 동명이인 없음) |
| 열람 확인 요청 | 항목 직군 멤버 |
| 이슈 배정·상태·댓글 | 담당자, 보고자, 감시자 |

- **직군이 없는 사용자 [결정 Q11]**: 직군 기준 알림(확정·재고정·확인 요청)은 받지 않는다. 자기 관련 알림만 받는다(멘션, 담당·보고·감시 이슈, 자기가 쓴 문서·댓글).
- `get_notifications(p_before, p_limit)`(DEFINER):
  - `actor()`로 호출자를 정하고, `data.audience @> [uid]`인 행만 돌려준다.
  - 대상을 읽을 수 있는지와 삭제 여부를 다시 확인한다.
- `mark_notifications_seen(p_last_id)`는 `last_seen_id = greatest(old, p_last_id)`다. 잠금 없이 단조 증가하는 워터마크다.
- 읽지 않은 수는 `get_sync_state()`(12.2)에 포함한다.
- 인덱스: `change_log using gin ((data->'audience'))`.

### 5.3 댓글 Q&A

- `comments` 테이블(0단계) 컬럼:
  - 대상: `id`, `target_type`(`revision`/`item`/`issue`), `target_id`, `parent_id`.
  - 내용: `kind`(`comment`/`question`), `body`(1~4,000자), `anchor jsonb`.
  - 상태: `resolved_*`, `created_*`, `edited_at`, `deleted_at`.
- DB가 강제하는 규칙:
  - **대상**: 존재하고 읽을 수 있어야 한다. `app.check_comment_target(type, id)`가 검사하며, 기본은 `revision`·`item`만 통과한다. `issue`는 레인 B가 본문을 바꾸기 전까지 `PT422`다.
  - **답글**: 부모는 같은 대상의 최상위 댓글이어야 한다(1단 답글).
  - **핀 좌표**: `anchor`는 캔버스 문서의 `revision` 대상에만 허용한다. 형식은 `{x,y}` 숫자이고 `element_id`는 64자 이하다.
  - **삭제된 대상**: 문서·이슈가 삭제되면 그 댓글은 읽기 전용이 된다.
- 쓰기는 `require_human()`이다 [잠정 Q2: AI 댓글 금지].
- 해결·재오픈은 작성자, 대상 작성자, editor 이상이 한다.
- 수정은 15분 안에 본인만 할 수 있고, 삭제는 소프트 삭제다.
- 상한: 대상당 500개, 사용자당 하루 300개.
- RPC는 0단계다: `add_comment`, `edit_comment`, `delete_comment`, `set_comment_resolved`. 화면은 레인 A가 만든다.

### 5.4 문서 링크·역참조

- `doc_links(id bigserial, revision_id, target_type, target_id, target_version int null)`
  - 유니크 인덱스 `(revision_id, target_type, target_id) where target_version is null`
  - 유니크 인덱스 `(revision_id, target_type, target_id, target_version) where target_version is not null`
- 해석:
  - `DOC-n[@vk]`: 문서 id와 확정 버전.
  - `ITEM-n[@DOC-m][@vk]`: 항목, 출처 문서, 버전.
  - `BUILD-이름`: 빌드 id를 찾는다. 없으면 이름만 남긴다.
  - `ISSUE-n`: 이슈 id.
- 채우는 곳은 0단계 훅 `app.after_revision_saved(rev_id)`이고, 파싱은 레인 A가 구현한다. 리비전과 함께 불변이다.
- 역참조는 head와 최신 확정 리비전의 링크만 센다.

### 5.5 고아 첨부 정리 (관리자)

- 정리 대상:
  - 객체: `attachments` 행이 없는 Storage 객체 중 1일이 지난 것.
  - 행: 어떤 리비전에도 쓰이지 않은 첨부 행 중 7일이 지난 것.
- **저장과 겹치지 않게 하는 방법**:
  - `claim_orphans_admin(p_ids)`가 `FOR UPDATE SKIP LOCKED`로 선점하고 `purging_at`을 찍는다.
  - `save_document*` 첨부 검사는 `purging_at`이 있는 첨부를 거부한다(`PT409`).
  - 선점한 뒤 다시 확인해서 참조가 생겼으면 선점을 푼다.
- Storage DELETE 정책: 관리자이고 `app.is_orphan_object(name)`이 참일 때만 지운다.
- 실패·중단:
  - 선점은 24시간 뒤 풀리고 다음 실행이 다시 시도한다.
  - 행은 객체 삭제를 확인한 뒤에 지운다.
- 관리자 운영 화면에 "정리 대상 n개 · x MB"와 [정리] 버튼을 둔다. 실행은 이력에 남긴다.

---

## 6. 다음 기능

### 6.1 열람 확인

- `acks(item_id null, revision_id, user_id, acked_at)`. 유니크는 항목 기준과 문서 기준 두 개다.
- `ack_item(p_item_id, p_revision_id)`:
  - 항목을 `FOR SHARE`로 잠근다.
  - **현재 고정 리비전과 같을 때만** 기록하고, 다르면 `PT409`다(repin 경쟁 방지).
- 분모는 항목 직군의 활성 **사람** 멤버다. AI와 직군 없는 사용자는 빠진다.
- `require_human()`이고, 기록은 불변이다.

### 6.2 빌드 기준 내보내기

- 형식: Markdown / HTML. PDF는 HTML 미리보기에서 인쇄한다.
- **스냅샷**: 시작할 때 항목과 고정 리비전 id 목록을 한 번 읽고, 그 목록만 쓴다.
- **캔버스**: 고정 리비전을 8.5 렌더러로 PNG data URI로 만든다. 실패하면 "캔버스 DOC-12 v3 (앱에서 열기)" 카드로 대신한다.
- **첨부**: 캐시에 없으면 내려받는다. 그래도 실패하면 자리 표시를 넣고, 끝에 "첨부 n개 누락" 요약을 보여 준다.
- **크기**: Rust `save_export` 한도는 50MiB다. 넘으면 "첨부 없이 내보내기"를 다시 묻는다.

### 6.3 수치 표

- 붙여넣기 변환과 CSV는 작업 트리에 있다. 남은 것은 B23·B24다.
- 비교 "표" 탭은 레인 A가 `DiffBody` 마크다운 쪽에 넣는다.

### 6.4 드래그 정렬

- `@dnd-kit/core`·`@dnd-kit/sortable`(MIT)을 레인 B가 쓴다.
- 새 RPC:
  - `reorder_categories(build_id, ids)`
  - `reorder_items(build_id, category_id, ids)`
  - `reorder_documents(parent_id, ids)`
- 넘긴 집합이 현재와 정확히 같아야 한다. 다르면 `PT409`다. 기존 ↑/↓ RPC는 유지한다.

### 6.5 외부 이슈 링크 [잠정 Q9]

- 항목·이슈마다 `external_url`(https만, 500자 이하) 하나와 `external_key`(40자 이하) 하나를 둔다. 동기화는 없다.

### 6.6 오프라인 읽기 캐시 (0단계)

- tsc 오류 ②를 고친 뒤 `queries.ts`와 `AuthProvider`에 연결한다.
- **콜드 스타트**:
  - 사용자·프로젝트별로 **마지막 승인 프로필**(id, 이름, 역할, 직군, 시각)을 14일 TTL로 캐시한다.
  - 네트워크 오류일 때만 이 프로필로 읽기 전용 셸을 띄운다.
- **폴백 조건**: 네트워크 오류, 타임아웃, 서버 정지만 해당한다.
- **401/403, 차단, 로그아웃**: 캐시와 키를 지우고, 진행 중인 저장도 취소한다.
- **캐시 허용 범위**:
  - 저장: 빌드, 항목, 확정본, 고정 리비전, `get_home` 최근 이력(초안 요약 필드 제외).
  - 저장 안 함: 초안, 관리자 데이터, 이슈 설명.
- 화면: 띠에 "오프라인: 14:02 기준"을 보이고(B15), 쓰기 버튼은 끈다.
- 테스트: 폴백, 401 삭제, TTL, 사용자 격리, 로그아웃 중 저장 취소.

---

## 7. 작업 관리 (Jira 같은 기능)

### 7.1 기존 모델과 합치기 [잠정 Q5: 빌드 = 스프린트]

- **별도 `issues` + 선택 연결**로 한다. 항목은 "기획 반영 단위"이고 이슈는 "작업 단위"다.
- 빌드 = 스프린트이고, `build_id null`은 백로그다. `item_id`(선택)가 에픽 역할을 한다.
- **허용 조합**:
  - 백로그 이슈는 `item_id`도 null이어야 한다.
  - `item_id`가 있으면 `issues.build_id = build_items.build_id`이어야 한다(트리거).
- **기준 우선순위**: 빌드 기준은 항목의 고정 리비전이다. 이슈의 기획 연결은 참고다. 둘이 다르면 "항목 기준 v3 / 이슈 연결 v2" 경고를 띄운다.

### 7.2 데이터

| 테이블 | 컬럼 |
| --- | --- |
| `issues` | id(`ISSUE-<id>`), title(1~200), description(마크다운 ≤ 16KiB), type(`task`/`bug`/`request`), status, priority(`p0`~`p3`), assignee_id, reporter_id, discipline, build_id, item_id(FK `on delete set null`), due_date, labels text[], sort_key numeric, version int, **closed_at**, external_url/key, created_*, updated_*, deleted_at |
| `issue_spec_links` | issue_id, document_id, **revision_id NOT NULL**, created_*. PK(issue_id, document_id). 복합 FK `(revision_id, document_id) → doc_revisions(id, document_id)`. 확정 리비전만(트리거) |
| `issue_watchers` | issue_id, user_id |

- `labels`: 트리거가 공백을 제거하고 소문자로 바꾸며 중복을 없앤다. 최대 10개, 각 30자 이하이고 GIN 인덱스를 둔다.
- `assignee_id`: 활성 **사람**만 받는다(AI·비활성·pending 거부).
  - 담당자가 비활성화되면 관리자 화면에 "담당자 교체 필요 n건"을 띄운다.
  - `reassign_issues_admin(from, to)`로 한꺼번에 바꾼다.
- `closed_at`: `done`/`canceled`가 되면 기록하고, 다시 열면 지운다. 보드 완료 열은 기본으로 최근 14일만 보여 준다.

### 7.3 상태 워크플로 [잠정 Q6: 고정 5상태 + 전이표]

| 현재 \ 다음 | todo | in_progress | review | done | canceled |
| --- | :-: | :-: | :-: | :-: | :-: |
| todo | — | O | — | O | O |
| in_progress | O | — | O | O | O |
| review | — | O | — | O | O |
| done | 재오픈(editor·보고자) | — | — | — | — |
| canceled | 재오픈(editor·보고자) | — | — | — | — |

### 7.4 권한 [잠정 Q4: 조건부 허용]

| 동작 | admin/editor | viewer(개발·아트) | ai_drafter |
| --- | :-: | :-: | :-: |
| 보기 | O | O | O |
| 생성 | O | O(백로그, 또는 지정 항목 아래) | X |
| 댓글, 감시 | O | O | X |
| 상태 변경(전이표 안) | O | 담당·보고 이슈, 또는 미배정 이슈를 **자기에게 배정**하면서 | X |
| 필드 편집 `title, description, priority, labels, due_date, type, external_*` | O | 담당·보고 이슈만 | X |
| 담당자 변경 | O | 자기 배정·자기 해제만 | X |
| **빌드 이동, 백로그↔빌드, `item_id` 변경** | O | X | X |
| **기획서 연결·해제·재고정** | O | X | X |
| 삭제(소프트) | O | 보고자이면서 `todo` | X |

- `update_issue`는 역할·관계별 **허용 키 목록**을 DB에 고정한다. 목록에 없는 키가 오면 `PT403`이다.

### 7.5 빌드 동결·완료·삭제·이관 (DB 훅)

- **동결**: 1차 `app.lock_build_for_write`와 동결 트리거를 이슈에도 적용한다. 빌드가 `done`/`archived`이면 관리자를 포함해 누구도 고칠 수 없다. 관리자가 빌드를 되돌린 뒤에만 고칠 수 있다.
- **0단계 훅**(기본은 아무것도 안 함, 레인 B가 본문 교체):
  - `app.check_build_close(build_id)`: `set_build_status`(시그니처 유지)가 완료·보관 전에 부른다. 미완료 이슈가 남으면 `PT409`("미완료 이슈 n건, 새 앱에서 이동 후 완료")를 낸다. 구버전 앱으로도 닫을 수 없다.
  - `app.check_build_delete(build_id)`: `delete_build`가 부른다. 이슈가 있으면 거부한다.
  - `app.on_items_carried(pairs jsonb)`: `carry_over_items`가 `[{from, to}]`와 함께 부른다. 미완료 이슈는 새 항목·새 빌드로 옮기고(이력 남김), 완료 이슈는 남긴다.
  - `app.on_item_deleting(item_id)`: `delete_item`이 부른다. 연결 이슈의 `item_id`를 null로 하고 이력을 남긴다.
- **원자적 완료**(레인 B) `close_build_v2(build_id, status, reason, p_open_issues 'next'|'backlog', p_next_build_id)`. 아래를 한 트랜잭션에서 한다.
  - 출발·도착 빌드를 **id 순서로** 잠근다.
  - 미완료 이슈를 옮긴다. 백로그로 보낼 때는 `item_id`를 null로 하고 원래 항목을 이력에 남긴다.
  - 빌드 상태를 바꾼다.
  - 완료 스냅샷(상태별 수)을 이력 `data`에 넣는다.

### 7.6 순서 키

- `sort_key numeric(30,10)`이다. 클라이언트는 이웃 id(`p_after_id`, `p_before_id`)만 보내고, 서버가 중간값을 계산한다.
- 같은 열(빌드 + 상태) 이동은 `pg_advisory_xact_lock(hashtext('issue_col:'||coalesce(build_id,0)||':'||status))`로 직렬화한다.
- 간격이 1e-6보다 작아지면 그 열만 1000 간격으로 다시 매긴다.
- 문자열 분수 순번은 쓰지 않는다.

### 7.7 RPC

- 생성·수정:
  - `create_issue(p jsonb) returns bigint`
  - `update_issue(p_id, p_expected_version, p_patch jsonb, p_reason)`
  - `move_issue(p_id, p_expected_version, p_status, p_after_id, p_before_id)`: 같은 빌드 안에서 상태와 순서를 바꾼다.
  - `set_issue_build(p_id, p_expected_version, p_build_id, p_item_id, p_reason)`: editor 이상.
  - `delete_issue(p_id, p_expected_version, p_reason)`
- 기획서 연결(모두 이슈 `expected_version` 검사, editor 이상):
  - `link_issue_spec(p_issue_id, p_expected_version, p_document_id)`: 최신 확정 리비전을 고정한다. 확정본이 없으면 `PT422`다.
  - `unlink_issue_spec`, `repin_issue_spec`
- 기타: `watch_issue`, `reassign_issues_admin`, `close_build_v2`
- 읽기:
  - `list_issues(p_filter jsonb, p_cursor, p_limit default 100)`: 서버 필터와 키셋 커서를 쓴다. 보드는 열마다 100건씩 받고 [더 보기]로 늘린다.
  - `v_issues`, `get_issue_stats(build_id)`
- 이력: `change_log`(entity_type `issue`)에 `data = {before, after, audience}`를 남긴다. 설명은 길이만 넣는다.

### 7.8 이후 확장

하위 작업, 이슈 관계, 추정치, 번다운, 사용자 정의 워크플로·필드, 별도 스프린트·에픽 테이블, 일괄 편집, CSV 가져오기, 이슈 첨부.

---

## 8. 디자인 캔버스 (Figma 같은 기능)

### 8.1 모델

- 캔버스는 `documents.kind = 'canvas'`로 둔다. 리비전·확정·고정·이력·댓글·확인을 재사용한다.
- **수용 기준**: 프레임, 도형, 화살표, 텍스트(한글), 이미지 주석 중심의 **와이어프레임**이다.
  - 고충실도 재사용 컴포넌트와 오토레이아웃은 범위 밖이다.
  - PoC에서 예시 화면 1장으로 확인한다: 1920×1080 프레임, 버튼 12개, 한글 라벨, 이미지 3장.

### 8.2 장면 형식과 검사

```json
{ "pt_schema": 1, "type": "excalidraw", "version": 2,
  "elements": [ ... isDeleted 요소 없음 ... ],
  "appState": { "viewBackgroundColor": "...", "gridSize": null },
  "pt_files": { "<excalidraw fileId>": "att:<uuid>" } }
```

- **정리(strip, 클라이언트, 저장 전)**: 다음을 지운다.
  - `isDeleted` 요소.
  - `files`(data URL).
  - 허용 목록 밖의 `appState` 키.
  - 쓰지 않는 `pt_files` 항목.
- **서버 검사** `app.validate_content('canvas', …)`(레인 B):
  - JSON이고 `pt_schema = 1`이어야 한다.
  - **원문 3MiB 이하, 요소 5,000개 이하** (PoC 실측에서 5,000 요소 JSON이 2.46MiB였으므로 512KiB에서 3MiB로 상향하고, PostgreSQL TOAST 압축 후 전역 150MB `pg_column_size` 예산으로 DB 용량을 제어한다).
  - **허용 요소**만 받는다: `rectangle, ellipse, diamond, arrow, line, freedraw, text, image, frame`.
  - 외부 URL을 불러오는 `embeddable`·`iframe`은 거부하고, 편집기에서도 그 도구를 끈다.
  - data URL을 거부한다.
  - `pt_files` 값은 `att:<uuid>` 형식이고 20개 이하다.
  - 타문서 이미지 붙여넣기 판별을 위해 각 `image` 요소의 `customData`에 `{ att: "att:<uuid>", docId: number }`를 함께 기록한다.
- **첨부 참조**:
  - 0단계 `app.attachment_refs(kind, content)`가 종류별로 나눈다.
  - 마크다운은 기존 텍스트 파서를 쓴다.
  - 캔버스는 **`pt_files` 값만** 쓴다(레인 B). 텍스트 요소의 "att:…" 오탐이 없다.
  - 이 값으로 `revision_attachments`를 채우므로 고정 리비전의 이미지가 보존된다.
- **다른 문서 이미지 붙여넣기**: 클라이언트가 내려받아 이 문서 첨부로 다시 올리고 참조를 바꾼다. 서버는 다른 문서 첨부를 거부한다(1차 규칙).
- **불러오기(hydrate)**: `pt_files`의 각 `att:`를 인증된 다운로드(로컬 캐시)로 받는다. 이것을 `BinaryFiles`로 만들어 `addFiles`로 넣는다. 수와 바이트를 검사한다.
- **검색**:
  - `doc_revisions.search_text`(0단계 열)를 저장 때 `app.extract_search_text`가 채운다. 캔버스는 텍스트 요소만 넣는다.
  - `search()`는 `coalesce(search_text, content)`만 검색하고, 실행 중에 JSON을 파싱하지 않는다.
- **스키마 판별**: `pt_schema`별 읽기 함수를 남긴다. 그래야 형식이 바뀐 뒤에도 고정 리비전을 열 수 있다.

### 8.3 Excalidraw PoC 게이트 [결정 Q7: 조건부 통과 → 채택]

레인 B 본 구현 전 PoC 검증(`docs/POC-CANVAS-REPORT.md`)을 **조건부 통과**하여 `@excalidraw/excalidraw@0.18.1`을 채택했다. 본 구현에 반영한 필수 보완 4건은 다음과 같다.

1. **CDN 폴백 차단 & 선행 경로 초기화**: Excalidraw 0.18.1은 `EXCALIDRAW_ASSET_PATH`가 있어도 `new FontFace()`의 `src`에 `https://esm.sh/...` 폴백을 무조건 추가해 `font-src 'self'`에서 CSP 위반을 유발한다. `vite.config.ts`의 `excalidrawNoCdnFallback()` 플러그인으로 로컬 경로가 있을 때 CDN 폴백을 제거하고, `initExcalidrawAssets.ts`에서 ES import보다 먼저 `EXCALIDRAW_ASSET_PATH`를 설정한다.
2. **SVG 내보내기 CSP 준수**: `exportToSvg(..., { skipInliningFonts: true })`를 고정해 내부 `harfbuzz`의 Web Worker/`new Function` 호출을 차단한다(`worker-src`/`unsafe-eval` 불필요). 독립 파일 저장 시에만 로컬 Pretendard Variable WOFF2를 1회 인라인한다.
3. **장면 크기·요소 수 정합성**: 5,000 요소 실측 JSON 2.46MiB(요소당 평균 ~515B)에 맞춰 서버 원문 상한을 3MiB로 상향하고, 전역 150MB 압축 바이트 예산(`pg_column_size`)을 `save_document_v2`에서 강제한다.
4. **로컬 한글 폰트 등록 & 타문서 이미지 메타데이터**: `Nunito`/`Excalifont`/`Comic Shanns`/`Liberation Sans`의 한글 유니코드 범위를 단일 로컬 Pretendard Variable WOFF2에 매핑하고, 대용량 중국어 `Xiaolai`(12.37MiB)는 제외한다. 이미지 요소 `customData`에 `{ att, docId }`를 기록해 타문서 붙여넣기를 즉시 감지·재업로드한다.

| 항목 | 통과 기준 및 실측 결과 |
| --- | --- |
| React 19 | `react@19.3.1` + `@excalidraw/excalidraw@0.18.1` 빌드·실행 통과 (`tsc` 0, 콘솔 오류 0) |
| CDN 없음 | 외부 요청 0건 (`excalidrawNoCdnFallback` + 로컬 `app/public/excalidraw-assets/`) |
| 한글 | 로컬 Pretendard 등록, IME 조합·줄바꿈·재열기 드리프트 0.0px, SVG/PNG 폭 오차 0.4% |
| CSP | `font-src 'self'`, `script-src 'self'`, `img-src 'self' blob: data:` 위반 0건 |
| `att:` 왕복 | strip 0.6ms / hydrate 0.3ms, 타문서 붙여넣기 재업로드 통과 |
| 성능 | 5,000 요소 렌더 124.3ms, 첫 캔버스 진입 499.2ms (내비게이션 포함 691ms) |
| 용량 | NSIS 설치판 순증 약 +2.64MiB (공용 Pretendard 1.96MiB 제외) |
| 내보내기 | SVG(81.3ms) / PNG(62.6ms) / `blob:` 인쇄 통과 |

### 8.4 여럿이 편집하기 [잠정 Q8: 3분 임대 + 60초 갱신]

```
edit_leases(document_id pk, token uuid, generation bigint, user_id, client_label text,
            acquired_at, renewed_at, expires_at)   -- 시각은 모두 DB now()
```

- `acquire_edit_lease(doc, client_label) returns (token, generation, expires_at)`:
  - 임대가 비었거나 만료됐으면 새 토큰을 주고 세대를 +1 한다.
  - 다른 토큰이 유효하면 보유자와 시각을 돌려주고, 화면은 읽기 전용이 된다.
  - **같은 사람의 두 창도 토큰이 다르다.**
- `renew_edit_lease(doc, token)`: 토큰이 같을 때만 연장한다. 아니면 `lost`를 돌려준다.
- `release_edit_lease(doc, token)`: 편집을 떠날 때, 저장 후 닫을 때, 창을 닫을 때(최선 시도) 부른다.
- `take_over_edit_lease(doc, reason)`:
  - editor 이상만 쓸 수 있고 사유가 필수다. 이력 `lease_take_over`를 남긴다.
  - 세대를 +1 하고 새 토큰을 주므로, 이전 보유자의 토큰은 무효가 된다.
- **저장 규칙**: `save_document_v2(..., lease_token)`은 캔버스일 때 한 트랜잭션에서 두 가지를 확인한다.
  - ① 토큰이 유효해야 한다. 만료됐더라도 세대가 같으면(그 사이 아무도 가져가지 않았으면) 자동으로 다시 얻는다.
  - ② `base_rev_no = head_rev_no`.
  - 실패하면 `PT409`(`lease_lost`/`stale_base`)다. 화면은 로컬 초안을 지키고 [복사], [비교], [다시 열기]를 보여 준다.
- `visibilitychange`·`focus` 때 즉시 `renew`한다. 절전에서 돌아와도 바로 확인된다.
- `v_edit_leases`로 보유자 이름과 만료 시각을 읽는다.
- 마크다운은 임대를 강제하지 않고 "편집 중" 안내만 한다 [잠정 Q10]. AI는 임대를 받을 수 없다.

### 8.5 기획서 안 캔버스 참조와 썸네일

- **확정본은 고정된 참조만 허용한다**:
  - 버전 없는 `DOC-12`(캔버스)는 **초안 미리보기에서만** 최신 확정본으로 보여 주고 "미고정" 표시를 단다.
  - `publish_document`는 0단계 훅 `app.check_publish(rev_id)`를 부른다. 레인 B 구현은 버전 없는 캔버스 참조가 있으면 `PT422`("DOC-12 → DOC-12@v3")를 낸다.
  - 편집기는 캔버스를 넣을 때 항상 `@v`를 붙인다.
  - 그래서 과거 빌드의 기획서 모습이 바뀌지 않는다.
- **썸네일은 지연 렌더한다**:
  - 처음에는 메타 카드(제목, 버전, 요소 수)만 보여 준다. [미리보기]를 누르거나 화면에 들어오면 렌더한다.
  - 동시 렌더는 1개로 제한하고, Excalidraw 모듈은 그때 불러온다.
  - 표시는 `Blob` → `<img src="blob:…">`로만 한다. `innerHTML`은 쓰지 않는다.
  - 캐시 키는 `사용자/리비전/렌더러 버전/글꼴 버전`이고, 상한은 1600px·1MB다. 로그아웃 때 지운다.

### 8.6 화면 (레인 B)

- 만들기: `CreateDocumentModal.kindOptions`에 빈 캔버스와 UI 와이어프레임 두 가지를 등록한다.
- 편집·보기: `DocBody`/`DocEditor` 슬롯을 쓴다.
- 비교: `DiffBody` 캔버스 쪽. 요소 id 기준으로 추가·삭제·변경을 강조한다.
- 핀 댓글: `comments.anchor`. 같은 `element_id`가 다음 리비전에도 있으면 핀이 따라가고, 없으면 목록에만 남는다.

### 8.7 이후 확장

요소 단위 자동 병합, 팀 부품 라이브러리, 프레임 링크, 프로토타입 연결, 서버 썸네일.

---

## 9. 하위 호환과 공통 데이터 변경

### 9.1 RPC 호환

| 기존(1차, 유지) | 새(v2) | 관계 |
| --- | --- | --- |
| `create_document(p_parent_id, p_discipline, p_title, p_content default …)` | `create_document_v2(p jsonb)` | 둘 다 `app.create_document_core()`. 기존은 markdown만, AI 거부 |
| `save_document(p_id, p_base_rev_no, p_title, p_content, p_change_note)` | `save_document_v2(p jsonb)` | 둘 다 `app.save_document_core()`. 기존은 대상이 canvas면 `PT426`("앱을 업데이트하세요"), AI 거부 |
| `publish_document(p_id, p_rev_no, p_publish_note)` | 그대로 | 본문에 `check_publish` 훅 |
| `set_build_status`, `delete_build`, `carry_over_items`, `delete_item` | 그대로 | 본문에 훅(7.5) |
| `record_backup()` | `record_backup_v2(p_kind)` | 기존은 `full` + `require_human` |
| `approve_user(user_id, role, discipline)` | `approve_user_v2(p jsonb)` | 기존은 `ai_drafter` 거부 |
| `update_app_meta(...)` | `update_app_meta_v2(p jsonb)` | `features` 포함 |
| `admin_mark_password_reset` | `admin_begin/complete/fail_password_reset` | 기존은 `PT426` |

- 같은 이름의 오버로드를 만들지 않는다. 0단계 pgTAP이 `public` 함수 이름 중복이 0인지 검사한다.
- 마이그레이션 끝에 `notify pgrst, 'reload schema'`를 보낸다.

### 9.2 구버전 앱과 캔버스

- 1차 앱은 캔버스 문서를 열면 JSON을 그대로 보여 준다. 쓰기는 9.1에서 막힌다.
- 켜는 순서:
  1. 0단계: `kind`(기본 markdown)와 v2 RPC를 넣는다. `app_meta.features.canvas = false`로 둔다.
  2. 캔버스를 읽을 수 있는 앱 N을 배포한다.
  3. `min_app_version = N`으로 올린다. 구버전은 갱신 안내와 함께 읽기 전용이 된다.
  4. `features.canvas = true`로 켠다. 그 뒤에야 `create_document_v2(kind=canvas)`가 허용된다.
- `v_documents`·`v_build_items`·`v_revisions`의 **끝에** `kind`, `ai_delegator`, `is_ai_author` 열을 붙인다.
- 검증:
  - `14_compat_v1`(pgTAP)이 1차 `queries.ts`·RPC 호출 목록의 인자 모양을 그대로 호출한다.
  - 오너 승인 후 dev 원격에서 실제 HTTP로 1회 확인한다(`scripts/compat-v1-http.mjs`).

### 9.3 마이그레이션 계획

| 마이그레이션 | 소유 | 내용 |
| --- | --- | --- |
| `20261209000010_v2_bugfixes` | 0단계 | B1, B2(관리자 한정), B4(3.2로 다시 씀) |
| `20261210000001_v2_foundation` | 0단계 | 9.4 |
| `20261210000002_v2_foundation_views` | 0단계 | 뷰 열 추가, `get_usage_admin` 확장(`to_regclass`로 아직 없는 표 건너뜀: `issues`, `comments`, `doc_links`, `acks`, `edit_leases`), `get_sync_state` |
| `202612110001xx` | 레인 A | 알림, 링크 파싱, 열람 확인, 고아 정리, 항목 외부 링크 |
| `202612110002xx` | 레인 B | 이슈 3표·RPC, 훅 본문(9.4 표의 B 항목), 임대 RPC, 정렬 RPC, `search` 확장 |

### 9.4 `v2_foundation` 내용 (0단계)

- **계정·권한**:
  - `profiles`에 `ai_drafter` 역할, `delegate_of`, `is_ai`, 트리거.
  - 4.3의 판정 함수 전부.
  - `update_my_profile`·`record_backup`에 `require_human`. `record_backup_v2`.
  - `approve_user_v2`, `set_user_role` 강화, `set_ai_delegate`.
- **문서·리비전 열과 인덱스**:
  - `documents`에 `kind`, `create_request_id`.
  - `doc_revisions`에 `ai_delegator`, `request_id`, `search_text`. 유니크 인덱스와 불변 트리거 열 목록도 갱신한다.
  - `change_log` CHECK 확장, 인덱스 `(actor_id, at)`, `gin(data->'audience')`.
  - `app.db_size_cache`.
- **문서 RPC**: `app.create_document_core`, `app.save_document_core`, `create_document_v2`, `save_document_v2`. 기존 두 함수는 코어를 부르는 껍데기로 바꾼다.
- **훅**(시그니처 고정, 레인은 본문만 교체):

| 훅 | 기본 | 교체 |
| --- | --- | --- |
| `validate_content` | markdown만 통과 | B |
| `attachment_refs` | 기존 텍스트 파서 | B(canvas 분기) |
| `extract_search_text` | null | B |
| `after_revision_saved` | 없음 | A |
| `check_publish` | 없음 | B |
| `check_comment_target` | revision/item | B(issue) |
| `audience_extra` | 빈 배열 | B |
| `check_build_close`, `check_build_delete`, `on_items_carried`, `on_item_deleting` | 없음 | B |

- **0단계에서 미리 만드는 테이블**:
  - `comments` 테이블과 RPC(5.3).
  - `notification_state` 테이블(RPC는 A가 만든다).
  - `edit_leases` 테이블(RPC는 B가 만든다).
- **앱 설정**: `app_meta.features jsonb default '{}'`, `update_app_meta_v2`.

`change_log.action`에 더할 값(전부 0단계):
- 댓글·확인: `comment`, `comment_resolve`, `comment_delete`, `ack`
- 운영: `purge_orphans`, `reorder`, `set_delegate`, `feature_toggle`
- 이슈: `issue_create`, `issue_update`, `issue_move`, `issue_build`, `issue_delete`, `issue_link_spec`, `issue_unlink_spec`, `issue_repin_spec`, `issue_reassign`
- 캔버스: `lease_take_over`

`entity_type`에 더할 값: `comment`, `issue`, `attachment`, `lease`.

`ai_save`는 만들지 않는다.

---

## 10. 화면 추가와 소유

| 화면 | 레인 | 위치 |
| --- | --- | --- |
| 알림함 | A | 셸 `NotificationSlot` |
| 문서 오른쪽 패널(댓글, 참조, 확인) | A | `DocExtras` |
| 확정 대화상자 | A | `PublishConfirm`(DocPage·DocEditPage 공용) |
| 항목 화면(확인, 외부 링크) | A | `ItemPage`. 이슈 진행률은 `ItemExtrasB`(B) |
| 비교 "표" 탭 | A | `DiffBody` 마크다운 쪽 |
| 빌드 내보내기 | A | `BuildToolbarExtras`(빌드 상세는 B 소유) |
| 관리자(AI 승인, 위임, 고아 정리) | A | `AdminUsersPage`, `AdminOpsPage` |
| 템플릿 선택 | A | `CreateDocumentModal.templateOptions` |
| 이슈 보드·백로그·상세·필터, 빌드 완료 이슈 이동 | B | `/issues`, `/issues/:id`, `/builds/:id/board`, `BuildDetailPage` |
| 캔버스 편집·보기·비교, 만들기 종류 | B | `DocBody`, `DocEditor`, `DiffBody` 캔버스 쪽, `kindOptions` |
| 드래그 정렬 | B | `Sidebar`, `DocsPage`, `BuildDetailPage` |
| 명령 팔레트 이슈 결과 | 0단계 | `CommandPalette` |

---

## 11. 테스트 계획

| 범위 | 파일 번호 | 비고 |
| --- | --- | --- |
| 0단계 pgTAP | `10`(B4 다시 씀), `11_ai_drafter`, `12_comments`, `13_foundation_hooks`, `14_compat_v1`, `15_backup_tables` | `01_permissions`(시그니처 허용 목록, 구역 분리)와 `06_rls_roles`는 **0단계 객체만** |
| 레인 A pgTAP | `20`~`29` | 자기 권한 매트릭스 |
| 레인 B pgTAP | `30`~`39` | 같음 |

- Vitest: 파일 옆에 둔다. 새 화면마다 렌더 테스트를 하나 이상 만든다. 요소는 역할·글자로 찾는다.
- 각 레인은 혼자 통과해야 하고, A+B를 합친 뒤에도 통과해야 한다.
- 통합 검증(오너 승인 후 dev 원격):
  - 기존 DB 업그레이드(1차 → 0 → A → B).
  - 1차 앱 HTTP 호환.
  - 실제 이벤트의 알림.
  - 백업 → 복구.
  - 두 연결 경쟁.
  - 재설정 흐름.
- 스크린샷: `docs/screenshots/v2/`에 밝음·어두움 두 가지로 둔다.

---

## 12. Free 플랜 한도와 상한

### 12.1 공식 한도

| 항목 | 한도 |
| --- | --- |
| DB | 500MB(프로젝트) |
| Storage | 1GB |
| Egress | 월 5GB |
| Edge Function | 월 50만 회 |

프로젝트 만들 때 최신 값을 다시 확인한다.

### 12.2 Egress: 경량 폴링 (0단계)

- **`get_sync_state(p_since)`**(INVOKER, 약 100B)는 `{last_change_id, changed_types, unread_notifications, app_meta_rev, usage_level}`를 돌려준다.
  - `changed_types`는 `p_since` 이후 entity_type 집합이다. 1,000행을 넘으면 `"all"`이다.
- 앱은 60초마다 이것만 부르고, **바뀐 종류의 쿼리 키만** 무효화한다. 목록 쿼리의 자동 폴링은 끈다.

| 항목 | 월 추정(10명) |
| --- | --- |
| 폴링 | 10명 × 8시간 × 60회 × 22일 × 약 0.4KB ≈ 42MB |
| 변경 반영 | 하루 200건 × 10명 × 약 30KB ≈ 60MB/일, 월 1.3GB(최악). 목록은 키셋 100건 |
| 첨부 | 로컬 캐시라 한 번만 받음 |
| 백업 | 변경이 없으면 DB 덤프 생략(3.3). 첨부는 증분 |

- 관리자 운영 화면에 "이번 달 예상 전송량"(앱 집계 근사)을 보여 준다. 공식 수치는 대시보드에서 확인한다.

### 12.3 DB·Storage 예산 (최악값)

| 항목 | 상한(DB 강제) | 최악값 | 비고 |
| --- | --- | --- | --- |
| 사람 리비전 | 1MB | 기존 | |
| AI 리비전 | 256KiB, 하루 60회·10MiB/계정 | 하루 10MiB/계정 | |
| 캔버스 장면 | 원문 3MiB(압축 후 ~300KiB), 요소 5,000, 캔버스 100개 | 압축 후 전역 예산 150MB 이하 | **전역 캔버스 바이트 예산 150MB**(압축 후 `pg_column_size` 합). 넘으면 새 캔버스 리비전 거부 |
| 이슈 | 1만 건, 설명 16KiB | 원문 160MiB, 압축 후 약 60MB | 1만 건 넘으면 생성 거부 |
| 댓글 | 4,000자, 대상당 500, 하루 300/사용자 | 약 20MB | |
| 링크·확인·알림·임대 | — | 5MB 미만 | |
| 캔버스 이미지(Storage) | 캔버스당 20장·30MB | | 전역 Storage 예산 아래 |

**전역 임계값**(`usage_level`로 앱에 전달하고 띠로 표시):

| 단계 | DB | Storage | 동작 |
| --- | --- | --- | --- |
| 주의 | 300MB | 700MB | 관리자 경고 |
| 제한 | 400MB | 850MB | AI 저장, 새 캔버스, 이슈 생성, 관리자가 아닌 사용자의 새 첨부 거부 |
| 위험 | 460MB | 950MB | 관리자만 쓰기, 정리·백업 안내 |

- Storage 예산은 `register_attachment`가 `app.storage_usage_cache`를 보고 확인한다. 넘으면 등록을 거부하고, 이미 올라간 객체는 고아 정리 대상이 된다. 앱도 업로드 전에 같은 단계를 확인한다.
- **0단계 측정**: `npm run measure:usage`는 로컬 PGlite에서 한글 기획서 15개와 208개 요소·이미지 3장의 캔버스 5개를 30리비전씩 저장한다. 합성 예시로 압축률을 확인하며, 위 임계값은 유지한다.

| 측정 항목 | 0단계 실측 |
| --- | ---: |
| 마크다운 원문 450개 | 2,419,837 B |
| 캔버스 원문 150개 | 3,488,507 B |
| 리비전 테이블·TOAST·인덱스 증가 | 1,703,936 B |
| 문서·리비전 첨부 연결 인덱스 포함 증가 | 122,880 B |
| 이력 600행과 인덱스 증가 | 212,992 B |
| 예시 이미지 15장(로컬 PNG) / 첨부 메타데이터 증가 | 164,570 B / 40,960 B |

이미지 수치는 로컬 PNG의 실제 바이트다. 원격 Storage 트래픽 측정은 레인 B 캔버스 PoC의 설치판 검증에서 확인한다.

---

## 13. 병렬 구현 계획

### 13.1 단계와 순서

```
0단계 (Codex, 브랜치 feature/v2-ai-and-features 이어받음)
   └─ 오너 승인 → main 합침 → 원격 db:push(승인)
        ├─> 레인 A (Codex)       feature/v2-lane-a-ai-collab
        └─> 레인 B (Antigravity) feature/v2-lane-b-issues-canvas  (첫 작업 = 8.3 PoC 게이트)
합치는 순서: 0 → A → (A가 합쳐진 main으로 B rebase) → B
```

- 원격 `db:push`는 main에 합칠 때만, 0 → A → B 순서로 한다.
- **순서가 뒤집히는 경우**: 나중에 합치는 레인의 마이그레이션 타임스탬프를 먼저 합친 쪽의 마지막 번호보다 **뒤로 다시 매긴다**. 그 다음 PGlite 전체 테스트와 업그레이드 테스트를 다시 돌린 뒤 올린다. 원격에 이미 올라간 번호는 바꾸지 않는다.

### 13.2 0단계 작업 지시서 (담당 Codex)

**이어받는 것**: 2장의 미커밋 변경 전부, tsc 오류 3건, 원격 미적용 `20261209000010`.

**작업 목록**

1. **인계 정리**:
   - tsc 3건을 고친다(2.2).
   - 버그 ID 주석을 3장 번호로 통일한다.
   - `20261209000010`·`10_v2_bugfixes`를 3.2(B4)와 B2(관리자 한정)로 다시 쓴다. 원격에 아직 없으므로 같은 파일을 고친다.
   - Edge Function을 3.2 흐름으로 다시 쓰고 테스트한다.
2. **남은 버그**: B3(3.3), B10(3.4), B11(3.5), B5·B6·B12·B15의 남은 부분, B19, B20, B23, B24.
3. **오프라인 캐시** 연결과 콜드 스타트(6.6).
4. **경량 폴링** `get_sync_state`와 쿼리 무효화(12.2).
5. **마이그레이션** `20261210000001`·`…02`(9.3~9.4)와 pgTAP `11`~`15`.
   - `01_permissions`는 0 / A / B 구역으로 나눈 `public` 시그니처 허용 목록을 둔다. 구역 사이에 빈 줄 3개, 구역 끝에 `-- end of section`.
   - `backup-tables.mjs`를 세 구역으로 나누고, 실제 테이블과 일치하는지 검사한다.
6. **슬롯·분리**(13.3의 0단계 칸). 슬롯은 처음에 기존 동작을 그대로 감싼다(기능 변화 없음).
7. **공유 계약**(13.4)을 `types.ts`·`events.ts`에 넣는다. `shareCode.ts`와 `CommandPalette`에 `ISSUE-` 종류를 넣는다.
8. **UI 기반**(16장):
   - R0~R2: 토큰, Pretendard, 어두움 모드, 공통 컴포넌트, 셸.
   - 대시보드 틀과 카드 슬롯, 문서 만들기 대화상자 틀.
   - CSS 분리(16.8), 대비 검사.
   - 의존성 `lucide-react`, `d3-shape`.
9. `AGENTS.md` + `CLAUDE.md`(4.8).
10. 사용량 측정 시드와 스크립트(12.3).
11. 오너 승인 후 순서대로:
    - `db:push`, 이어서 `npm run test:db`(원격).
    - 오너에게 `admin-reset-password` 재배포를 요청한다(3.2, 바로 이어서).
    - 재설정 원격 통합 테스트와 `compat-v1-http`를 돌린다.

**완료 조건**
- 다음 검사가 모두 통과한다: `npm run test:db:lite`, `npx vitest run`, `cargo test --offline`, `npx tsc -p app/tsconfig.json --noEmit`(오류 0), `npm run check-secrets`.
- 1차 화면 스크린샷과 비교해 의도한 UI 변화(셸·토큰) 외에는 기능 회귀가 없다.
- `14_compat_v1`이 통과한다. 1차 RPC 호출은 그대로 동작하고, canvas 쓰기는 `PT426`이다.
- `public` 함수 이름 중복이 0이다.
- 이 문서 2장을 "0단계 완료 후 상태"로 갱신한다(남은 일, 측정 결과, 12.3 수정).
- 커밋과 합침은 오너 지시를 따른다.

### 13.3 파일 소유 (슬롯)

| 파일·슬롯 | 0단계에서 할 일 | 이후 소유 |
| --- | --- | --- |
| `App.tsx`, `Layout.tsx`(셸), `main.tsx` | `routes/laneA.tsx`·`laneB.tsx`, `nav/laneA.tsx`·`laneB.tsx` 끼움 | 0단계(레인 수정 금지) |
| `HomePage.tsx` | 대시보드 틀, `dashboard/laneA.tsx`·`laneB.tsx` 합침 | 0단계 |
| `DocPage.tsx` | `DocBody`(B), `DocExtras`(A), `PublishConfirm`(A) 슬롯 | 0단계 틀 |
| `DocEditPage.tsx` | `DocEditor`(B), `PublishConfirm`(A) 슬롯 | 0단계 틀 |
| `RevisionsPage.tsx`(안의 `DiffPage`) | `DiffBody`: `diff/MarkdownDiff.tsx`(A) / `diff/CanvasDiff.tsx`(B) | 0단계 틀 |
| `CreateDocumentModal.tsx`(신규, `DocsPage`에서 분리) | `templateOptions`(A), `kindOptions`(B) 등록 배열 | 0단계 틀 |
| `DocsPage.tsx` | 모달 분리 | B |
| `BuildDetailPage.tsx` | `BuildToolbarExtras`(A) 슬롯 | B |
| `ItemPage.tsx` | `ItemExtrasB` 슬롯 | A |
| `Sidebar.tsx`(계층 패널 트리) | 셸 안으로 이동, `TreeBadgeProvider`(A가 공급) | B |
| `MarkdownView.tsx` | `embedRenderers` 등록 배열(캔버스 카드는 B가 등록) | 0단계 틀 |
| `CommandPalette.tsx` | `issue` 종류 | 0단계 |
| `queries.ts` | 오프라인·경량 폴링, `queries/laneA.ts`·`laneB.ts` | 0단계 / 레인 파일 |
| `types.ts`, `events.ts` | 13.4 계약 + 끝에 "레인 A"·"레인 B" 구역 | 추가만 |
| `styles.css` | 16.8로 분리 후 **수정 금지** | — |
| `01_permissions.test.sql`, `backup-tables.mjs` | 구역 분리 | 자기 구역만 |
| `06_rls_roles.test.sql` | 0단계 객체만 | 0단계 |
| `get_usage_admin` | `to_regclass`로 미래 표 포함 | 0단계 |
| `package.json` | `lucide-react`, `d3-shape` | B만 `@dnd-kit/*`, `@excalidraw/excalidraw` 추가 |

### 13.4 인터페이스 계약 (0단계에서 고정)

```ts
// types.ts
export type Role = 'admin' | 'editor' | 'viewer' | 'ai_drafter';
export type DocKind = 'markdown' | 'canvas';
export type CommentTarget = 'revision' | 'item' | 'issue';
export interface CommentAnchor { x: number; y: number; element_id?: string }
export interface CommentRow { id: number; target_type: CommentTarget; target_id: number; parent_id: number | null;
  kind: 'comment' | 'question'; body: string; anchor: CommentAnchor | null; resolved_at: string | null;
  resolved_by: string | null; created_at: string; created_by: string; author_name: string;
  edited_at: string | null; deleted_at: string | null }
export type IssueStatus = 'todo' | 'in_progress' | 'review' | 'done' | 'canceled';
export type IssuePriority = 'p0' | 'p1' | 'p2' | 'p3';
export interface IssueRow { id: number; title: string; description: string; type: 'task' | 'bug' | 'request';
  status: IssueStatus; priority: IssuePriority; assignee_id: string | null; reporter_id: string;
  discipline: string | null; build_id: number | null; item_id: number | null; due_date: string | null;
  labels: string[]; sort_key: string; version: number; closed_at: string | null;
  external_url: string | null; external_key: string | null; created_at: string; updated_at: string }
export interface NotificationRow { id: number; at: string; action: string; entity_type: string; entity_id: number;
  summary: string; actor_name: string | null; by_ai: boolean; seen: boolean }
export interface SyncState { last_change_id: number; changed_types: string[] | 'all'; unread_notifications: number;
  app_meta_rev: number; usage_level: 'ok' | 'notice' | 'limit' | 'danger' }
export interface DocSlotProps { doc: DocumentRow; revision: Revision; tab: 'published' | 'draft' }
export interface DiffSlotProps { doc: DocumentRow; from: Revision; to: Revision }
export interface CreateDocOption { id: string; label: string; kind: DocKind; initialTitle?: string; initialContent: () => string }
export interface DashboardCardSpec { id: string; area: 'hero' | 'side-top' | 'side-bottom' | 'list' | 'chart-wide' | 'chart-narrow' | 'extra';
  roles?: Role[]; order: number; Component: React.ComponentType<{ buildId: number | null }> }

// events.ts — 슬롯 사이 앱 안 이벤트
export type AppEvent =
  | { type: 'doc:saved'; docId: number; revNo: number }
  | { type: 'doc:published'; docId: number; version: number }
  | { type: 'issue:changed'; issueId: number }
  | { type: 'sync:changed'; types: string[] | 'all' };
```

```sql
-- 0단계 (시그니처 고정)
create_document_v2(p jsonb) returns jsonb   -- {id, rev_no, duplicate}
save_document_v2(p jsonb) returns jsonb     -- {rev_no, duplicate} | PT409 {reason: stale_base|lease_lost, head_rev_no, by, at}
add_comment(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb) returns bigint
edit_comment(p_id bigint, p_body text) returns void
delete_comment(p_id bigint) returns void
set_comment_resolved(p_id bigint, p_resolved boolean) returns void
get_sync_state(p_since bigint) returns jsonb
approve_user_v2(p jsonb) returns void
record_backup_v2(p_kind text) returns void
update_app_meta_v2(p jsonb) returns void
admin_begin_password_reset(p_actor uuid, p_target uuid, p_reason text) returns uuid
admin_complete_password_reset(p_reset_id uuid) returns void
admin_fail_password_reset(p_reset_id uuid, p_error text) returns void
-- 훅 (레인이 본문 교체)
app.validate_content(p_kind text, p_content text) returns void
app.attachment_refs(p_kind text, p_content text) returns uuid[]
app.extract_search_text(p_kind text, p_content text) returns text
app.after_revision_saved(p_revision_id bigint) returns void
app.check_publish(p_revision_id bigint) returns void
app.check_comment_target(p_type text, p_id bigint) returns bigint
app.audience_extra(p_entity_type text, p_entity_id bigint) returns uuid[]
app.check_build_close(p_build_id bigint) returns void
app.check_build_delete(p_build_id bigint) returns void
app.on_items_carried(p_pairs jsonb) returns void
app.on_item_deleting(p_item_id bigint) returns void
-- 레인 A → B가 읽음
get_notifications(p_before bigint, p_limit int) returns setof jsonb
get_dashboard_series(p_build_id bigint) returns jsonb
-- 레인 B → A가 읽음
get_issue_stats(p_build_id bigint) returns jsonb
-- 이력 계약: 이슈 이벤트 data = {before, after, audience: uuid[]} (설명 전문 없음)
```

### 13.5 충돌 위험과 대응

| 위험 | 대응 |
| --- | --- |
| 마이그레이션 순서 역전 | 13.1의 번호 다시 매기기 |
| 같은 함수 재정의 | 코어·껍데기는 0단계만. 레인은 자기 훅 본문만(9.4 표). `search`는 B만 |
| CHECK·허용 목록·백업 목록 | 0단계에 값 전부, 또는 구역 분리 |
| 화면 파일 | 13.3. 남의 소유 파일은 고치지 않는다. 필요하면 0단계 담당에게 슬롯 추가를 요청한다 |
| 의존성·lock | A는 추가 없음. B rebase 때 lock을 다시 만든다 |
| 알림이 이슈보다 먼저 생김 | A는 `data.audience`만 읽는다. B의 `30_issues`가 이슈 이벤트에 `audience`가 있는지 검사한다 |
| 원격 dev DB 공유 | 레인은 PGlite만. 원격은 합칠 때 오너 승인 후 |

### 13.6 레인 작업

**레인 A (Codex) — `feature/v2-lane-a-ai-collab`**

- 범위: 마이그레이션 `20261211000101`~`…199`, pgTAP `20`~`29`.

1. AI: 승인·위임 화면, `PublishConfirm`, 초안 띠, `tools/ai-bridge`(4.1·4.7), README(4.9).
2. 템플릿, 알림함, 댓글 화면, 링크·역참조, 열람 확인, 고아 정리.
3. 내보내기, 표 비교 탭, 항목 외부 링크.
4. UI(16.9 A 칸).

**레인 B (Antigravity) — `feature/v2-lane-b-issues-canvas`**

- 범위: 마이그레이션 `20261211000201`~`…299`, pgTAP `30`~`39`.

1. **캔버스 PoC 게이트**(8.3). 결과를 8.3에 기록하고 오너에게 보고한다. 실패하면 캔버스는 보류하고 2~3을 진행한다.
2. 이슈(7장): 표, RPC, 훅 본문, `close_build_v2`, 보드, 백로그, 상세, 필터, 기획 연결, 담당자 교체.
3. 드래그 정렬(6.4).
4. 캔버스(8장).
5. UI(16.9 B 칸).

### 13.7 완료 조건 (레인 공통)

- 모든 테스트가 통과하고 `tsc` 오류 0, `check-secrets` 통과.
- 레인 혼자, 그리고 합친 뒤 모두 통과.
- 스크린샷을 남긴다.
- 이 문서에 "설계와 다르게 한 점"을 추가한다.
- commit, push, PR은 오너 지시를 따른다.

---

## 14. 열린 질문과 결정

| 번호 | 질문 | 상태 | 내용 |
| --- | --- | --- | --- |
| Q1 | AI 읽기 범위 | **[결정]** | 팀원과 같은 전체. 위임자 비활성·강제 교체·강등 시 AI 읽기·쓰기 즉시 차단(4.3). *검토된 다른 안*: 위임 문서·빌드 범위만(범위 테이블 + 모든 RLS·Storage·검색·이력에 범위 검사). 민감 문서가 생기면 이후 재검토 |
| Q2 | AI 댓글 | [잠정] | 금지(`require_human`) |
| Q3 | 템플릿 위치 | [잠정] | 앱 번들 |
| Q4 | viewer 이슈 권한 | [잠정] | 생성·댓글·상태(담당·보고·자기 배정)·본인 이슈 필드. 빌드 이동·기획 연결은 editor(7.4) |
| Q5 | 스프린트 | [잠정] | 빌드 = 스프린트, 완료·이관 원자화(7.5) |
| Q6 | 워크플로 | [잠정] | 고정 5상태 + 전이표 + `closed_at`(7.3) |
| Q7 | 캔버스 라이브러리 | [잠정] | Excalidraw 조건부, PoC 게이트(8.3) |
| Q8 | 캔버스 동시 편집 | [잠정] | 3분 임대 + 60초 갱신 + 토큰·세대·base 검사(8.4) |
| Q9 | 외부 이슈 링크 | [잠정] | 항목·이슈당 HTTPS URL·키 각 1개 |
| Q10 | 마크다운 임대 | [잠정] | 강제 없음, 안내만 |
| Q11 | 직군 없는 사용자 알림 | **[결정]** | 자기 관련 알림만(5.2). *검토된 다른 안*: 모든 직군 알림 수신(누락은 적지만 알림 과다) |
| Q12 | 0단계 담당 | **[결정]** | Codex. 13.2가 작업 지시서. *검토된 다른 안*: 작업 트리를 만든 Claude가 마무리 |
| Q13 | Auth 최소 비밀번호 10 | 오너 작업 | 배포 전 대시보드에서 변경, 기존 8자 계정 로그인 확인 |
| U1~U5 | UI | **[결정]** | 16.10 |

---

## 15. 오너 작업

1. Supabase Auth 최소 비밀번호 길이를 10으로 한다(Q13).
2. 0단계를 합친 뒤 원격 `db:push`를 승인하고, 바로 **`admin-reset-password`를 재배포**한다(3.2). 그 사이 재설정은 거절된다.
3. 캔버스 켜기 순서(9.2): 앱 N 배포 → `min_app_version` → `features.canvas`.
4. AI 계정을 승인하고 위임자를 지정한다. 각 PC에서 `login`과 MCP 등록을 한다(4.9). 엄격 격리가 필요하면 별도 Windows 사용자를 쓴다(4.1).
5. 백업:
   - 백업 암호를 자격 증명 관리자로 옮긴다.
   - `SUPABASE_DB_CA` 인증서를 설정한다(3.4).
   - 기존 평문 백업을 이행하고 복구 훈련을 한다(3.3).
6. 외부 서비스 가입·토큰 발급은 필요 없다.

---

## 16. UI 리디자인

- 참고 이미지는 `docs/design-ref/reference-dashboard.png`다. **스타일만** 참고하고, 로고·제품명·문구·아이콘 그림은 쓰지 않는다.
- 스타일 요점:
  - 회백색 바탕 위에 큰 라운드 흰 카드. 테두리는 얇게, 그림자는 부드럽게.
  - 청록 그라데이션 강조 카드 1장.
  - 상단 알약형 탭(선택 탭은 남색 채움), 왼쪽 아이콘 레일.
  - 굵은 인사 제목과 회색 부제, 작은 상태 배지.
  - 알약형 버튼(주 버튼은 청록).
  - 영역 차트·도넛 차트, 밝음/어두움 전환.

### 16.1 디자인 토큰 (`app/src/styles/tokens.css`, 0단계)

| 토큰 | 밝음 | 어두움 | 용도 |
| --- | --- | --- | --- |
| `--bg` | `#EEF0F4` | `#0E1117` | 창 바탕 |
| `--surface` | `#FFFFFF` | `#171B23` | 카드 |
| `--surface-2` | `#F6F7F9` | `#1E232D` | 카드 안 구역, 표 머리, 보드 열 |
| `--line` | `#E5E7EB` | `#2A303B` | 테두리 |
| `--text` | `#161A24` | `#E8EBF0` | 본문 |
| `--muted` | `#6B7280` | `#9AA3B2` | 부제 |
| `--navy` / `--on-navy` | `#1C1F3B` / `#FFFFFF` | `#E8EBF0` / `#0E1117` | 선택 탭, 진한 보조 버튼 |
| `--accent` | `#1F8A78` | `#3CC2AA` | 주 버튼, 링크 |
| `--accent-strong` | `#17705F` | `#5ED3BE` | 눌림 |
| `--accent-weak` | `#E2F4F0` | `#16332E` | 연한 배경 |
| `--accent-grad` | `linear-gradient(135deg,#5CC3AF 0%,#2A9381 55%,#1F7D6D 100%)` | `linear-gradient(135deg,#2F8C7C 0%,#1E6B5E 100%)` | 강조 카드 |
| `--ok`/`--ok-bg` | `#16A34A`/`#E4F6EA` | `#4ADE80`/`#12301E` | 성공·확정 |
| `--danger`/`--danger-bg` | `#DC2626`/`#FDECEC` | `#F87171`/`#3A1717` | 실패·충돌 |
| `--warn`/`--warn-bg` | `#B45309`/`#FFF4E0` | `#FBBF24`/`#3A2A0E` | 초안·경고 |
| `--info`/`--info-bg` | `#2563EB`/`#E8EFFD` | `#7AA7FF`/`#172340` | AI·정보 |
| `--chart-1..5` | `#2A9381` `#6CC5B4` `#3B6FD8` `#9AB4F0` `#C9CED8` | 밝기 올린 같은 색 | 차트 |
| 직군 | 기획 `#7C5CD6`, 개발 `#2F7DE1`, 3D아트 `#D9822B`, 공통 `#7D8696` | 밝기 올림 | 칩 |

- **대비**: WCAG AA 이상. `scripts/check-contrast.mjs`(Vitest)로 검사한다. 그라데이션 위 흰 글자는 굵은 16px 이상에만 쓴다.
- **라운드**: `--r-sm 8`, `--r-md 12`, `--r-lg 16`, `--r-card 20`, `--r-xl 24`, `--r-pill 999`.
- **간격**: `--sp-1..8` = 4·8·12·16·20·24·32·40.
- **그림자**:
  - `--shadow-card`: `0 1px 2px rgba(16,24,40,.04), 0 6px 20px rgba(16,24,40,.06)`. 어두움 모드에서는 그림자 대신 테두리만 쓴다.
  - `--shadow-pop`: `0 12px 32px rgba(16,24,40,.14)`.
  - `--focus`: 3px 링.
- **글꼴**:
  - 본문: **Pretendard Variable**(SIL OFL 1.1, 재배포 가능). 공식 단일 가변 WOFF2를 앱에 포함하고 `font-src 'self'`로 둔다. 캔버스 PoC의 한글 글꼴도 같은 파일을 쓴다. NSIS 실측은 글꼴 제외 1,469,607 B, 포함 3,542,726 B로 약 1.98 MiB 증가했다.
  - 코드: D2Coding(OFL) 또는 Consolas.
  - 크기: 12/13/14(본문)/16/20/28/32. 인사 제목은 28~32px·700·자간 -0.02em. 숫자는 `tabular-nums`.
- **어두움 모드**:
  - `<html data-theme>`. 기본은 시스템 설정이다 [결정 U2].
  - 상단 바의 해/달 토글로 바꾸고 `localStorage` `ui-theme`에 저장한다. 저장에 실패해도 동작한다.
  - 마크다운, diff, 코드, 차트, Excalidraw(`theme` prop)가 모두 따른다. 첨부 이미지는 반전하지 않는다.
- **아이콘**: `lucide-react`(ISC).

### 16.2 레이아웃 셸 (0단계) [결정 U1, U5]

```
┌──────────────────────────────────────────────────────────────────────┐
│ [로고] (홈)(빌드)(기획서)(보드)(이력)        [검색] [☀/☾] [🔔] [나] │
├────┬──────────────┬──────────────────────────────────────────────────┤
│레일│  계층 패널    │  본문 (카드 그리드)                               │
│56px│  260px, 접기  │                                                  │
└────┴──────────────┴──────────────────────────────────────────────────┘
```

- **상단 탭**: 홈, 빌드, 기획서, 보드, 이력.
  - 캔버스는 기획서의 한 종류라 탭이 따로 없다.
  - 선택 탭은 `--navy`로 채운다.
  - 1100px보다 좁으면 이름을 줄이고, 더 좁으면 "더보기"로 넘긴다.
  - 단축키 Ctrl+1~5.
- **레일**: 검색(Ctrl+K), 미배정, 내 할 일, 알림. 아래쪽에 관리, 내 정보, 로그아웃.
- **계층 패널**:
  - 기존 트리를 옮긴다. 빌드·기획서·보드 탭에서만 보이고 홈·이력에서는 숨긴다.
  - 접힘 상태는 탭별로 `localStorage`에 둔다.
  - 트리(`Sidebar.tsx`)는 B 소유다. 배지는 `TreeBadgeProvider`를 통해 A가 공급한다.
- **경고 띠**: 오프라인, 정지, 구버전, 백업, 사용량 단계를 셸 위 둥근 띠로 보여 준다.
- 레인이 메뉴를 더할 때는 `nav/laneA.tsx`, `nav/laneB.tsx`에만 넣는다.

### 16.3 홈 대시보드

머리: "안녕하세요, ○○님" 아래에 "0.0.3 마감까지 D-5 · 확인할 변경 3건 · 내 이슈 4건". 오른쪽에 검색 아이콘과 주 버튼을 둔다. 주 버튼은 editor면 [새 기획서], viewer면 [새 이슈]다.

| 위치(12열) | 카드 | 내용 | 데이터 | 레인 |
| --- | --- | --- | --- | --- |
| 1행 왼쪽 4열 | 현재 빌드(청록 강조) | 이름·상태, 진행률, 완료/전체, D-day, 직군별 미완료, [보드 열기] [빌드 보기] | `get_home()` | A |
| 1행 가운데 3열 | 내 할 일 / 확인 대기 | 내 미완료 이슈 + 마감 지남 / 확인할 재고정·확정 수 | `get_issue_stats`(B), acks(A) | B / A |
| 1행 오른쪽 5열 | 최근 변경 | 시각, 코드, 동작, 사람, 상태 배지(확정 녹, 초안 주황, AI 파랑, 충돌·삭제 빨강) | `get_home()` | A |
| 2행 왼쪽 7열 | 빌드 흐름(영역) | 일별 누적 완료 항목·완료 이슈 | `get_dashboard_series` | A |
| 2행 오른쪽 5열 | 이슈 상태(도넛) | 5상태 비율, 완료 %, 진행·리뷰·마감 지남 | `get_issue_stats` | B |
| 3행 | 미해결 질문, AI 초안 대기, (관리자) 백업·사용량 | 작은 카드 | | A |

- viewer는 내 할 일과 확인 대기를 앞에 둔다. 관리자는 운영 카드가 추가된다.
- 새로 고침은 `get_sync_state`가 알려 주는 변경 종류에 따른다.
- 완료 이슈 계열은 `change_log`의 `issue_move`(after.status = done)를 센다. B를 합치기 전에는 0이다.

### 16.4 공통 컴포넌트 (0단계, `app/src/components/ui/`)

- 컴포넌트:
  - 카드: `Card`, `AccentCard`.
  - 버튼: `Button`(primary/dark/ghost/danger, 알약), `IconButton`.
  - 탭: `PillTabs`, `Segmented`.
  - 표시: `Badge`, `Chip`, `Avatar`, `ProgressBar`, `StatNumber`, `DataTable`, `EmptyState`.
  - 겹침: `Dialog`, `Drawer`, `Menu`, `Tooltip`.
  - 기타: `ThemeToggle`.
- 기존 toast와 확인 대화상자를 이 위로 옮긴다.
- 컴포넌트마다 렌더 테스트를 둔다.

### 16.5 화면별 적용 (13.3 소유와 일치)

| 화면 | 방침 | 레인 |
| --- | --- | --- |
| 빌드 목록·상세 | 빌드 카드(상태, 진행률, D-day). 상세는 머리 카드 + 카테고리별 `DataTable` | B(내보내기 버튼은 A 슬롯) |
| 기획서 목록 | 패널 + 카드/목록 전환, 종류 아이콘, 초안·AI 배지 | B |
| 문서 만들기 | 템플릿 카드 그리드 + 종류 선택 | 틀 0단계, 옵션 A·B |
| 기획서 보기 | 읽기 카드(최대 860px, 16px, 줄높이 1.7), 오른쪽 패널 카드 3장, 초안 띠 | 틀·패널 A, 본문 B |
| 편집·비교 | 카드 안 2분할, diff 색 토큰 | 마크다운 A, 캔버스 B |
| 캔버스 | 전체 폭, 패널 자동 접기, 알약 도구 막대, 테마 동기화, 아바타 핀 | B |
| 보드 | 열 `--surface-2` 라운드 20, 이슈 카드 라운드 12, 드래그 중 `--shadow-pop` | B |
| 이슈 상세 | `Drawer`, 필드 2열, 댓글·이력 탭 | B |
| 항목 | 머리 카드 + 고정 리비전 + 확인 + `ItemExtrasB` | A |
| 이력 | `DataTable` + 필터 | A |
| 관리 | `DataTable`, 게이지 3개(DB, Storage, 전송량 근사) | A |
| 인증 화면 | 가운데 카드 + 청록 패널(팀 로고만) | A |
| 알림함 | 팝오버 카드 | A |

### 16.6 차트 라이브러리

| 후보 | 라이선스 | 크기(대략) | 판단 |
| --- | --- | --- | --- |
| **직접 SVG + `d3-shape`** | ISC | 약 10KB | **추천**. 차트 3종(도넛, 영역, 진행률)뿐이고 토큰을 그대로 따름 |
| Recharts | MIT | 100KB 이상 | 5종 이상이 되면 재검토 |
| Chart.js | MIT | 약 70KB | 캔버스 렌더라 CSS 변수 연결이 따로 필요 |
| ECharts | Apache-2.0 | 수백 KB | 과함 |

차트마다 `role="img"`와 요약 `aria-label`을 달고 [표로 보기]를 둔다.

### 16.7 이행 순서

1. **R0 (0단계)**: 토큰, 글꼴, 어두움 모드를 넣는다. 기존 변수(`--accent`, `--panel`, `--radius` 등)는 새 토큰의 **별칭**으로 남겨 기존 화면이 깨지지 않게 한다.
2. **R1 (0단계)**: 공통 컴포넌트.
3. **R2 (0단계)**: 셸. 경로는 그대로 둔다(딥링크·공유 코드 유지).
4. **R3 (0단계 틀 + 레인 카드)**: 홈.
5. **R4 (레인)**: 화면별 적용. 전/후 스크린샷을 `docs/screenshots/v2/ui/`에 둔다.
6. **R5 (B 합친 뒤 1회, 오너가 담당 지정)**: 별칭 변수, 옛 클래스, `styles.css`를 지운다.

### 16.8 CSS 파일 구성

- 0단계: `styles/tokens.css`, `styles/base.css`, `styles/shell.css`, `components/ui/*.css`. 기존 `styles.css`(281줄)는 이 파일들로 나눈 뒤 **수정 금지**이고, R5에서 지운다.
- 레인 A는 `styles/laneA/*.css`나 화면 옆 파일, 레인 B는 `styles/laneB/*.css`나 화면 옆 파일을 쓴다.
- 클래스 접두어:

| 단계 | 접두어 |
| --- | --- |
| 0단계 | `ui-`, `shell-` |
| 레인 A | `a-` |
| 레인 B | `b-` |

- 전역 선택자(태그 선택자 등)는 0단계만 쓸 수 있다.

### 16.9 레인 배분

| 단계 | UI 작업 |
| --- | --- |
| 0단계 | R0~R2, 대시보드 틀·카드 슬롯, 문서 만들기 틀, CSS 분리, 대비 검사, `lucide-react`·`d3-shape` |
| 레인 A | 홈 A 카드, `get_dashboard_series`, 기획서 보기 틀·패널, 마크다운 편집·비교, 항목, 이력, 관리, 인증, 알림함, 확정 대화상자 |
| 레인 B | 홈 B 카드, `get_issue_stats`, 빌드 목록·상세, 기획서 목록, 계층 패널 트리, 보드·백로그·이슈 상세, 캔버스 |

### 16.10 UI 결정 [결정: 추천안 확정]

| 번호 | 결정 |
| --- | --- |
| U1 | 탭 = 주요 영역 5개, 레일 = 전역 도구 |
| U2 | 기본 테마는 시스템 설정 |
| U3 | 강조색 청록. 바꿀 때는 `--accent` 계열만 |
| U4 | 글꼴 포함(설치 파일 1~2MB 증가 허용, 실측 기록) |
| U5 | 홈·이력에서는 계층 패널 숨김 |

---

## 17. 리뷰 반영 내역 (v2.0 → v2.1)

### 17.1 반영

| 지적 | 리뷰어 | 반영 위치 |
| --- | --- | --- |
| B4 원자성·동시성·구형 Edge 혼용·스냅샷 없는 사용자·복원본 | Codex(차단) | 3.2 |
| `app.is_admin`이 강제 교체 관리자를 허용 | 두 리뷰(차단) | 3.2, 4.3 |
| AI 권한: `update_my_profile`·`record_backup` 우회, `is_member`·`my_role` 위임자 미검사, 강등 시 상승, 캔버스 쓰기, 직접 SELECT·Storage | 두 리뷰(차단) | 4.3 |
| AI ↔ 사람 역할 전환으로 브리지 JWT 승격 | Codex | 4.2 |
| 위임 FK·본인·AI 간 위임 거부 | Codex | 4.2 |
| `ai_delegator` 불변 트리거 열 목록 | Codex | 4.4 |
| `01_permissions`에 `public` RPC 허용 목록 없음 | 두 리뷰 | 4.3, 13.2 |
| 오버로드 모호성, 구버전 앱 canvas 쓰기, 뷰 kind, 실제 PostgREST 검증 | Codex(차단), Antigravity | 1장, 9.1~9.2 |
| 빌드 완료·삭제·이관·항목 삭제와 이슈, 동결 규칙 불일치 | 두 리뷰(차단) | 7.5 |
| 백로그·에픽 허용 조합, 기준 우선순위 | Codex | 7.1 |
| 캔버스 임대 토큰·세대·release·DB 시각·저장 트랜잭션·절전·409 로컬 초안 | 두 리뷰 | 8.4 |
| 버전 없는 캔버스 참조로 과거 빌드 외관이 바뀜 | Codex(차단) | 8.5 |
| Excalidraw React 19·한글 폰트·CSP·att strip/hydrate·다른 문서 이미지·수용 기준 | 두 리뷰 | 8.1~8.3 |
| `att:` 전체 텍스트 검색 오탐 | Codex | 8.2 |
| 썸네일 지연 렌더·`blob:`·캐시 키 | 두 리뷰 | 8.5 |
| `search()` 실행 중 JSON 파싱 | Antigravity | 8.2 `search_text` |
| Egress 5GB 누락 | 두 리뷰 | 12.2 |
| DB 추정이 평균값 | 두 리뷰 | 12.3 |
| 브리지 토큰 회전 경합·청크·이름 공간·URL 고정·비밀 미노출·격리 한계 | 두 리뷰 | 4.1 |
| `request_id` 유니크·내용 검증·조회 순서·집계 잠금 | 두 리뷰 | 4.4 |
| `ai_save` 액션 혼선, DB 크기 캐시 표 | Antigravity | 4.4, 9.4 |
| `check-secrets` 브리지 검사 | Antigravity | 4.1 |
| issue 권한·허용 키·담당자 검사 | 두 리뷰 | 7.2, 7.4 |
| `issue_spec_links.revision_id` 모순 | 두 리뷰 | 7.2 |
| `closed_at` | 두 리뷰 | 7.2 |
| 순서 키 과설계·동시 드래그 | 두 리뷰 | 7.6 |
| 대량 보드 로딩 | Codex | 7.7 |
| 라벨 정규화·GIN | Antigravity | 7.2 |
| 레인 파일 충돌(DiffPage, DocsPage 모달, BuildDetailPage, ItemPage, DocEditPage, CommandPalette, styles, get_usage_admin, 06 plan) | 두 리뷰 | 13.3, 11장 |
| 0단계 계약 누락(뷰, approve 위임, 댓글 이슈 대상, 이벤트 타입) | 두 리뷰 | 9.4, 13.4 |
| 머지 순서 역전 절차 | Antigravity | 13.1 |
| doc_links PK와 NULL 버전 | Codex | 5.4 |
| 댓글 대상·부모·핀 DB 강제 | Codex | 5.3 |
| 고아 정리 상호 배제·재시도 | Codex | 5.5 |
| 알림 수신자 검사·멘션 ID·스냅샷·워터마크 | Codex | 5.2 |
| 열람 확인 분모·repin 경쟁 | Codex | 6.1 |
| 내보내기 스냅샷·캔버스·누락 첨부·50MiB | Codex | 6.2 |
| 오프라인 콜드 스타트·401·캐시 필드 | Codex | 6.6 |
| B5 탭 초기화·저장 후 확정 | 두 리뷰 | 3.1 |
| B6 200건 의존·분기·정규식 | 두 리뷰 | 3.1 |
| B12 열람 vs 쓰기 | 두 리뷰 | 3.1 |
| B15 띠 조건 | Antigravity | 3.1 |
| B2 editor 복구 권한 | Codex | 3.1 |
| B3 목록·scrypt·원자적 게시·이행·text[] | 두 리뷰 | 3.3 |
| B10 공통 연결·sslmode·예약 실행 키링 | 두 리뷰 | 3.4 |
| B11 기본값 잔존·빌드 강제 | 두 리뷰 | 3.5 |
| B19 두 곳 | Codex | 3.1 |
| 사소: plainPaste, 표 중복 키·칸 잘림, 버그 ID 주석, AI 이름 배지 | 두 리뷰 | B23, B24, 2.2, 4.2 |
| tsc 3건 | 두 리뷰 | 2.2, 13.2 |
| UI 스타일 분리·레인 배분 | 코디네이터 | 16.8, 16.9 |
| 0단계 인계 사항 | 오너 | 2장, 13.2 |

### 17.2 다르게 반영하거나 반영하지 않은 것

| 지적 | 처리 | 이유 |
| --- | --- | --- |
| AI 읽기를 위임 범위로 제한(Codex Q1) | 미반영 | 오너 결정 Q1(전체). 위임자 상태 즉시 차단은 반영 |
| 직군 없는 사용자 전체 알림(Antigravity Q11) | Codex 안으로 | 오너 결정 Q11 |
| 0단계 담당 Claude(두 리뷰) | 미반영 | 오너 결정 Q12(Codex). 13.2를 인계 지시서로 작성 |
| `fractional-indexing` + 클라이언트 rank | 미반영 | 숫자 중간값 + 열 직렬화가 더 단순(7.6) |
| 업로드 원자적 예약(Codex) | 축소 | 구버전 앱 업로드 흐름이 깨진다. 등록 시 예산 검사 + 고아 정리로 대신(12.3). 구버전 지원을 끝낸 뒤 재검토 |
| 썸네일 서버 저장 | 이후 확장 | Storage 절약. 고정 장면으로 다시 만들 수 있음 |
| 이슈 설명 64KiB | 16KiB로 축소 | 최악값 예산(12.3) |


### 17.3 0단계 구현에서 조정한 점

- B4에서 유효한 pending 요청은 두 번째 시작을 거부한다. 응답 유실에 대비해 15분 지난 요청은 새 시작이 실패 상태로 닫는다. Auth 호출 결과가 분명하지 않으면 pending과 차단을 유지한다.
- v1 `v_build_items.kind`가 항목 종류로 이미 쓰여 문서 종류는 `document_kind` 열로 추가했다. 확정본 캐시가 초안 제목을 저장하지 않도록 `v_documents.latest_published_title`도 끝에 추가했다.
- 기존 1차 스키마에는 이력 action CHECK가 없었다. 공통 마이그레이션에 기존 동작과 9.4절의 레인 동작을 허용하는 CHECK를 만들었다.
- Tauri wrapper가 프로젝트별 CSP를 `--config`로 넘기고 `beforeBuildCommand`에서 URL과 wrapper 사용을 검사한다. 개발 DB의 마이그레이션 적용은 공통 TLS 연결 모듈을 쓰는 Node 스크립트가 담당한다.
- DB가 바뀌지 않은 백업은 암호화된 원본 폴더를 참조한다. 전체·DB 전용 모두 기록용 백업 계정이 필요하다. 참조가 있는 백업은 원본을 함께 보관한다.
- Pretendard 동적 서브셋의 NSIS 증가분은 2,998,582 B였다. 전체 한글 범위를 가진 upstream 단일 가변 WOFF2로 약 1.98 MiB까지 줄였다.
- 밝은 테마의 글자·상태 및 강조 카드 그라데이션을 WCAG AA 기준에 맞게 조정했다. 대비 측정에서 가장 낮은 본문 쌍도 4.5:1을 넘었다.

### 17.4 레인 A 구현에서 조정한 점

- 알림 수신자는 이력 추가 트리거에서 스냅샷한다. 1차 앱의 확정·재고정 RPC도 같은 규칙을 적용한다. `common` 항목은 직군이 설정된 활성 사람 멤버 전원이 대상이다. 새 알림은 마이그레이션 이후의 이벤트에서 생성된다.
- 고아 Storage 객체와 첨부 행을 먼저 선점한다. 앱은 Storage API로 삭제하고 DB에서 객체가 사라진 뒤 행을 지운다. 미등록 객체 선점은 24시간 유효한 운영 상태다. 선점이 만료된 등록 첨부의 객체가 남아 있다면 다시 문서에서 참조할 수 있다.
- 문서 링크는 마이그레이션에서 기존 마크다운을 역산한다. 레인 A 이전 백업을 복원할 때도 링크를 다시 계산한다.
- 오프라인의 확정본·고정본 읽기에는 0단계 캐시를 사용한다. 댓글, 알림, 역참조, 열람 확인, 내보내기는 온라인에서 사용한다.
- 빌드 내보내기의 PDF 경로는 HTML 미리보기의 인쇄다. 레인 A 단독 앱에서는 고정 캔버스 판을 앱에서 여는 카드로 넣는다. 고정 캔버스 PNG를 삽입하는 렌더러 연결은 레인 B 통합 때 다룬다.
- 원격 Auth·PostgREST와 Storage API 쓰기 검증은 개발 DB 통합 뒤 실행한다. 로컬 브리지 계약 테스트는 실제 마이그레이션의 RPC를 AI 권한으로 호출한다. 레인 A 화면은 로컬 예시 데이터로 촬영했다. [레인 A 스크린샷](screenshots/v2/laneA/)

### 17.5 레인 B 구현에서 조정한 점

- PoC 실측(5,000 요소 JSON = 2.46 MiB)을 반영해 캔버스 장면 원문 상한을 512 KiB에서 3 MiB로 상향하고, DB 압축 용량은 `save_document_v2`의 전역 150MB `pg_column_size` 예산으로 강제했다(8.2, 8.3, 12.3).
- `app.save_document_core`를 건드리지 않으면서 8.4절의 단일 트랜잭션 임대 검증을 구현하기 위해 `public.save_document_v2(jsonb)`에서 `kind = 'canvas'`일 때 임대 토큰·세대 확인(만료 후 미인수 시 자동 연장)과 150MB 예산을 먼저 검사한 뒤 `app.save_document_core`를 호출한다.
- `public.edit_leases`는 `token` 열을 제외한 열에만 `authenticated` SELECT 권한을 부여해 `v_edit_leases`로 보유자·만료 시각을 안전하게 읽으면서 임대 토큰이 타 사용자에게 노출되지 않게 했다.
- 공통 파일 `app/src/pages/DocEditPage.tsx`에 캔버스 문서일 때 전체 폭 `DocEditor`로 바로 위임하는 1줄 분기를 추가했다(`save_document` v1 호출 및 마크다운 전용 도구 막대 충돌 방지).
- `supabase/tests/12_comments.test.sql`의 11번 줄은 0단계 훅 교체 전 `PT422`만 허용하던 단언을 레인 B 훅 교체 후(`PT404`)와 양립하도록 `in ('PT422', 'PT404')`로 완화했다.

### 17.6 통합 검증에서 조정한 점

- Markdown과 HTML/PDF 내보내기는 빌드 스냅샷에 저장된 리비전 ID로 캔버스를 불러와 PNG를 삽입한다. 렌더링 실패와 첨부 없는 내보내기에는 해당 확정본 링크를 남긴다.
- 이슈 댓글이 작성자를 제외하고 이슈 보고자에게 알림을 만드는 것을 레인 통합 pgTAP과 개발 PostgREST에서 확인했다.
- 개발 PostgREST의 안전 갱신 정책을 충족하도록 301 마이그레이션에서 첨부 등록과 고아 정리의 사용량 캐시 갱신을 `id = 1` 행으로 제한했다. 실제 Storage 업로드·다운로드·등록 및 설치판 화면을 확인했다. [0.2.0 설치판 화면](screenshots/v2/release/)
