# 기획툴 AI용 CLI 설계 (DESIGN-ai-cli)

- 버전: **v1.0** (2026-12-09). v0.1(618817c)에 검토 2건(Codex, Gemini, 둘 다 "읽기 코어 진행 가능, 쓰기는 차단 사항 반영 후")과 오너 결정을 반영했다. 반영 내역은 14장에 있다.
- 기준: `main` de2c650(v0.4.0), 마이그레이션 34개(`20261209000001`~`20261212000014`).
- 오너 요청: "AI가 작업하기 편하게 CLI 환경을 만들고, AI가 모든 기능을 제어·편집할 수 있게."
- 표기: **[결정]** 오너 결정, **[기존]** 이미 배포된 규칙(바꾸지 않음), **[제외]** 의도적으로 하지 않음.

---

## 0. 요약

1. **명령은 `planningtool`(별칭 `pt`)이다.** 저장소 안 `cli/`의 Node 프로그램이고 `npm link` 또는 `.cmd` 심으로 설치한다 [결정 O4·O5].
2. **명령 정의는 레지스트리 한 곳에 둔다.** CLI 파서, `pt help --json`, MCP 도구, 에이전트 안내 문서가 모두 여기서 나온다.
3. **앱의 서버 기능 전부를 명령으로 대응한다**(8장). 데스크톱 전용 기능은 대응·제외를 표로 밝힌다(8.19).
4. **AI 계정은 관리자 기능까지 모든 기능을 쓸 수 있다** [결정 O1·O2]. 능력(capability) 단위로 부여하고 기본은 전부 부여한다. 관리자가 회수할 수 있다. AI가 한 모든 쓰기는 `change_log`에 AI 행위자, `by_ai`, 위임자로 남는다.
   - 서버 구현은 **쓰기 RPC 입구 게이트**다. 기존 공개 함수를 이름·인자는 그대로 두고 얇은 래퍼로 감싼다. 래퍼가 능력·한도·영수증을 검사한 뒤 원래 함수(`app.<이름>__core`)를 부른다. 같은 트랜잭션 동안 AI의 실효 역할을 위임자의 역할로 올려 내부 `my_role()`·`require_*` 분기가 그대로 동작하게 한다(5.4).
   - 사람에 대한 동작은 바뀌지 않는다. 0.4.0 앱은 그대로 쓴다.
5. **사람 계정으로 로그인한 CLI를 AI가 써도 된다** [결정 O3]. 그 사람 권한으로 동작하고 이력에 `via: cli`, 에이전트 이름을 남긴다.
6. **로그인은 앱 승인이 기본이다** [결정 O6]. 설치된 앱에 로그인돼 있으면 앱의 승인 창으로 CLI가 자기 세션을 받는다. 비밀번호 로그인은 대체 수단이다.
7. **출력은 `pt.v1` JSON 봉투가 기본이다.** `exit === 0 ⇔ ok === true`가 항상 성립한다. 같은 요청의 재시도는 성공(`duplicate: true`)이다.
8. **MCP는 위험 등급별 도구로 나눈다**: `pt_describe`, `pt_query`(R), `pt_mutate`(W), `pt_danger`(D), `pt_admin`(A). D·A는 `destructiveHint`로 항상 클라이언트 승인 대상이다 [결정 O9].
9. **`tools/ai-bridge`는 지금 삭제한다** [결정 O8]. 공존 단계가 없으므로 키링·잠금 충돌 문제가 없다.

---

## 1. 목표·사용자·범위

### 1.1 사용자

| 사용자 | 인증 | 권한 |
| --- | --- | --- |
| AI 에이전트(전용 AI 계정) | AI 계정 비밀번호 로그인 | 부여된 능력 안에서 위임자 역할(admin 또는 editor)로 동작 |
| AI 에이전트(사람 세션) | 사람이 로그인한 프로필 | 그 사람 권한 그대로. 이력에 `via.agent` |
| 사람 | 앱 승인 로그인 또는 비밀번호 | 자기 역할 그대로 |

### 1.2 왜 CLI이고 MCP도 내는가

- CLI가 기본이다. 모든 에이전트가 셸을 쓰고, 파일을 매개로 편집(pull → 편집 → push)하면 본문을 도구 인자로 싣는 것보다 토큰이 적다. 사람이 같은 명령으로 재현할 수 있다.
- MCP도 같은 코어 위의 얇은 어댑터로 낸다. 명령 전부를 각각 도구로 내지 않고 위험 등급별 범용 도구 5개만 낸다(10.3).

### 1.3 범위 밖 [제외]

- DB URL·secret이 필요한 운영: 마이그레이션 적용, 백업·복구, `app.bootstrap_admin`, 시드.
- 캔버스 PNG 렌더링(브라우저 필요). 빌드 내보내기의 캔버스는 JSON으로 낸다.
- 상주 연결. 앱은 알림용 Realtime을 쓰지만(v0.3.4), CLI는 실행할 때 `get_sync_state`로 확인한다.

---

## 2. 기존 상태와 삭제

- `tools/ai-bridge`(명령·MCP 도구 7개, AI 계정 전용, 마크다운 초안만)는 이번 작업에서 삭제한다. 함께 정리하는 것:
  - `scripts/check-secrets.mjs`·`scripts/lib/secrets.mjs`의 브리지 검사 → `cli/**` 검사로 바꾼다.
  - README의 브리지 안내 → CLI 안내로 바꾼다. `docs/DESIGN-v2.md`는 이력 문서이므로 "v0.5.0에서 `cli/`로 대체" 한 줄만 단다.
  - 의존성 `@modelcontextprotocol/sdk`, `@napi-rs/keyring`은 새 CLI가 쓰므로 유지한다. 브리지 전용이던 `wincred.ps1`은 지운다.
- 서버의 AI 규칙(`app.principal()`의 위임자 조건, `ai_drafter` 역할, `is_ai` 불변, 문서 저장 한도)은 유지하고 그 위에 능력 모델을 더한다.

---

## 3. 구조

```
cli/src/registry ── 명령 정의(이름, zod 입력, 위험 R/W/D/A, 능력, 사람 조건, 예시, 처리기)
   ├─ CLI 파서·표 출력 (bin/planningtool.mjs, bin/pt.mjs)
   ├─ MCP 어댑터 (pt mcp serve)
   └─ help --json · AGENTS 문서
cli/src/core ── 세션(@napi-rs/keyring, 갱신 잠금), api(rpc/select/storage/edge, 오류 정규화, 헤더),
                봉투·종료 코드·커서·요청 ID·확인·속도 제한·감사·캐시·전송량
cli/src/edit ── 머리말, 블록 분해·패치, 3방향 병합, 캔버스 검사·비교, 표·DataTable
        │ publishable 키 + 사용자 JWT + 헤더 x-pt-client / x-pt-request-id / x-pt-input-hash
        ▼
Supabase PostgREST·Auth·Storage·Edge (RLS, SECURITY DEFINER RPC, 쓰기 게이트)
```

- 처리기는 RPC·뷰 호출과 순수 모듈만 쓴다. 권한은 서버가 판정한다. 레지스트리의 능력·역할은 안내용이다.

---

## 4. 형태

### 4.1 배포 [결정 O4·O5]

- `cli/`를 vite(SSR 번들)로 `cli/dist/pt.mjs` 한 파일로 만든다. 순수 JS 의존성은 번들에 넣고, 네이티브 모듈(`@napi-rs/keyring`)만 외부로 둔다.
- 설치(0.5.1, 팀원): 앱 설치 파일에 `bin\pt.exe`(Node SEA, `scripts/build-cli-sea.mjs`)·`keyring.node`·`planningtool.cmd`가 들어간다. NSIS 훅(`src-tauri/windows/hooks.nsh`)이 설치 때 `pt.exe __path add`로 사용자 PATH에 등록하고 제거 때 해제한다. 업데이트 중 실행 중인 `pt.exe`는 `.old`로 이름을 바꿔 비켜 둔다. 앱 설치본 `pt`는 앱의 서버 URL·publishable 키를 기본값으로 넣어 `pt auth login`만으로 로그인한다. 앱 설정 → CLI 칸이 상태(Rust `cli_info`)를 보인다.
- 설치(개발자): 저장소에서 `npm.cmd ci; npm.cmd run cli:install`(`cli:install` = `cli:build` + `cli:link`; PowerShell 기본 실행 정책이 `npm.ps1`을 막으므로 `npm.cmd`). `cli:link`는 `npm link`를 쓰고 Windows에서는 npm이 만든 `pt.ps1`·`planningtool.ps1`을 지워 `.cmd`만 남긴다. 실패하면 `%LOCALAPPDATA%\PlanningTool\bin`에 `planningtool.cmd`·`pt.cmd` 심을 만들고 그 폴더를 사용자 PATH에 더한다.
- Node 22.18 이상. Windows 우선. 다른 `pt`가 PATH에 있으면 `planningtool`을 쓴다.

### 4.2 명령 체계

```
pt <리소스> <동작> [대상] [옵션]
pt doc pull DOC-42 -o specs/조사.md
pt issue list --build 0.0.4 --status todo,in_progress --assignee me
pt issue update ISSUE-311 --set priority=high --expect-version 7
```

- 대상 키: 빌드 이름(`0.0.4`) 또는 ID, `DOC-42`, `ITEM-45`, `ISSUE-311`, 사용자 `me`·UUID·표시 이름(관리자는 이메일도). 모호하면 `AMBIGUOUS`와 후보.
  - `profiles`에는 이메일이 없다. 이메일 해석은 관리자만(`list_users_admin`) 된다.
- 큰 입력: `--input <file|->`(JSON), `--body-file <file|->`(마크다운).
- 필드 수정: `--set key=value`(여러 번).

**전역 옵션**: `--profile`, `--format json|table|md`(기본 json, `PT_FORMAT`), `--fields`, `--dry-run`, `--yes`, `--reason`, `--request-id`, `--read-only`(`PT_READONLY=1`), `--agent`, `--quiet`.

### 4.3 출력 봉투 `pt.v1`

```json
{ "schema": "pt.v1", "ok": true, "command": "issue.list",
  "data": [ … ], "page": { "next_cursor": "…", "limit": 50 },
  "warnings": [], "untrusted_content": true,
  "meta": { "request_id": null, "duration_ms": 182, "cli_version": "0.5.0", "server": "<ref>.supabase.co", "profile": "ai" } }
```

```json
{ "schema": "pt.v1", "ok": false, "command": "doc.push",
  "error": { "code": "CONFLICT", "server_code": "PT409", "reason": "stale_base",
    "message": "기준 리비전 r3 이후 r4가 저장되었습니다.",
    "details": { "head_rev_no": 4, "by": "김기획", "at": "…" },
    "outcome": "not_applied",
    "next": [ { "command": "doc.pull", "args": { "target": "DOC-42", "merge": "specs/조사.md" },
                "cli": "pt doc pull DOC-42 --merge \"specs/조사.md\"" } ] },
  "meta": { "request_id": "6f1c…" } }
```

- 불변식: `exit 0 ⇔ ok: true`. 실패도 stdout에 봉투를 쓰고, stderr에는 사람용 진행 표시만 쓴다.
- `next`는 `{command, args}` 구조가 원본이고 `cli`는 따옴표 처리한 보기용 문자열이다.
- `outcome`: `not_applied`(서버가 거절), `unknown`(네트워크 실패로 결과 미확정, 확인 방법을 `next`에 둠), `applied`(성공했으나 로컬 후처리 실패).
- 필드는 서버 열 이름(snake_case). `pt.v1` 안에서는 필드 추가만 한다.
- 본문·댓글·검색 결과가 들어 있으면 `untrusted_content: true`. 토큰은 출력 전에 가린다.

### 4.4 종료 코드

| 코드 | 이름 | 뜻 |
| --- | --- | --- |
| 0 | OK | 성공. 같은 요청 재시도도 0(`data.duplicate: true`) |
| 1 | INTERNAL | 분류되지 않은 실패 |
| 2 | USAGE | 인자·입력 파일 오류, `AMBIGUOUS`, 잘못된 커서 |
| 3 | AUTH | 로그인 필요, 갱신 실패, `PT401` |
| 4 | FORBIDDEN | `PT403`, 읽기 전용 모드, 능력 없음 |
| 5 | NOT_FOUND | `PT404`, 읽을 권한 없음 |
| 6 | CONFLICT | `PT409`(`stale_base`, `lease_held`, `lease_lost`, 버전 불일치), `REQUEST_ID_REUSED` |
| 7 | LIMIT | `reason`: `rate`(`PT429`, 시간이 지나면 재시도), `storage`(`PT507`, 정리 필요), `egress`(로컬 전송량 예산) |
| 8 | INVALID | `PT422`, 로컬 검증 실패 |
| 9 | CONFIRM_REQUIRED | 비대화형에서 `--yes` 없이 D·A 명령 |
| 10 | NETWORK | 연결 실패. 쓰기면 `outcome: unknown` |
| 11 | UNSUPPORTED | `PT426`, 서버에 RPC 없음 |

### 4.5 페이지네이션

- `--limit`(기본 50, 최대 200), `--cursor`. 커서는 `{v:1, cmd, filter_hash, server, after}`를 base64url로 감싼다. 명령·필터·서버가 다르면 `USAGE`.
- `--all`은 최대 2,000행과 전송량 예산까지. 넘으면 `LIMIT(egress)`이고 마지막 커서는 `error.details.next_cursor`에 둔다.

### 4.6 dry-run

- 클라이언트 쪽이다. 입력·로컬 검증, 대상·사전 조건 읽기, 영향 조회(`get_delete_impact` 등), 보낼 RPC와 인자 요약(본문은 바이트 수·해시)을 `data.plan`에 낸다. `data.server_checked: false`.

### 4.7 멱등성

| 쓰기 종류 | 보장 | 방법 |
| --- | --- | --- |
| 게이트가 있는 RPC(모든 쓰기 RPC) | 서버 보장 | 요청 영수증(S1) |
| 문서 생성·저장 | 서버 보장 [기존 + S1] | `p.request_id`와 헤더에 같은 값을 보냄 |
| Storage 업로드 | 클라이언트 보장 | 객체 경로 UUID를 요청 ID에서 파생. 재시도 때 "이미 있음"이면 등록 단계로 진행 |
| Auth·Edge(비밀번호 재설정, 사용자 삭제, 비밀번호 변경) | 보장 안 함 | 자동 재시도 금지. 실패 시 `outcome: unknown`과 확인 명령 |

- **요청 영수증 `app.request_receipts`**: 기본키 `(actor_id, request_id)`, `op`(최상위 RPC), `input_hash`(CLI가 정규화 입력으로 계산한 SHA-256), `txid`, `entity_type`, `entity_id`, `at`.
  - 게이트가 최상위 RPC에서 한 번 넣는다. 같은 트랜잭션의 중첩 RPC는 건너뛴다.
  - 다른 트랜잭션이 같은 키를 쓰면: `op`·`input_hash`가 같으면 `PT409 {reason: "duplicate_request", entity_type, entity_id, at}`로 롤백하고, CLI는 이것을 **성공**(`duplicate: true`)으로 바꾼 뒤 대상을 다시 읽어 결과를 만든다. 다르면 `PT409 {reason: "request_id_reused"}` → 종료 6.
  - `app.log`는 같은 트랜잭션의 영수증 대상을 **마지막 로그 기준으로** 갱신한다(이관·빌드 완료처럼 하위 로그가 먼저 찍히는 RPC).
  - 7일 지난 영수증은 게이트가 조금씩 지운다. 그래서 `plan apply`는 로컬 상태 파일을 먼저 본다.
- 자동 재시도: 네트워크 오류·502·503·504에서 한 번, 같은 요청 ID로. 영수증이 보장하는 쓰기만 재시도한다.
- 무변경 사전 단락: `doc push`/`doc patch`는 결과 본문이 기준과 같으면 서버를 부르지 않는다.

---

## 5. 인증·권한

### 5.1 원칙 [기존]

- CLI는 publishable 키와 사용자 JWT만 쓴다. `service_role`·`sb_secret_`·DB URL은 코드·설정·번들에 없다. `check-secrets`가 `cli/**`를 검사한다.
- 권한은 서버만 판정한다.
- 비밀(비밀번호, 토큰, 가입 코드, 임시 비밀번호)은 argv, 환경 변수, JSON 출력, MCP 응답, 로그, 감사 파일, 캐시에 나오지 않는다. 예외는 5.5의 임시 비밀번호 전달 경로 하나다.

### 5.2 로그인 [결정 O6]

```
pt auth login --url https://<ref>.supabase.co --key sb_publishable_…   # 첫 로그인, 앱 승인
pt auth login [--profile me]           # 앱 승인(기본)
pt auth login --password --profile ai  # 비밀번호(AI 계정은 항상 이 방식)
pt auth whoami | caps | logout | status
```

**앱 승인 로그인**

1. CLI가 `127.0.0.1`(고정)의 임의 포트에 1회용 수신기를 연다. 32바이트 `state`와 페어링 코드(`ABCD-1234`)를 만들고 터미널에 코드를 보여 준다.
2. `planningtool://cli-login?port=…&state=…&code=…&server=<host>`로 앱을 연다(설치 시 등록된 딥 링크).
3. 앱은 로그인한 서버가 `server`와 같은지 확인하고, "터미널에 보이는 코드가 `ABCD-1234`와 같으면 허용" 창을 띄운다.
4. 허용하면 앱이 새 Edge Function `cli-login-link`를 자기 JWT로 부른다.
   - 함수는 `getUser`로 호출자를 확인하고, service 전용 RPC `app_cli_login_check(p_actor)`로 **DB에서** principal 조건(활성, 임시 비밀번호 아님, 사람)과 시간당 10회 한도를 검사하고 `change_log`에 `cli_login`을 남긴다.
   - 호출자 **본인** 이메일의 매직 링크 해시를 `generateLink`로 만든다(메일 발송 없음).
5. 앱(Rust 명령)이 `http://127.0.0.1:<port>/cli-login`에 **POST** `{state, code, token_hash}`를 보낸다. 주소는 127.0.0.1로 고정하고 포트만 받는다.
6. CLI는 `state`·`code`가 같고 60초 안인지 확인한 뒤 `verifyOtp({token_hash})`로 **자기 세션**을 받는다. 앱의 갱신 토큰을 나눠 쓰지 않는다.
- 앱이 없거나, 60초 안에 응답이 없거나, 비대화형이면 비밀번호 로그인으로 안내한다.

**프로필·설정**: `%APPDATA%\PlanningTool\cli.json`에 `{default, profiles: {이름: {url, key, user_id, kind: "human"|"ai", read_only}}}`. URL은 HTTPS만(로컬 시험은 `PT_ALLOW_LOCALHOST=1`일 때 `http://127.0.0.1`·`localhost`). 다른 프로젝트는 `PT_CONFIG_DIR`로 분리한다.

### 5.3 자격 증명

- `@napi-rs/keyring`(Windows 자격 증명 관리자). 서비스 `planningtool-cli`, 계정 `<host>/<user-id>`, 1,000자 청크와 임시 슬롯 전환.
- 갱신 잠금: `%APPDATA%\PlanningTool\cli-auth.lock` 배타 생성(30초 만료, 소유 PID 기록). 잠금을 잡은 뒤 키링에서 최신 토큰을 다시 읽고 갱신한다.
- 브리지가 없어지므로 이관·공존 처리는 없다 [결정 O8].
- 한계: 같은 Windows 사용자로 도는 모든 프로세스가 자격 증명에 접근할 수 있다. 사람 세션을 AI가 쓰는 것은 오너가 허용했다 [결정 O3]. 격리가 필요하면 AI를 별도 Windows 사용자로 돌린다.

### 5.4 AI 권한 모델 [결정 O1·O2]

**능력 목록** — 기본 전부 부여, 관리자가 회수.

| 능력 | 대상(요약) |
| --- | --- |
| `doc.write` | 마크다운 생성·저장, 문서 메타(`update_document_meta`, `_v2`), 이동·순서, 항목 기획서 지정·해제 |
| `doc.canvas` | 캔버스 생성·저장 |
| `doc.publish` | 확정 |
| `doc.delete` | 문서 삭제, 복원(`restore_document`, 관리자 RPC) |
| `lease` | 편집 임대 획득·갱신·해제·넘겨받기 |
| `comment` | 댓글·질문·멘션·수정·삭제·해결 |
| `issue.write` | 이슈 생성·수정·이동·빌드 지정·감시·선후행·기획서 연결, 확정본에서 일괄 생성 |
| `issue.delete` | 이슈 삭제 |
| `attachment` | 문서·이슈 첨부 업로드·등록 |
| `calendar` | 일정 생성·수정·삭제 |
| `review` | 검토 요청·취소·승인/수정 요청 |
| `ack` | 열람 확인 요청, 열람 확인 |
| `notify` | 알림 읽음, 최근 열람 기록, 알림 설정 |
| `build.write` | 빌드·카테고리·항목 생성·수정·이동·순서, 재고정, 외부 링크, 빌드 배정 |
| `build.bulk` | 이관, 일괄 재고정 |
| `build.close` | 빌드 상태·완료·삭제(`delete_build_v2`, 관리자 RPC), 카테고리·항목 삭제 |
| `admin.users` | 사용자 승인·역할·상태·삭제·비밀번호 재설정·이슈 일괄 이관(AI 계정 대상 제외) |
| `admin.settings` | 템플릿·직군·가입 코드·앱 메타 |
| `admin.ops` | 사용량·전송량·고아 정리·배지 |
| `profile` | 내 표시 이름 |

**판정 규칙**

- 실효 역할: 게이트를 통과한 AI는 그 트랜잭션 동안 **위임자의 현재 역할**(admin 또는 editor)로 동작한다. 관리자 RPC는 위임자가 관리자일 때만 통과한다. 위임자가 비활성·강제 교체·강등되면 AI는 아무것도 못 한다[기존].
- AI 계정의 능력·위임·역할·상태를 바꾸는 일(`set_ai_grants_admin`, `set_ai_delegate`, AI 대상 `set_user_role`·`set_user_status`·삭제·비밀번호 재설정)은 **사람 관리자만** 한다. AI가 자기 권한을 넓히지 못한다.
- AI는 담당자가 될 수 없다[기존 `not is_ai` 검사]. AI 프로필의 `--assignee me`는 서버가 거절한다.

**서버 구현 (S2·S4)**

```
public.<rpc>(같은 인자, 같은 기본값)      -- 래퍼: 이름·시그니처·실행 권한 그대로
  perform app.pt_gate('<rpc>');          -- ① 능력 ② AI 실효 역할 ③ AI 한도 ④ 영수증
  return app.<rpc>__core(인자…);         -- 원래 함수 본문 그대로(이름·스키마만 이동)
```

- 게이트를 래퍼에 두는 이유: 기존 함수 다수가 `DECLARE` 초기값에서 `require_role()`을 부르므로 본문 첫 줄에 넣으면 늦다.
- 래퍼 마이그레이션은 생성기(`scripts/gen-gate-wrappers.mjs`)가 PGlite에 마이그레이션을 적용한 뒤 카탈로그(`pg_get_function_arguments`, `pg_get_function_result`)에서 만든다. 생성 결과를 커밋하고, pgTAP이 "`app.pt_ops`의 모든 쓰기 RPC에 게이트가 있다"를 검사한다.
- 연산 표 `app.pt_ops(op, cap, is_write)`: RPC → 능력. 래퍼가 없는 공개 RPC는 읽기 전용이거나 service 전용이어야 한다(테스트).
- 실효 역할 전달: 게이트가 `set_config('pt.ai_role', '<txid>:<role>', true)`를 넣고, `app.principal()`·`app.is_admin(auth.uid())`가 같은 트랜잭션 ID일 때만 읽는다. PostgREST로는 `set_config`를 부를 수 없다(노출 스키마 밖).
- 내부 분기 정합(검토 B2·C2):
  - `my_role()`·`require_role()`·`require_human()`·`role_rank(my_role())`를 쓰는 분기(`update_issue`, `check_dependency_access`, `set_comment_resolved`, `cancel_revision_review`, `lock_calendar_event_for_write` 등)는 실효 역할로 그대로 동작한다.
  - 캔버스: `save_document_v2`의 `require_human()`은 실효 역할로 통과한다. `app.check_document_kind`는 `doc.canvas` 능력이 있으면 AI 캔버스를 허용한다. `app.check_ai_quota`는 캔버스 본문 상한을 3MiB로 둔다.
  - Storage: 정책은 RPC 밖이라 게이트가 없다. `attachments_insert` 정책과 `app.valid_issue_attachment_path`에 `app.ai_upload_allowed()`(능력 + 업로드 예산, 6.3)를 더한다.
  - Edge Function(`admin-reset-password`, `admin-delete-user`)은 service 역할로 `admin_begin_*`를 부른다. `app.is_admin(p_uid)`는 `auth.uid()`가 없을 때(service 문맥) `admin.users` 능력이 있고 위임자가 관리자인 AI(대상이 AI가 아닐 때)도 관리자로 본다. 사람 판정은 그대로다.
  - 알림: `app.notification_audience()`는 "댓글 본문에 명시적으로 멘션된 AI"를 받는 사람에 포함한다. 확정·재고정 같은 넓은 알림에는 AI를 넣지 않는다.
  - `app.log`: 행위자가 AI면 모든 로그에 `by_ai: true`, `delegator`를 넣는다. 헤더 `x-pt-client`가 있으면 `via`를 넣는다.
- 사람 동작 보존: 래퍼는 사람에게 영수증 검사(헤더가 있을 때만)만 한다. 사람 권한 회귀는 기존 pgTAP 전부와 독립 기대표 매트릭스(10.4)로 막는다.
- 기존 AI 계정: 마이그레이션이 모든 `is_ai` 계정에 능력 전부를 넣는다(백필). 새로 승인되는 AI 계정도 트리거로 전부 받는다.

### 5.5 관리자 기능 [결정 O9]

- CLI는 관리자 명령 전부를 허용한다. 위험 등급 A: TTY는 대상 요약 후 확인, 비대화형은 `--yes`와 `--reason` 필수.
- **임시 비밀번호**: JSON·MCP·감사 파일에 넣지 않는다. TTY면 stderr에 한 번 표시, 비대화형이면 `--password-file <경로>`(새 파일로만 생성)에 쓴다. 둘 다 아니면 실행 전에 거부한다. 봉투에는 `temp_password_delivered: "tty"|"file"`만 둔다. MCP에서는 이 명령을 제외한다.
- 가입 코드는 TTY 입력 또는 `--stdin`으로만 받는다. MCP 제외.

### 5.6 이력 표시

- 모든 요청에 `x-pt-client: planningtool-cli/0.5.0; via=cli|mcp; agent=<이름>`. 에이전트 이름은 `--agent` 또는 환경 변수 감지(`CLAUDECODE`, `CODEX_*`, `GEMINI_CLI` 등). 자기 신고 값이므로 표시·감사에만 쓴다.
- 앱 이력 화면에 `via`가 있으면 "CLI · claude-code"를, AI 행위자면 AI 배지를 붙인다(S6).

---

## 6. 안전장치

### 6.1 위험 등급과 확인

| 등급 | 예 | 확인 |
| --- | --- | --- |
| R | 조회, pull, diff, 내보내기 | 없음 |
| W | 초안 저장, 이슈 수정, 댓글 | 없음. `--read-only`면 거부 |
| D | 확정, 삭제·복원, 빌드 상태·완료·삭제, 이관, 일괄 재고정, 고정 해제, 임대 넘겨받기, 검토 승인, 열람 확인 | TTY: 영향 요약 후 y/N. 비대화형: `--yes` 없으면 종료 9 |
| A | 사용자·설정·운영 | D와 같고 `--reason` 필수 |

- `--yes`·`confirm: true`는 에이전트가 만들 수 있으므로 **사람 승인의 증거가 아니다.** 실제 방어는 서버 능력(회수 가능)과 MCP 클라이언트의 도구별 승인이다.
- 확정은 리비전 번호를 반드시 지정한다(`--rev`). 앱 확정 창과 같은 경고(미해결 질문, 열린 검토, AI 리비전)를 낸다.

### 6.2 읽기 전용 모드

- `--read-only`, `PT_READONLY=1`, 프로필 `read_only`. 편의 장치이며 서버 권한 경계가 아니다. MCP는 읽기 전용이면 쓰기 도구를 목록에서 뺀다.

### 6.3 한도 (Supabase Free: DB 500MB, Storage 1GB, 전송 월 5GB) [결정 O7]

**서버 (AI 계정)**

- 문서 저장: 시간당 30, 하루 60, 하루 10MiB, 마크다운 256KiB[기존].
- 범용 쓰기: **트랜잭션 단위**로 센다(`app.ai_write_ticks(uid, txid)`, 트랜잭션당 1회). 시간당 120, 하루 600. 이관·빌드 완료처럼 로그를 여러 줄 남기는 RPC도 1회다. 로그를 남기지 않는 쓰기(임대·알림 읽음·열람 기록·감시)도 게이트에서 센다.
- 업로드: Storage INSERT 정책 단계에서 막는다. AI는 최근 24시간 자기 소유 객체 합계 50MB 이상, 미등록 객체 20개 이상, 저장 공간 `limit/danger`면 거부. 등록 전 업로드도 예산에 들어간다. 미등록 객체는 기존 고아 정리 대상이다.

**클라이언트 (PC별, 모든 계정)**

- 쓰기 토큰 버킷 초당 2회·순간 10회, 명령당 쓰기 100회(`--max-writes`).
- 전송량: PC별 일일 경고 50MB, 일괄(`--all`·내보내기) 차단 100MB(설정으로 조정). 프로젝트 전체 한도가 아니라 이 PC의 예산이다. 기록은 프로세스별 추가 전용 파일에 쓰고 합산하므로 동시 실행에도 손상되지 않는다.
- 조회는 명시한 열만 고르고, 목록에서 본문을 받지 않는다.

### 6.4 캐시

- 리비전 본문 캐시: `%LOCALAPPDATA%\PlanningTool\cli\cache\<host>\<user-id>\<rev-id>`(LRU 200MB).
- 반환 전에 현재 세션으로 해당 리비전의 id를 조회해 열람 권한을 확인한다. 실패하면 캐시를 지운다. 오프라인 조회는 하지 않는다.
- 로그아웃 때 그 사용자 캐시를 지운다.

### 6.5 동시 편집

- 마크다운: 최종 보호는 `base_rev_no`다[기존]. 임대는 서버 강제 조건이 아니므로 push 전 확인은 "다른 사람이 편집 중" 중단(`lease_held`)용이다. `--ignore-lease`로 넘어갈 수 있다.
- 캔버스: 서버가 임대 토큰을 요구한다[기존]. `canvas push`가 획득 → 저장 → 해제.
- 이슈: 읽을 때 받은 `version`을 `--expect-version`으로 보내기를 권한다. 생략하면 직전 조회 버전을 쓰고 경고를 낸다.
- 일괄 명령은 RPC를 순서대로 하나씩 부른다(서버 잠금 순서 유지).

### 6.6 충돌 처리

| reason | 종료 | `next` |
| --- | --- | --- |
| `stale_base` | 6 | `doc pull --merge` |
| `lease_held`/`lease_lost` | 6 | 잠시 뒤 재시도, `doc lease take-over` |
| 이슈 버전 | 6 | `issue get` 후 재시도 |
| `duplicate_request` | 0 | (성공, `duplicate: true`) |
| `request_id_reused` | 6 | 새 요청 ID로 다시 |

### 6.7 감사

- 서버 `change_log`(불변)가 원본이다. S1 뒤 `via`, AI면 `by_ai`·`delegator`.
- 로컬 `%LOCALAPPDATA%\PlanningTool\cli\audit\YYYY-MM-DD-<pid>.jsonl`: 쓰기마다 시각·프로필·명령·대상·요청 ID·결과 코드. 본문·비밀 없음. 30일 보관.

### 6.8 프롬프트 주입

- 본문·댓글은 데이터다(`untrusted_content`, 안내 문서 첫 규칙). D·A는 확인을 요구하고, MCP는 D·A 도구를 분리해 클라이언트 승인을 받게 한다. 관리자는 능력을 회수할 수 있다.

---

## 7. 편집 모델

### 7.1 pull / edit / push

```
pt doc pull DOC-42 -o specs/조사.md          # 현재 리비전, --rev N|published
pt doc diff specs/조사.md                     # 로컬 vs 기준
pt doc push specs/조사.md --reason "성공 조건 명시"
pt doc pull DOC-42 --merge specs/조사.md      # 3방향 병합
```

- 머리말(push가 떼어 냄): `pt_doc`, `pt_base_rev`, `pt_kind`, `pt_title`, `pt_server`, `pt_eol`. pull은 항상 머리말을 붙인다. `pt_server`가 현재 프로필 서버와 다르면 push를 거부한다.
- 줄바꿈: 서버 본문의 줄바꿈 방식을 `pt_eol`에 기록하고, 비교·병합은 LF로 정규화한 뒤 저장 때 원래 방식으로 되돌린다.
- push: 검사 → 임대 확인 → `save_document_v2` → 성공하면 머리말 `pt_base_rev` 갱신. 갱신에 실패하면 `outcome: applied`와 새 rev를 알려 준다.
- 병합: 기준·서버 최신·로컬로 줄 단위 diff3. 제목은 3방향으로 따로 판정한다. 충돌 표식이 남은 파일은 push가 거부한다.

### 7.2 섹션·블록 패치

```
pt doc blocks DOC-42
pt doc section get DOC-42 "성공 조건"
pt doc section set DOC-42 "성공 조건" --body-file s.md --reason …
pt doc patch DOC-42 --input ops.json --reason …
```

- 분해: 본문을 LF로 정규화하고 `marked` 렉서의 최상위 토큰을 원문 위치에 순서대로 맞춘다. 토큰이 덮지 않는 원문(참조 링크 정의 등)은 `gap` 블록으로 보존한다. 블록을 모두 이어 붙인 결과가 원문과 다르면 패치를 거부한다.
- 블록 ID: `<제목 경로>#<경로 안 순번>`(예: `성공 조건/조건 표#0`), 해시는 SHA-256 앞 12자.
- 제목이 중복되면 `AMBIGUOUS`와 전체 경로 후보. 경로(`상위/하위`)로 지정한다.
- 연산: `replace`, `insert_before`, `insert_after`, `delete`, `replace_section`. 모든 연산은 `base_rev` 스냅샷 위치로 해석하고, 범위가 겹치면 거부하고, 뒤에서부터 적용한다. `expect_hash`가 다르면 `CONFLICT`.
- 적용 후 `save_document_v2`에 `base_rev_no = base_rev`로 보낸다. 서버 패치 RPC는 두지 않는다.
- 앱 블록 편집기는 저장 때 다시 직렬화한다[기존 v0.3]. `doc lint`가 앱 미지원 문법을 경고한다.

### 7.3 리비전·확정·고정

- `doc revisions`, `doc get --rev`, `doc diff --from --to`, `doc publish --rev --note --yes`.
- 항목 고정 `item pin`, 재고정 `item repin --expect`, 일괄 재고정 `build repin-latest`.

### 7.4 캔버스

- `canvas pull/summary/validate/diff/push/create`. 파일 안 `"pt": {doc, base_rev, server}`를 push가 떼어 낸다.
- 검사는 앱의 `canvasCodec.ts`·`canvas/types.ts` 규칙을 재사용한다. 비교는 요소 단위(추가·변경·삭제).
- 이미지는 `attach upload` 후 `att:` 참조만 넣는다.

### 7.5 표·DataTable

- `table list/get/set/diff`(`lib/tables.ts`), `datatable check/export`(`lib/dataTable.ts`, 확정본, 앱과 같은 파일 이름). 오류가 있으면 내보내지 않는다.

### 7.6 로컬 검사

- 크기(사람 1MiB, AI 마크다운 256KiB, 캔버스 3MiB), `att:` 참조, 표 상한, 충돌 표식, AI 사유 2자 이상.

---

## 8. 기능 ↔ 명령 대응표

- "사람"은 서버가 요구하는 최소 조건, "AI"는 5.4의 능력. 모든 쓰기 명령은 게이트 래퍼를 거친다. 등급 R/W/D/A.
- 구버전 껍데기(`create_document`, `save_document`, `delete_build` 등)는 쓰지 않는다. 단 `update_document_meta`(상위·직군)는 현역 RPC다.

### 8.1 인증·설정·내 정보

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `auth login/logout/whoami/status` | Auth, `get_my_profile` | — | 멤버 | — |
| `auth caps` | `get_my_caps` | R | 멤버 | — |
| `config get/set`, `usage`, `version` | 로컬, `app_meta` | R | | |
| `me get` | `get_my_profile` | R | 멤버 | 읽기 |
| `me update --name` | `update_my_profile` | W | 사람 | `profile` |
| `me password` | Auth `updateUser`, `clear_must_change_password` | A | 본인 사람 | [제외] |
| `notify prefs get/set` | `get/save_my_notification_prefs` | R/W | 사람 | `notify` |
| `share parse/format` | `shareCode.ts` | R | | |

### 8.2 홈·대시보드·구성원

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `home` | `get_home` | R | 멤버 | 읽기 |
| `me work` | `get_my_work` | R | 멤버 | 읽기 |
| `build dashboard` | `get_dashboard_series`, `get_lane_a_counts`, `get_issue_stats` | R | 멤버 | 읽기 |
| `sync state` | `get_sync_state` | R | 멤버 | 읽기 |
| `member list` | `profiles` | R | 멤버 | 읽기 |
| `admin badges` | `get_admin_badges` | R | admin | `admin.ops` |

### 8.3 빌드

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `build list/get` | `builds`, `categories`, `v_build_items` | R | 멤버 | 읽기 |
| `build create` | `create_build` | W | editor | `build.write` |
| `build update` | `update_build_v2` | W | editor | `build.write` |
| `build rename` | `rename_build` | W | editor | `build.write` |
| `build status` | `set_build_status` (되돌리기·보관·재완료는 admin) | D | editor/admin | `build.close` |
| `build close` | `close_build_v2` | D | editor | `build.close` |
| `build delete` | `delete_build_v2` | D | **admin** | `build.close` |
| `build carry-over` | `carry_over_items` | D | editor | `build.bulk` |
| `build repin-latest` | `repin_item` 반복 | D | editor | `build.bulk` |
| `build compare/patch-notes` | 읽기 + `buildCompare.ts` | R | 멤버 | 읽기 |
| `build export` | `get_build_export` + 문서(캔버스 JSON) | R | 멤버 | 읽기 |

### 8.4 카테고리

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `category list` | `categories` | R | 멤버 | 읽기 |
| `category create/rename/move/reorder` | `create_category`, `rename_category`, `move_category`, `reorder_categories` | W | editor | `build.write` |
| `category delete` | `delete_category_v2` | D | editor | `build.close` |

### 8.5 빌드 항목

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `item list/get/unassigned` | `v_build_items`, `v_unassigned_items` | R | 멤버 | 읽기 |
| `item history` | RPC `item_doc_history` | R | 멤버 | 읽기 |
| `item create/update/move/reorder/link` | `create_item`, `update_item`, `move_item`, `reorder_items`, `set_item_external_link` | W | editor | `build.write` |
| `item pin` | `assign_document` | W | editor | `doc.write` |
| `item unpin` | `unassign_document` | D | editor | `doc.write` |
| `item repin` | `repin_item` | W | editor | `build.write` |
| `item assign-build` | `assign_item_to_build` | W | editor | `build.write` |
| `item unassign-build` | `unassign_item_from_build` | D | editor | `build.write` |
| `item delete` | `delete_item_v2` | D | editor | `build.close` |

### 8.6 기획서

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `doc list [--deleted]/tree/get/pull/revisions/diff/backlinks/unlinked/blocks/section get/lint` | `v_documents`, `doc_revisions`, `v_revisions`, `get_doc_backlinks`, `v_unlinked_documents` | R | 멤버 | 읽기 |
| `doc issues` | `v_issue_spec_links`, `v_issues` | R | 멤버 | 읽기 |
| `doc create [--template]` | `create_document_v2` | W | editor | `doc.write` |
| `doc push/patch/section set` | `save_document_v2` | W | editor | `doc.write` |
| `doc meta --parent --discipline` | `update_document_meta` | W | editor | `doc.write` |
| `doc plan --assignee --due` | `update_document_meta_v2` | W | editor | `doc.write` |
| `doc move/reorder` | `move_document`, `reorder_documents` | W | editor | `doc.write` |
| `doc publish` | `publish_document` | D | editor | `doc.publish` |
| `doc delete` | `delete_document_v2` (비관리자는 본인 문서만) | D | editor | `doc.delete` |
| `doc restore` | `restore_document` | D | **admin** | `doc.delete` |
| `doc impact` | `get_delete_impact` | R | 멤버 | 읽기 |
| `doc lease get` | `v_edit_leases` | R | 멤버 | 읽기 |
| `doc lease acquire/renew/release` | `*_edit_lease` | W | 사람 멤버 | `lease` |
| `doc lease take-over` | `take_over_edit_lease` | D | 사람 멤버 | `lease` |

### 8.7 캔버스

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `canvas pull/summary/validate/diff` | `doc_revisions` + 검사기 | R | 멤버 | 읽기 |
| `canvas create` | `create_document_v2 {kind: canvas}` | W | editor | `doc.canvas` |
| `canvas push` | 임대 + `save_document_v2` | W | editor | `doc.canvas` + `lease` |

### 8.8 표·DataTable

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `table list/get/diff`, `datatable check/export` | 리비전 + `tables.ts`/`dataTable.ts` | R | 멤버 | 읽기 |
| `table set` | `save_document_v2` | W | editor | `doc.write` |

### 8.9 리비전 검토

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `review list` | `v_revision_reviews` | R | 멤버 | 읽기 |
| `review request` | `request_revision_review` | W | editor | `review` |
| `review cancel` | `cancel_revision_review` (요청자 또는 editor) | W | 관계별 | `review` |
| `review decide` | `decide_revision_review` (지정 검토자) | D | 관계별 | `review` |

### 8.10 열람 확인

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `ack state/roster --item --rev` | `get_ack_state`, `get_ack_roster` | R | 멤버 | 읽기 |
| `ack request` | `request_item_ack` | W | editor | `ack` |
| `ack doc`, `ack item` | `ack_document`, `ack_item` | D | 사람 멤버 | `ack` |

### 8.11 이슈

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `issue list/get/stats` | `list_issues`, `v_issues`, `get_issue_stats` | R | 멤버 | 읽기 |
| `issue create` | `create_issue` | W | viewer | `issue.write` |
| `issue update --expect-version` | `update_issue` (역할·관계별 허용 키) | W | 관계별 | `issue.write` |
| `issue move --expect-version` | `move_issue` | W | 관계별 | `issue.write` |
| `issue set-build --expect-version` | `set_issue_build` | W | editor | `issue.write` |
| `issue watch/unwatch` | `watch_issue` | W | 사람 멤버 | `issue.write` |
| `issue dep add/rm/list` | `add/remove_issue_dependency`(editor 또는 blocked 이슈 담당·보고자), `v_issue_dependencies` | W/R | 관계별 | `issue.write` |
| `issue spec list/link/unlink/repin` | `v_issue_spec_links`, `link/unlink/repin_issue_spec` | R/W | editor | `issue.write` |
| `issue from-revision` | `create_issues_from_revision` | W | editor | `issue.write` |
| `playtest list/get` | `v_playtests`, `v_playtest_items`, `v_playtest_feedback` | R | 회원 | — |
| `playtest start/update`, `playtest items add` | `create_playtest`, `update_playtest`, `add_playtest_items` | W | editor | `build.write` |
| `playtest items remove` | `remove_playtest_item` | D | editor | `build.write` |
| `playtest delete` | `delete_playtest` | D | 만든 사람·admin | `build.close` |
| `playtest result`, `playtest promote` | `set_playtest_results`, `promote_playtest` | W | viewer | `issue.write` |
| `playtest feedback add/delete` | `add_playtest_feedback`, `delete_playtest_feedback`(첨부는 `register_playtest_attachment`) | W/D | viewer / 쓴 사람·admin | `comment`(+`attachment`) |
| `issue attach` | Storage + `register_issue_attachment` | W | viewer | `attachment` |
| `issue delete` | `delete_issue_v2` | D | 관계별 | `issue.delete` |

### 8.12 댓글

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `comment list --doc [--rev N/head/published] [--prior] / --item / --issue` | `comments`, `--prior`는 `v_doc_comments` | R | 멤버 | 읽기 |
| `comment add` | `add_comment` (`target_type`: revision·item·issue. `--doc`은 기본 head 리비전), `--quote`는 `add_comment_v2` | W | viewer | `comment` |
| `comment edit/delete` | `edit_comment`, `delete_comment` | W | 작성자 | `comment` |
| `comment resolve/reopen` | `set_comment_resolved` | W | 관계별 | `comment` |

- 멘션은 `@[이름](uuid)` 형식으로 넣는다. `--mention <사용자>`는 이름을 해석해 본문 끝에 붙인다. AI 계정을 멘션하면 그 AI에게 알림이 간다(S2).

### 8.13 알림·열람 기록

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `notify list [--after/--before]` | `get_notifications_v2`, `get_notifications` | R | 멤버 | 읽기 |
| `notify read/seen` | `mark_notification_read`, `mark_notifications_seen` | W | 사람 멤버 | `notify` |
| `seen mark --doc/--item` | `mark_entity_seen` (item·document만) | W | 멤버 | `notify` |

### 8.14 캘린더

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `calendar list/timeline/export-ics` | `get_calendar` + `schedule.ts` | R | 멤버 | 읽기 |
| `calendar create` | `create_calendar_event` | W | 사람 멤버 | `calendar` |
| `calendar update/delete` | `update/delete_calendar_event` (작성자 또는 editor) | W | 관계별 | `calendar` |

### 8.15 검색·이력

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `search` | `search_v2` | R | 멤버 | 읽기 |
| `history` | `v_change_log` | R | 멤버 | 읽기 |

### 8.16 첨부

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `attach upload --doc` | Storage `docs/<id>/<uuid>` + `register_attachment` | W | editor | `attachment` |
| `attach list/get` | `attachments`, Storage | R | 멤버 | 읽기 |

### 8.17 템플릿·직군

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `template list`, `discipline list` | `doc_templates`, `discipline_settings` | R | 멤버 | 읽기 |
| `template save/delete/reorder` | `save_doc_template`, `delete_doc_template`, `reorder_doc_templates` | A | admin | `admin.settings` |
| `discipline save` | `save_discipline_settings` | A | admin | `admin.settings` |

- 직군 값은 `dev`, `art3d`, `planning`, `common`이다.

### 8.18 관리자

| 명령 | 서버 | 등급 | 사람 | AI |
| --- | --- | --- | --- | --- |
| `admin user list` | `list_users_admin` | R | admin | `admin.users` |
| `admin user approve` | `approve_user_v2` | A | admin | `admin.users` |
| `admin user role/status` | `set_user_role`, `set_user_status` | A | admin | `admin.users`(AI 대상 제외) |
| `admin user delegate`, `admin user delegates` | `set_ai_delegate`, `list_ai_delegates_admin` | A/R | admin | 사람만 / `admin.users` |
| `admin user reset-password` | Edge `admin-reset-password` | A | admin | `admin.users`(AI 대상 제외) |
| `admin user delete` | Edge `admin-delete-user` | A | admin | `admin.users`(AI 대상 제외) |
| `admin user reassign-issues` | `reassign_issues_admin` | A | admin | `admin.users` |
| `admin ai-caps get/set` | `list_ai_grants_admin`, `set_ai_grants_admin` | R/A | admin | 사람만 |
| `admin signup-code set` | `set_signup_code` | A | admin | `admin.settings` |
| `admin meta get/set` | `app_meta`, `update_app_meta_v2` | R/A | admin | `admin.settings` |
| `admin usage/egress` | `get_usage_admin`, `get_egress_estimate_admin` | R | admin | `admin.ops` |
| `admin restore-drill` | `get_restore_drills_admin` | R | admin | `admin.ops` |
| `admin orphans list/clean` | `get_orphans_admin`, `claim/finish_orphans_admin` + Storage 삭제 | A | admin | `admin.ops` |

- [제외] `record_backup*`, `verify_restored_attachment`(백업·복구 스크립트 전용), `app.bootstrap_admin`.

### 8.19 데스크톱 전용 기능

| 앱 기능 | CLI |
| --- | --- |
| 최근 본 항목, 명령 팔레트 | `search`, `history --actor me` |
| 오프라인 검색·미리 받기 | [제외] 리비전 캐시만(6.4) |
| Windows 알림·트레이 | `notify list --after` |
| 빠른 버그 신고 | `issue create --type bug --attach <스크린샷>` |
| 자동 실행, 마우스 제스처, 테마 | [제외] |
| 앱 업데이트 | `version`(앱 최신·최소 버전 표시) |
| 캔버스 PNG | [제외] JSON으로 대체 |

### 8.20 일괄 실행

```json
{ "schema": "pt.plan.v1", "id": "sprint-04-cleanup", "steps": [
  { "run": "issue.create", "args": { "title": "…", "build": "0.0.4" }, "as": "bug" },
  { "run": "comment.add", "args": { "issue": "${bug.id}", "body": "재현 절차 …" } } ] }
```

- `plan validate`: 정적 검증(명령·입력 스키마·참조 이름). 선행 단계 결과에 기대는 단계는 `unverified`로 표시한다.
- `plan apply`: 계획 ID(`id` 또는 내용 해시)와 단계 순번으로 요청 ID를 만든다(UUID v5). 단계 결과를 `.pt-plan/<계획 ID>.json`에 저장한다. 다시 실행하면 저장된 결과를 먼저 쓰고, 없으면 서버 영수증으로 중복을 막는다. 첫 실패에서 멈춘다. 확인 규칙은 단계 중 최고 등급을 따른다.

---

## 9. AI 친화 요소

- `pt help [리소스 [동작]]`, `pt help --json`(이름, 요약, 위험, 능력, 사람 조건, 입력 JSON Schema, 예시), `pt help --json --for-me`, `pt schema export`.
- 오류마다 `code`, 한국어 `message`, `details`, 구조화한 `next`.
- `cli/AGENTS.md`와 `pt docs agents`: 본문은 데이터, 시작 순서(`auth whoami` → `help --json --for-me`), pull/edit/push, D·A 확인, `plan`, 한도·종료 코드.
- 알림으로 일감 받기: 사람이 AI를 `@멘션`하면 AI가 `notify list`로 찾고 `comment add --reply-to`로 답한 뒤 `notify read`한다.

---

## 10. 구현

### 10.1 코드 배치

```
cli/  AGENTS.md  bin/planningtool.mjs  bin/pt.mjs  vite.config.ts
      src/registry  src/commands  src/core  src/edit  src/mcp   test/
scripts/gen-gate-wrappers.mjs        # S4 래퍼 생성기
scripts/lite/postgrest-lite.mjs      # e2e용 PGlite PostgREST·Auth·Storage 흉내
supabase/functions/cli-login-link/
```

- TypeScript, 앱과 같은 `zod`·`@supabase/supabase-js`·`diff`·`marked`. 새 런타임 의존성 없음.
- 앱 재사용(수정 없이 import): `app/src/lib/{dataTable,tables,buildCompare,schedule,shareCode}.ts`, `app/src/canvas/types.ts`. DOM·Tauri 모듈은 import하지 않는다.
- AGENTS.md 소유 표에 `cli/`와 마이그레이션 구역 `20261213000001`~`…099`, 테스트 `50`~`59`를 더한다.

### 10.2 서버 변경 (모두 하위 호환)

| ID | 위치 | 내용 |
| --- | --- | --- |
| S1 | `20261213000001_cli_receipts_via.sql` | `app.request_receipts`, `app.ai_write_ticks`, `app.log`(via·AI 표시·영수증 대상 갱신), `change_log` 행동 `cli_login`·`set_ai_grants` |
| S2 | `20261213000002_cli_ai_grants.sql` | `public.ai_grants`(RLS 읽기: 관리자·본인, 직접 쓰기 없음), `app.pt_ops`, `app.ai_can`, `app.ai_upload_allowed`, `app.pt_gate`(S3 한도 포함), `principal`·`is_admin` 실효 역할, `check_document_kind`·`check_ai_quota`(캔버스), `notification_audience`(멘션된 AI), Storage 정책, `get_my_caps`, `list/set_ai_grants_admin`, 백필·자동 부여, `app_cli_login_check`(service 전용) |
| S4 | `20261213000003_cli_gate_wrappers.sql`(생성) | 모든 쓰기 RPC 래퍼 |
| S5 | Edge `cli-login-link` | 앱 승인 로그인 |
| S6 | 앱 0.5.0 | 승인 창·딥 링크·루프백 전달(Rust), AI 능력 관리 화면, 멘션 후보에 AI, 이력 `via` 표시 |

- 새 표·RPC는 `01_permissions.test.sql` 허용 목록과 `scripts/backup-tables.mjs`에 동기화한다. `ai_grants`는 백업 대상이고, `app.request_receipts`·`app.ai_write_ticks`는 일시 데이터라 백업하지 않는다.
- 원격 적용 전 교체되는 함수·정책·트리거 정의를 메인 폴더 `backups/`에 저장한다.

### 10.3 MCP

- `pt mcp serve [--profile] [--read-only]`, `@modelcontextprotocol/sdk` stdio.
- 도구 5개: `pt_describe`(R), `pt_query`(R만), `pt_mutate`(W만), `pt_danger`(D만, `confirm: true`), `pt_admin`(A만, `confirm: true`). 도구와 명령의 위험 등급이 다르면 거부한다. 힌트를 등급대로 단다.
- MCP 제외 명령: `auth.*`, `config.*`, `me.password`, `admin.user.reset-password`, `admin.signup-code.set`, `mcp.*`.
- 결과는 `pt.v1` 봉투(텍스트 + `structuredContent`).

### 10.4 테스트

| 층 | 내용 |
| --- | --- |
| 단위(vitest) | 파서, 봉투 불변식, 종료 코드, 커서, 머리말·CRLF, 블록 분해(gap·중복 제목·다중 연산), 병합, 캔버스 검사·비교, 표, 가림, 확인·읽기 전용, MCP 등급 분리 |
| 계약 스냅샷 | `help --json` 스냅샷 |
| 권한 매트릭스(PGlite) | 레지스트리와 **독립된 기대표**(서버 코드를 보고 손으로 적음): 대표 명령 × viewer/editor/admin/AI(전부)/AI(회수)/AI(위임자 비활성)/AI(editor 위임자) |
| pgTAP | `50_cli_gate`, `51_cli_receipts`, `52_cli_ai_caps`, `53_cli_ai_quota`, `54_cli_ai_storage`, `55_cli_notify_mention`, 기존 테스트 전부 |
| CLI e2e(PGlite) | `scripts/lite/postgrest-lite.mjs`가 실제 마이그레이션의 PGlite 위에 PostgREST·Auth·Storage 흉내를 띄우고, 실제 `pt` 실행 파일로 시나리오를 돌린다 |
| 로컬 Supabase e2e(Docker) | 이 PC에 Docker가 없어 **이번 릴리스에서는 실행하지 않았다** |
| 원격 | 오너 승인 범위에서 `npm run test:db`(ROLLBACK)와 읽기 스모크만 |
| 비밀 | argv·출력·감사·캐시에 비밀 없음, `check-secrets` |

---

## 11. 구현 순서

1. 코어 + 읽기 명령 + help/AGENTS
2. 서버 S1·S2·S4 + 쓰기 명령 + 매트릭스·pgTAP·e2e
3. 관리자 명령
4. MCP
5. 앱 승인 로그인(S5·S6) + 앱 0.5.0
6. 원격 적용(백업 후) → 서명 빌드 → 릴리스

---

## 12. 위험

| ID | 위험 | 대응 |
| --- | --- | --- |
| R1 | AI의 넓은 권한으로 대량 손상 | 능력 회수, 트랜잭션 단위 한도, D·A 확인과 MCP 승인, 리비전·이력 불변, 소프트 삭제 |
| R2 | 프롬프트 주입 | 본문은 데이터, MCP 등급 분리, 서버 능력 |
| R3 | 게이트웨이가 사용자 정의 헤더를 막음 | 원격 읽기 스모크에서 `get_my_caps().client_seen`으로 확인. 막히면 `via`·영수증만 빠지고 기능은 동작 |
| R4 | 래퍼 생성 누락 | "모든 쓰기 RPC에 게이트" pgTAP |
| R5 | 사람 권한 회귀 | 기존 pgTAP 전부 + 독립 기대표 매트릭스 |
| R6 | 같은 Windows 사용자의 토큰 접근 | 문서화, 별도 사용자 권장 |
| R7 | 전송량 소진 | 열 지정, 캐시, PC별 예산 |
| R8 | 앱 재직렬화로 서식 흔들림 | 원문 바이트 보존 패치, `doc lint` |
| R9 | 로컬 Supabase e2e 미실행 | PGlite e2e로 대체, Docker 설치 후 실행 |

---

## 13. 오너 결정 기록

| ID | 결정 |
| --- | --- |
| O1·O2 | AI는 관리자 기능·열람 확인·검토 승인·임대 넘겨받기·관리자 RPC까지 전부. 능력 방식, 기본 전부 부여, 회수 가능. 이력에 AI 행위자. 파괴적·관리자 동작은 `--yes`와 MCP 등급 분리 |
| O3 | 사람 계정으로 AI가 CLI 사용 허용(읽기·쓰기). 그 사람 권한, 이력에 `via` |
| O4·O5 | 저장소 `cli/` Node 프로그램, `planningtool` + `pt` |
| O6 | 앱 승인 로그인 기본, 비밀번호 대체 |
| O7 | 권장 기본값(트랜잭션 단위, Storage 정책 단계 방어) |
| O8 | ai-bridge 즉시 삭제 |
| O9 | CLI 관리자 명령 전부. MCP는 `pt_query`/`pt_mutate`/`pt_danger`/`pt_admin` |
| O10 | 자동 e2e는 로컬 Supabase + PGlite. 원격은 `test:db`(ROLLBACK)와 읽기 스모크. Docker가 없어 이번에는 PGlite만 |

---

## 14. 검토 반영 내역

| 지적 | 내용 | 반영 위치 |
| --- | --- | --- |
| Codex C1 / Gemini M1 | 영수증이 무로그 쓰기·다중 로그·입력 불일치를 못 다룸 | 4.7(게이트 단위 영수증, op·input_hash, 마지막 로그 기준 대상, 쓰기 종류별 보장 표), 8.20 |
| Codex C2 / Gemini B2 | 입구 교체만으로는 내부 `my_role` 분기·캔버스·이슈 첨부 정책이 남음, viewer 회귀 | 5.4(래퍼 게이트 + 트랜잭션 실효 역할, 캔버스·Storage·Edge·알림 처리, 사람 동작 보존), 10.4 |
| Codex C3 / Gemini B5 | 브리지 공존 시 키링·잠금 충돌 | 2, 5.3(브리지 즉시 삭제) [O8] |
| Codex C4 / Gemini M2 | 등록 RPC 한도는 Storage 업로드를 못 막음 | 6.3(Storage 정책 단계 예산, 미등록 객체 포함), 5.4 |
| Codex C5 / Gemini M4 | 대응표 권한·인자 오류 | 8장(seen mark, 일정, 선후행, item history RPC, 임대 R/W 분리, 이슈 expect-version, 첨부 viewer, get_delete_impact 멤버, delete_document_v2 본인 문서, set_build_status admin 전이, ISSUE- 키, 이메일 해석, planning 직군) |
| Gemini B1 | `delete_build_v2`·`restore_document`는 관리자 RPC | 8.3, 8.6(사람 admin). AI는 오너 결정으로 허용하되 위임자가 관리자일 때만(5.4) |
| Gemini B3 | `update_document_meta_v2` 오매핑, `--template` 없음 | 8.6(`doc meta`/`doc plan` 분리, `--template`은 `doc create`) |
| Gemini B4 | AI 멘션 알림 차단 | 5.4(멘션된 AI 포함), 10.2 S6 |
| Codex C6 | 데스크톱 전용 기능 범위 | 8.19 |
| Codex C7 | 임시 비밀번호 출력 충돌 | 5.1, 5.5 |
| Codex C8 | 사람 세션 읽기 전용은 강제 불가 | 오너 결정 O3로 허용, 5.3 한계, 6.2 |
| Codex C9 / Gemini M6 | 캐시 격리·전송 예산·사용량 파일 경합 | 6.3, 6.4 |
| Codex C10 / Gemini M7 | 동시 편집 표현, 블록 패치(참조 링크·CRLF·중복 제목·다중 ops), 병합 | 6.5, 7.1, 7.2 |
| Codex C11 / Gemini M3 | `--yes`는 승인 증거 아님, 단일 `pt_run` 위험 | 6.1, 10.3 |
| Codex C12 | 테스트·단계 조건 | 10.4(독립 기대표, 회수·위임자), 11 |
| Gemini M5 | 종료 코드 12와 봉투 모순 | 4.3, 4.4(12 삭제, 중복은 성공, `exit 0 ⇔ ok`) |
| Gemini M4 누락 | member list, canvas diff, doc issues, doc list --deleted, table diff, category list, issue spec list, search --doc-kind, notify --before, share | 8.1, 8.2, 8.4, 8.6, 8.7, 8.8, 8.11, 8.13, 8.15 |
| Codex 권장 | `next` 구조화, `outcome: unknown`, LIMIT 원인, 커서 범위, 캔버스 서버 식별자, 계획 정적·실행 검증, RLS·감사 | 4.3, 4.4, 4.5, 7.4, 8.20, 10.2 |
| Gemini R1 | `change_log` 행동 추가, 백업 구역 | 10.2 |
| Gemini R2 | check-secrets 범위 | 5.1, 2 |
| Gemini R3 | 로컬 HTTP 예외, 키링 지연 | 5.2, 5.3 |
| Gemini R4 | 앱 승인 로그인 보안 조건 | 5.2 |
| Gemini R5 | Realtime 표현, 번들 방식 | 1.3, 4.1 |
| O1~O10 추천 | 검토자 추천과 다른 곳은 오너 결정 | 13 |
