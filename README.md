# Folio

> 0.5.2부터 앱 이름이 **Folio**입니다(옛 이름 기획툴·PlanningTool). 저장소 주소, 업데이트 주소, 공유 링크(`planningtool://`), 로그인 세션은 그대로입니다.

팀 공용 기획툴. 빌드 버전(예: 0.0.3)마다 기능·리소스 항목을 배정하고, 항목에 기획서를 연결한다.

**핵심 규칙: 기획서 원본은 하나다.** 빌드 항목에는 기획서의 **확정 버전(v1, v2 …)이 고정**되고, 원본을 고쳐 v2를 확정해도 v1을 고정한 지난 빌드는 그대로 v1을 보여 준다. 최신 확정본이 생기면 "최신 v2 있음"으로 표시되고, 작성자가 사유와 함께 갱신한다.

- 앱: Windows 설치형 (Tauri 2 + React). 웹 호스팅 없음.
- 서버: Supabase Free (Postgres + Auth + Storage). 모든 규칙은 DB(RLS·RPC·트리거)가 보장한다.
- 설계: [1차](docs/DESIGN.md) · [2차](docs/DESIGN-v2.md) · [v0.3](docs/DESIGN-v3.md) · [화면](docs/screenshots/)

## 0.5.0에서 추가된 기능

- **AI용 CLI·MCP (`pt`)**: 기획서·캔버스·표·빌드·이슈·검토·댓글·일정·검색·첨부·관리까지 앱의 모든 기능을 175개 명령으로 다룹니다. 출력은 기계가 읽는 JSON 봉투, 종료 코드 0–11, 중복 실행 방지 요청 ID, 3방향 병합, 블록 단위 패치를 지원합니다. [설치와 로그인](#ai용-cli-pt)
- **앱 승인 로그인**: 터미널의 `pt auth login`을 앱에서 페어링 코드로 승인합니다.
- **AI 능력 관리**: 관리자가 AI 계정의 능력을 항목별로 회수·복구합니다. 이력에 AI 표시와 작업 경로(CLI·MCP·에이전트)가 보입니다. 멘션 자동완성에 AI 계정이 나옵니다(멘션된 AI만 알림).
- **HTML 첨부**: 기획서·이슈·댓글에 .html/.htm을 첨부합니다. 앱은 스크립트와 외부 연결을 막은 분리된 미리보기로 열고, 사용자가 누를 때만 스크립트를 실행합니다. 다운로드와 외부 브라우저 열기를 지원합니다.
- AI 편집 브리지(`tools/ai-bridge`)는 CLI로 대체되어 삭제했습니다.

## 0.4.0에서 추가된 기능

- **내 할 일·검토함**: 담당 기획서·내 이슈·검토 요청·열람 확인·답할 질문을 마감순으로 한 화면에 모았습니다.
- **협업**: 초안 리비전 검토 요청과 승인·수정 요청, 확정 창의 미해결 질문·검토 경고, 확정본에서 직군별 이슈 일괄 생성(DOC-x@vN 기록), 직군별 열람 확인 명단, 기획서 동시 편집 잠금(편집 중 표시·읽기 전용·넘겨받기).
- **이슈**: 스크린샷 붙여넣기·끌어 놓기, 댓글 썸네일, Windows 전역 단축키 Ctrl+Alt+N 빠른 버그 신고(설정에서 변경), 선행·후행 연결과 막힘 표시.
- **빌드·일정**: 빌드 비교와 마크다운 패치 노트, 새 확정본 일괄 재고정, 빌드 시작일, 캘린더 필터·타임라인·.ics 내보내기.
- **UE5 DataTable**: 확정본 표 검사(Name 행 키·중복·필수·숫자 형식·범위)와 JSON·CSV 내보내기. 열 머리 문법 `열이름*:int[최소..최대]`(`*` 필수, 형식 string·int·float·bool).
- **검색·성능**: Ctrl+K 필터(종류·빌드·직군), 댓글·첨부 이름 검색, 최근 본 항목, 오프라인 검색. 바뀐 종류만 새로 고침, 완료 빌드 지연 로딩, 이슈 페이지 나눔, 진행 중 빌드 오프라인 미리 받기.

## 0.3.1에서 추가된 기능

- **Windows 알림**: 앱 안 알림함에 새 알림이 오면 Windows 알림으로도 띄웁니다. 알림을 누르면 앱 창이 앞으로 오고 해당 기획서나 이슈가 열립니다. 같은 알림은 한 번만 뜨고, 앱을 켤 때 밀린 알림은 "읽지 않은 알림 N건" 한 건으로 묶습니다.
- **트레이**: 창의 X를 누르면 앱이 꺼지지 않고 트레이(작업 표시줄 오른쪽 아래)로 숨습니다. 트레이에서도 알림을 받습니다. 트레이 아이콘을 누르거나 메뉴의 **열기**로 창을 다시 열고, 완전히 끄려면 메뉴의 **종료**를 누릅니다.
- **알림 설정**: 내 정보 화면에서 Windows 알림을 켜고 끄고, 받을 종류(멘션, 담당 지정, 댓글, 확정·변경, 일정, 이슈 변경)를 고릅니다. 설정은 계정에 저장됩니다. **Windows 시작 시 자동 실행**은 PC마다 고르며 기본은 꺼짐입니다.
- **버그 수정**: 새 이슈 창 등에 보이던 빈 버튼을 없앴습니다. 기획 소속도 기획서·항목·이슈의 직군으로 "기획"을 고를 수 있습니다.

## 0.3.0에서 추가된 기능

- **블록 편집**: 기획서를 노션처럼 편집합니다. `/`를 누르면 제목, 목록, 체크리스트, 표, 이미지, 코드, 인용, 구분선을 넣을 수 있습니다. 블록 왼쪽 손잡이를 끌거나 Alt+Shift+↑↓를 누르면 블록을 옮깁니다. 저장은 지금처럼 마크다운으로 하고, 편집 화면 위쪽에서 "마크다운" 편집으로 바꿀 수 있습니다.
- **업데이트 알림**: 새 버전이 나오면 앱 위쪽에 안내가 뜨고, 누르면 설치한 뒤 다시 시작합니다. 0.3.2부터 켜져 있습니다. 0.3.2는 직접 설치하고, 그 이후 버전은 앱 안에서 업데이트합니다. 새 버전은 Windows 알림으로도 한 번 알리고, 저장하지 않은 편집이 있으면 설치 전에 경고합니다.
- **캘린더**: 기획서 마감, 빌드 기간, 이슈 마감과 직접 넣은 일정을 월간·주간으로 봅니다.
- **내 할 일**: 내가 담당자인 기획서를 마감일 순으로 봅니다. 기획서의 "담당·마감"에서 지정합니다.
- **@멘션**: 댓글에 `@이름`을 입력하면 자동완성이 뜨고, 멘션한 사람에게 알림이 갑니다.
- **삭제**: 관리자는 연관(링크, 참조, 이슈, 확정본, 빌드 고정)이 있어도 확인 한 번으로 지울 수 있습니다. 관리자가 아니면 기존 권한 규칙을 따릅니다.
- **사용자 삭제**: 관리자가 사용자 관리에서 계정을 지웁니다. 그 사람이 쓴 문서와 댓글은 "삭제된 사용자"로 남습니다.
- **템플릿·직군 설정**: 새 기획서 창이 카드형으로 바뀌고 목차를 미리 보여 줍니다. 관리자는 "템플릿·직군" 메뉴에서 템플릿을 추가·수정·삭제하고 끌어서 순서를 바꿉니다. 직군의 표시 이름과 순서도 여기서 바꿉니다.
- **넓은 화면**: 편집기, 캔버스, 보드, 캘린더가 창 폭을 모두 씁니다.

## 0.2.0에서 추가된 기능

- 홈 대시보드에서 빌드 진행, 이슈, 알림, 미확인 기획서를 확인할 수 있습니다.
- 이슈 보드에서 담당자와 상태를 관리하고, 관련 기획서와 댓글을 연결할 수 있습니다. 카테고리, 항목, 기획서는 드래그로 정렬합니다.
- 기획서는 Markdown 또는 캔버스로 작성합니다. 캔버스에는 도형·이미지·댓글 핀을 붙일 수 있고, 빌드 내보내기에는 고정 캔버스가 PNG로 포함됩니다.
- 댓글, 멘션, 문서 역참조, 열람 확인을 지원합니다. 승인된 AI 초안 작성자는 브리지로 Markdown 초안을 저장하고, 사람이 검토한 뒤 확정합니다.

---

## 1. 폴더 구성

| 경로 | 내용 |
| --- | --- |
| `app/` | React 앱 (화면) |
| `src-tauri/` | 데스크톱 셸 (키링 세션 저장, 첨부 캐시, 딥링크, 단일 인스턴스) |
| `supabase/migrations/` | DB 스키마·RLS·RPC·트리거·Storage 정책 (유일한 원천) |
| `supabase/tests/` | pgTAP 테스트 |
| `supabase/functions/` | Edge Function: 비밀번호 재설정, 계정 삭제, CLI 앱 승인 로그인(`cli-login-link`) |
| `cli/` | AI용 CLI·MCP (`pt`). [사용 규칙](cli/AGENTS.md) |
| `scripts/` | 마이그레이션 배포, DB 테스트, 시드, 백업·복구, 비밀 키 검사, 화면 캡처 |

## 2. 개발 환경 준비

필요: Node 22.18+, Rust(stable, `rustup`), WebView2(Windows 11 기본 포함). Docker는 필요 없다.

```powershell
npm install
copy .env.example .env.local     # 아래 2.1 표를 보고 값을 채운다
npm run db:push                  # 마이그레이션을 개발 프로젝트에 적용
npm run dev                      # 데스크톱 앱 실행 (처음은 Rust 컴파일로 몇 분 걸림)
```

브라우저로 화면만 빠르게 볼 때: `npm run web:dev` → http://127.0.0.1:1420 (세션은 localStorage에 저장되는 개발 모드).

### 2.1 `.env.local` 값과 대시보드 위치

`.env.local`은 커밋되지 않는다(.gitignore). 값을 메신저·보고서·이슈에 붙여 넣지 않는다.

| 변수 | 어디서 | 비고 |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | 대시보드 > 프로젝트 > 상단 **Connect** (또는 Project Settings > Data API) 의 Project URL | 앱에 들어가는 공개 값 |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Project Settings > **API Keys** 의 Publishable key (`sb_publishable_…`) | 공개 값. **secret 키·service_role 키는 절대 넣지 않는다** (빌드 검사가 막는다) |
| `SUPABASE_PROJECT_REF` | Project Settings > General > Project ID | |
| `SUPABASE_DB_URL` | 상단 **Connect** > **Session pooler** URI. `[YOUR-PASSWORD]` 자리에 DB 비밀번호 | 비밀. 마이그레이션·테스트·백업용. 비밀번호를 잊었으면 Project Settings > Database > Reset database password |
| `DEV_SEED_PASSWORD` | 직접 정함 (10자 이상) | 로컬 시드 계정 공통 비밀번호 (2.4절, 로컬 Supabase 전용) |
| `DEV_SIGNUP_CODE` | 직접 정함 (6자 이상) | 개발 프로젝트의 팀 가입 코드 |
| `BACKUP_USER_EMAIL` / `BACKUP_USER_PASSWORD` | 앱에서 가입 → 관리자가 **열람자**로 승인한 백업 전용 계정 | 운영 PC에서만 |
| `SUPABASE_DB_CA` | Supabase Database → SSL에서 받은 CA 파일 경로 | 원격 DB 인증서 검증 |
| `BACKUP_DIR` | 오너가 정한 보관 경로 | 기본 `./backups` |
| `RESTORE_DB_URL`, `RESTORE_USER_EMAIL` / `RESTORE_USER_PASSWORD` | 복구할 때만 | 5.3절 |

### 2.2 Supabase 대시보드에서 한 번 해 둘 설정

1. **Authentication > Sign In / Providers > Email > "Confirm email" 끄기.** 이 앱은 이메일 인증 없이 가입한 뒤 관리자가 승인하는 방식이다.
2. **Authentication > Sign In / Providers > Email > 최소 비밀번호 길이 10**으로 설정한다.
3. **Edge Function 배포** (관리자 화면의 "비밀번호 재설정" 버튼에 필요):
   ```powershell
   npx supabase login                       # 브라우저에서 Supabase 계정으로 로그인 (액세스 토큰 발급)
   npx supabase functions deploy admin-reset-password --project-ref <SUPABASE_PROJECT_REF>
   npx supabase functions deploy admin-delete-user --project-ref <SUPABASE_PROJECT_REF>
   npx supabase functions deploy cli-login-link --project-ref <SUPABASE_PROJECT_REF>   # 0.5.0 CLI 앱 승인 로그인
   ```
   service 키는 Supabase가 함수 실행 환경에 자동으로 넣는다. 저장소·앱·PC에 service 키를 두지 않는다.

### 2.3 첫 관리자 지정 (운영 프로젝트를 새로 만들 때)

개발 프로젝트는 팀이 실제로 쓰는 서버다. 개발·운영 프로젝트 모두 아래 순서로 첫 관리자를 정한다(로컬 Supabase만 `npm run seed:dev`가 관리자를 만든다):

1. 앱에서 관리자가 될 사람이 가입한다 (가입 코드가 아직 없으면 코드 없이 가입된다).
2. 대시보드 > **SQL Editor**에서 실행:
   ```sql
   select app.bootstrap_admin('관리자-이메일@회사.com');
   ```
   활성 관리자가 한 명도 없을 때만 동작한다 (그 뒤로는 거부).
3. 앱 > 사용자 관리 > **가입 코드 변경**으로 팀 가입 코드를 정하고 팀원에게 알려 준다.

### 2.4 로컬 시드 계정 (`npm run seed:dev`, 로컬 Supabase 전용)

**개발 프로젝트는 팀 서버다. 예시 데이터를 넣지 않는다.** `seed:dev`는 `SUPABASE_DB_URL`과 `VITE_SUPABASE_URL`이 모두 로컬(127.0.0.1·localhost)일 때만 실행되고, 원격 프로젝트를 가리키면 아무것도 하지 않고 거부한다.
로컬에서 시연·화면 캡처용 데이터가 필요하면 Docker를 켜고 `npx supabase start`로 로컬 Supabase를 띄운 뒤, 환경 변수 `SUPABASE_DB_URL`·`VITE_SUPABASE_URL`에 로컬 주소를 넣고 실행한다(환경 변수가 `.env.local`보다 우선).
비밀번호는 모두 `DEV_SEED_PASSWORD`.

| 이메일 | 이름 | 역할 |
| --- | --- | --- |
| admin@planningtool.test | 관리자 | 관리자 |
| planner@planningtool.test | 김기획 | 작성자 (기획) |
| dev@planningtool.test | 이개발 | 작성자 (개발) |
| art@planningtool.test | 박아트 | 작성자 (3D 아트) |
| viewer@planningtool.test | 최열람 | 열람자 |
| pending@planningtool.test | 정대기 | 승인 대기 |

예시 데이터: 빌드 0.0.1(완료, 캐릭터 이동 **v1 고정**) / 0.0.2(개발 중, 같은 기획서 **v2 고정**) / 0.0.3(예정, 이관 항목 1건), 미배정 항목, 확정 전 초안, 첨부 이미지 1건.

## 3. 테스트

| 명령 | 내용 |
| --- | --- |
| `npm run test:db` | pgTAP을 **원격 개발 DB**에서 실행. 파일마다 BEGIN…ROLLBACK이라 데이터가 남지 않는다 |
| `npm run test:db:lite` | 같은 테스트를 PGlite(내장 Postgres)로 오프라인 실행. 접속 정보 불필요 |
| `npm run test:concurrency` | 연결 2개 동시 쓰기 (직렬화·교착 없음). 커밋하지 않는다 |
| `npm test` | 앱·CLI 단위 테스트, CLI e2e·권한 행렬(PGlite 위 PostgREST 흉내 서버, 실제 마이그레이션) |
| `npm run cli:test` | CLI를 새로 빌드하고 CLI 테스트만 실행 |
| `npm run check-secrets` | `.env*`의 VITE_ 값과 `cli/` 소스에 secret/service_role 키·관리자 자격 증명이 섞였는지 검사 |
| `node scripts/compat-v2-http.mjs` | 원격 개발 서버가 v0.2 앱 요청(조회와 무변경 저장)을 그대로 받는지 확인 |
| `node scripts/screenshots-v3.mjs` | v0.3 화면과 반응형(960×600, 2560×1440) 캡처. `npm run web:dev`를 먼저 실행한다 |

## 4. 설치 파일 만들기·배포

```powershell
npm run build
```

1. `.env*` 비밀 키 검사 → 2. 앱 빌드 → 3. Tauri 릴리스 빌드 → 4. **설치 파일·번들 비밀 키 검사**.
결과: `src-tauri\target\release\bundle\nsis\Folio_<버전>_x64-setup.exe` (사용자 단위 설치, 관리자 권한 불필요).

#### 백엔드 빌드 스위치 (Folio 서버)

기본은 cloud(Supabase)다. `VITE_APP_BACKEND=server`로 빌드하면 서버 PC의 Folio 서버에 붙는다(`docs/design/folio-server-design.md` 4.6).

- 필요한 값: `VITE_APP_SERVER_ENDPOINT`(서버의 `endpoint.json` 내용, 한 줄 JSON), `VITE_SUPABASE_PUBLISHABLE_KEY`(Folio 서버 공개 키). 모두 공개 값이다. 없거나 틀리면 `npm run build`가 멈춘다.
- 앱 화면의 Supabase 호출은 Rust 로컬 중계(127.0.0.1)를 거쳐 고정 CA로 서버에 간다. CSP에 원격 출처를 넣지 않는다.
- 세션 저장 키와 오프라인 저장 범위가 cloud와 따로라서, 서버 모드 첫 실행에는 모두 다시 로그인한다.
- 이 PC에 기억한 메신저 연결 정보(설정에서 가져온 `endpoint.json`)가 있으면 빌드 값보다 그것을 쓴다.

### 배포 및 캔버스 활성화

1. `package.json`·`package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`·`Cargo.lock`, `app/src/lib/native.ts`의 앱 버전을 맞춘 뒤 `npm run build`로 설치 파일을 만든다.
2. 팀원에게 [GitHub Releases](https://github.com/FREVIQ-Studio/PlanningTool/releases/latest)에서 버전이 붙은 설치 파일을 받도록 안내한다. 기존 사용자는 앱을 종료하고 새 설치 파일을 실행한다.
3. 관리자 계정으로 `update_app_meta_v2`에 `{"min_app_version":"0.2.0","latest_app_version":"0.2.0"}`을 보낸다. 구버전이 업데이트 안내를 표시하고 읽기 전용으로 전환되는 것을 확인한다.
4. 이어서 `update_app_meta_v2`에 `{"features":{"canvas":true}}`를 별도로 보내고 기존 문서와 새 캔버스 저장을 확인한다.

되돌릴 때는 `{"features":{"canvas":false}}`를 먼저 적용해 캔버스의 생성과 편집 저장을 끈다. 이미 저장된 캔버스는 계속 읽을 수 있다. 구버전의 쓰기를 다시 열어야 한다면 기존 캔버스를 구버전이 JSON으로 표시한다는 점을 확인한 뒤, 별도 요청으로 `min_app_version`을 이전 값으로 되돌린다.

### 업데이트 서명 키와 릴리스 (0.3.0부터, 공개 키는 0.3.2부터 들어 있음)

설치된 앱은 다음 주소에서 새 버전을 확인한다.

```
https://github.com/FREVIQ-Studio/PlanningTool/releases/latest/download/latest.json
```

이 파일과 설치 파일의 서명(`.sig`)은 오너만 가진 서명 키로 만든다. 키는 저장소, 앱, 설치 파일 어디에도 넣지 않는다.

1. **키 만들기 (오너, 한 번)**: PowerShell에서 아래 명령을 실행하고, 물으면 비밀번호를 정한다.
   ```powershell
   New-Item -ItemType Directory -Force "$env:USERPROFILE\.tauri" | Out-Null
   npx tauri signer generate -w "$env:USERPROFILE\.tauri\planningtool.key"
   ```
   개인 키(`planningtool.key`)와 비밀번호는 비밀번호 관리자 등 저장소 밖에 보관하고, 따로 백업해 둔다. 키를 잃어버리면 기존 설치본에 업데이트를 보낼 수 없어서 수동 설치로 되돌아간다.
2. **공개 키 넣기**: `planningtool.key.pub`의 내용을 `src-tauri/tauri.conf.json`의 `plugins.updater.pubkey`에 넣고 커밋한다. 공개 키는 공개해도 된다.
3. **키 비밀번호 등록 (오너, 한 번)**: 빌드할 PC의 Windows 자격 증명 관리자에 비밀번호를 넣는다. 값은 화면과 명령 기록에 남지 않는다.
   ```powershell
   $signSecure = Read-Host '서명 키 비밀번호' -AsSecureString
   $signPlain = [Net.NetworkCredential]::new('', $signSecure).Password
   try {
     $signPlain | node --input-type=module -e 'import { readFileSync } from "node:fs"; import { Entry } from "@napi-rs/keyring"; new Entry("planningtool-updater","signing").setPassword(readFileSync(0,"utf8").replace(/\r?\n$/,""));'
   } finally {
     Remove-Variable signPlain, signSecure
   }
   ```
4. **빌드**: `npm run release:build -- --check`로 키 파일, 비밀번호, 공개 키 일치를 확인한 뒤 빌드한다. 스크립트가 키를 빌드 프로세스에만 넘긴다. 0.5.1부터 빌드가 앱에 넣을 CLI(`cli/dist-sea/bin/pt.exe`, Node 단일 실행 파일)를 먼저 만들므로 빌드 PC에 **Node 25.5 이상**이 필요하다(`pt.exe`는 빌드 PC의 Node로 만들어진다).
   ```powershell
   npm run release:build
   ```
   **패치 내역 쓰기 (버전을 올릴 때)**: `app/src/whatsnew/releaseNotes.json` 맨 위에 새 버전을 더한다. 이 파일 하나에서 업데이트 뒤의 "새로운 기능" 창, 설치 전 "바뀌는 점 보기", GitHub 릴리스 노트가 나온다.
   ```json
   { "version": "0.9.0", "date": "2026-12-20", "title": "큰 제목 한 줄", "summary": "한두 문장(선택)",
     "image": { "file": "0.9.0.png", "alt": "이미지 설명" },
     "new": [{ "title": "새 기능 이름", "text": "어디서 무엇을 할 수 있는지 한두 문장" }], "improved": [], "fixed": [] }
   ```
   - 팀원이 읽는 쉬운 말로 쓴다. 개발 용어, PR 번호, 커밋 내용은 적지 않는다. 이미 머지된 것만 적는다. 운영·개발 내용은 지금처럼 `CHANGELOG.md`에 적는다.
   - `image`는 선택이다. 파일은 `app/src/whatsnew/images/`에 둔다. 저장소가 공개이므로 팀 데이터가 보이는 화면은 쓰지 않는다.
   - `npm run release:notes -- --check`로 검사하고, `--check`를 빼면 릴리스 노트 글을 볼 수 있다. 이 버전의 내역이 없거나 비어 있으면 `npx vitest run`과 `npm run release:build`(`--check` 포함)가 실패한다.
5. **릴리스**: `src-tauri\target\release\bundle\nsis\`에 있는 다음 세 파일을 GitHub Release `v<버전>`에 올린다.
   - `Folio_<버전>_x64-setup.exe` (0.5.1까지는 `PlanningTool_<버전>_x64-setup.exe`)
   - `Folio_<버전>_x64-setup.exe.sig`
   - `latest.json`

   `latest`로 표시된 릴리스의 `latest.json`을 앱이 읽는다. 릴리스 설명에는 같은 폴더의 `release-notes.md`를 쓴다(`gh release create … --notes-file`).

공개 키가 비어 있으면 앱은 업데이트를 확인하지 않는다. 서명 키 없이 빌드하면 `.sig`와 `latest.json`이 만들어지지 않는다.

### SmartScreen 경고

코드 서명 인증서가 없어 처음 실행할 때 Windows가 **"Windows의 PC 보호"(알 수 없는 게시자)** 경고를 띄운다.
저장소 접근 권한으로 로그인한 뒤 공식 릴리스에서 받은 설치 파일인지 확인하고 **추가 정보 → 실행**을 선택한다.

### 팀원 사용 흐름

1. [GitHub Releases](https://github.com/FREVIQ-Studio/PlanningTool/releases/latest)에서 `Folio_<버전>_x64-setup.exe`를 받고 실행한다. 0.3.2 이상을 설치하면 이후 새 버전은 앱이 알려 주고 앱 안에서 설치한다(0.3.1 이하에서는 0.3.2를 직접 설치).
2. 앱에서 **가입**: 이메일·이름·직군·비밀번호·**가입 코드**(관리자에게 받음).
3. "승인 대기" 화면 → 관리자가 사용자 관리에서 본인 확인 후 승인 → [다시 확인].
4. 비밀번호를 잊으면 관리자에게 요청 → 관리자가 재설정하고 임시 비밀번호를 직접 전달 → 첫 로그인 때 새 비밀번호로 변경.
5. 메신저로 받은 공유 문구(예: `ITEM-45@v2 planningtool://open/ITEM-45@v2`)는 링크를 누르거나 앱에서 **Ctrl+K**에 붙여 넣으면 열린다.

## 5. 운영: 백업·복구

운영 PC: 오너 PC (오너가 운영). 백업 보관처: **`<오너가 정한 보관 경로>`**. 백업 암호 보관자: **오너**.

### 5.1 정지 방지

Free 프로젝트는 7일 동안 요청이 없으면 일시 정지된다. 앱이 켜져 있으면 1분마다 `get_sync_state`로 변경과 서버 응답을 확인한다. 장기 휴가 전에는 매일 백업(아래)이 접속을 만들어 준다.

### 5.2 백업 (`npm run backup`)

- 운영 PC 작업 스케줄러에 **매일 1회** 등록하고, **마이그레이션 배포(`npm run db:push`) 직전**에도 실행한다.
- `backup-<시각>` 아래 DB, 첨부, manifest를 모두 암호화한다. 검증을 끝낸 뒤에만 게시하고 운영 화면에 전체 백업을 기록한다. 3일 동안 전체 백업이 없으면 홈에 표시된다.
- `npm run backup -- --db-only`는 `-dbonly` 폴더를 만들고 DB 전용 백업으로 기록한다. 두 모드 모두 시각 기록에 백업 계정을 사용한다.
- DB에 변경이 없으면 이전 DB 스냅샷을 참조한다. 복구에 필요한 원본 폴더를 함께 보관한다. 첨부가 바뀌지 않으면 직전 암호화 백업에서 재사용한다.
- 최근 30개와 월별 마지막 스냅샷 12개, 해당 증분 백업이 참조하는 원본을 보관한다.
- `npm run backup:migrate`는 기존 v1 백업과 평문 미러를 읽고 새 암호화 백업을 검증한 후 변환한 평문 파일을 제거한다. 백업 파일은 사내 공유 폴더와 오프라인 위치에 보관한다.
- Windows 작업 스케줄러가 사용하는 계정으로 아래 명령을 한 번 실행해 자격 증명 관리자에 암호를 등록한다. 암호는 12자 이상이다. 같은 계정에서 `npm run backup -- --check-secret`으로 조회를 확인한다.

```powershell
$backupSecure = Read-Host '백업 암호' -AsSecureString
$backupPlain = [Net.NetworkCredential]::new('', $backupSecure).Password
try {
  $backupPlain | node --input-type=module -e 'import { readFileSync } from "node:fs"; import { Entry } from "@napi-rs/keyring"; const pass=readFileSync(0,"utf8").replace(/\r?\n$/,""); if(pass.length<12) process.exit(1); new Entry("planningtool-backup","archive").setPassword(pass);'
} finally {
  Remove-Variable backupPlain, backupSecure
}
```

### 5.3 복구 (새 프로젝트로)

1. 새 Free 프로젝트 생성(서울 리전) → 2.2절 대시보드 설정.
2. `.env.local`의 `SUPABASE_DB_URL`을 새 프로젝트로 바꾸고 `npm run db:push`. 원격 연결은 기본 CA 또는 `SUPABASE_DB_CA`로 검증한다.
3. `RESTORE_DB_URL`에 새 프로젝트 접속 문자열을 넣고 `node scripts/restore-db.mjs <백업 폴더>` (빈 DB에만 복구, 한 트랜잭션).
4. `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY`를 새 프로젝트로 바꾸고 `RESTORE_USER_*`에 복구된 관리자 계정을 넣은 뒤 `node scripts/restore-storage.mjs <백업 폴더>`.
5. Edge Function 배포, 새 URL·키로 설치 파일을 다시 빌드해 배포. 팀원은 기존 비밀번호로 로그인한다.

## 6. 비밀 관리 규칙

- 앱·설치 파일에 들어가는 값은 `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` 둘뿐이다 (공개 값).
- 업데이트 서명 개인 키와 비밀번호는 오너 PC에만 둔다. 앱에는 공개 키만 들어간다.
- secret/service_role 키는 **어디에도 두지 않는다** (Edge Function은 Supabase가 주입한 값을 쓴다). `npm run build`가 빌드 전후로 검사한다.
- DB 연결 설정은 운영 PC에서만 관리한다. 백업 암호는 Windows 자격 증명 관리자에 별도로 등록한다.
- 앱의 로그인 세션은 Windows 자격 증명 관리자에 저장된다 (항목 이름 `PlanningTool`). 로그아웃하면 지워지고, 그 사용자의 첨부 캐시도 지워진다.

### AI용 CLI (`pt`)

사람과 AI 에이전트(Claude Code, Codex 등)가 앱의 모든 기능을 명령줄과 MCP로 다룹니다. 설계: [DESIGN-ai-cli](docs/DESIGN-ai-cli.md) · 에이전트 규칙: [cli/AGENTS.md](cli/AGENTS.md)

**팀원 설치** (0.5.1부터): Folio 앱을 설치하거나 업데이트하면 `pt`가 함께 설치됩니다. Node·npm·저장소는 필요 없습니다.

1. 앱 업데이트(또는 설치) 후 **새** PowerShell 창을 엽니다(이미 열려 있던 창은 PATH가 바뀌기 전이라 `pt`를 못 찾습니다).
2. `pt auth login` → 앱에 뜬 승인 창에서 페어링 코드가 같으면 허용.
3. `pt auth whoami`로 확인. AI 도구 연결은 앱 **설정 → CLI** 칸의 명령을 복사해 실행합니다.

`pt`는 설치 폴더의 `bin\pt.exe`(새 설치 `%LOCALAPPDATA%\Folio\bin\pt.exe`, 0.5.1 이하에서 업데이트한 PC는 `%LOCALAPPDATA%\PlanningTool\bin\pt.exe` 그대로)이고, 설치기가 이 폴더를 사용자 PATH에 넣습니다. 안 되면 설정 → CLI에서 "PATH에 등록"을 누르고 새 창을 엽니다.

**개발자 설치** (저장소, Windows, Node 22.18 이상)

```powershell
git clone https://github.com/FREVIQ-Studio/PlanningTool.git; cd PlanningTool
npm.cmd ci
npm.cmd run cli:install   # cli:build + cli:link
```

새 터미널에서 `pt --version`, `pt auth status`로 확인합니다.

- `npm`이 아니라 `npm.cmd`로 적은 이유: Windows PowerShell의 기본 실행 정책(Restricted)은 `npm.ps1`을 막아 "스크립트 실행이 사용하지 않도록 설정되어 있으므로 … npm.ps1을(를) 로드할 수 없습니다" 오류가 납니다. `npm.cmd`는 실행 정책과 무관합니다. 실행 정책을 이미 바꿨거나 cmd를 쓰면 `npm`도 됩니다.
- `cli:install`(= `cli:build` 뒤 `cli:link`)은 `npm link`로 `pt`·`planningtool`을 연결하고, Windows에서는 같은 이유로 npm이 만든 `pt.ps1`을 지워 PowerShell도 `pt.cmd`를 쓰게 합니다.
- `npm link`가 막히면(전역 폴더 권한 등) `%LOCALAPPDATA%\PlanningTool\bin`에 `pt.cmd` 심을 만들고 그 폴더를 사용자 PATH에 더합니다. 직접 하려면 `node scripts/cli-link.mjs --shim`.
- `npm ci`의 `ERESOLVE overriding peer dependency`·`deprecated` 경고는 오류가 아닙니다(끝에 `added … packages`가 나오면 성공). 앱이나 `npm run dev`가 이 폴더의 `node_modules`를 쓰는 중이면 `EPERM`/`EBUSY`가 날 수 있으니 끄고 다시 실행합니다(설치된 Folio 앱은 상관없음).

**로그인**

- 기본은 **앱 승인**입니다. Folio 앱에 로그인한 상태에서 `pt auth login`(앱 설치본은 서버 주소가 기본으로 들어 있음, 저장소 빌드는 `--url https://<ref>.supabase.co --key <공개 키>`)을 실행하면 앱에 승인 창이 뜹니다. 터미널과 앱에 보이는 **페어링 코드가 같을 때만 허용**하세요(60초, 이 컴퓨터 127.0.0.1로만 전달).
- 앱이 없거나 비대화형이면 비밀번호: `pt auth login --url … --key … --email <이메일> --password-stdin`.
- 토큰은 Windows 자격 증명 관리자(`planningtool-cli`)에 저장되고 설정 파일에는 URL·공개 키만 남습니다. `pt auth logout`으로 지웁니다.

**AI 계정**: 가입 후 관리자가 **AI 초안 작성자**로 승인하고 위임자(활성 작성자·관리자)를 지정합니다. 능력은 기본으로 모두 허용되며 관리자가 사용자 관리 > **AI 능력**(또는 `pt admin ai-caps set`)에서 회수합니다. AI의 모든 작업은 이력에 AI 표시와 경로(CLI·MCP·에이전트)로 남습니다. 확정·삭제 같은 위험 명령과 관리 명령은 `--yes`가 있어야 실행됩니다.

**MCP 등록** (도구: `pt_describe`, `pt_query`, `pt_mutate`, `pt_danger`, `pt_admin`):

- 앱 설치본: `claude mcp add planningtool --scope user -- "<설치 폴더>\bin\pt.exe" mcp serve` (Codex: `codex mcp add planningtool -- "<같은 경로>" mcp serve`). 설정 → CLI 칸에 실제 경로가 들어간 명령이 있습니다.
- 저장소: `claude mcp add planningtool --scope user -- node C:\경로\PlanningTool\cli\bin\pt.mjs mcp serve`.

명령 전체: `pt help` · 기계용: `pt help --json`.

## 7. 문제 해결

| 증상 | 확인 |
| --- | --- |
| 가입 시 "확인 메일" 관련 오류 | 2.2절 1번 Confirm email 끄기 |
| 비밀번호 재설정 버튼 오류 | 2.2절 3번 Edge Function 배포 |
| "새 버전이 필요합니다" | [GitHub Releases](https://github.com/FREVIQ-Studio/PlanningTool/releases/latest)의 최신 설치 파일로 업데이트 |
| "서버에 연결할 수 없습니다" | 네트워크 확인, 대시보드에서 프로젝트가 일시 정지됐는지 확인(Restore) |
| `npm run db:push`가 접속 실패 | `SUPABASE_DB_URL`이 Session pooler(5432) URI인지, 비밀번호가 맞는지 |
