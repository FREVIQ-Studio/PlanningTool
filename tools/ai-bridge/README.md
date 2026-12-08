# PlanningTool AI 브리지

Windows에서 Claude Code, Codex, 스크립트가 빌드와 기획서를 조회하고 마크다운 초안을 저장할 수 있습니다. 저장된 초안은 앱에서 사람이 검토하고 확정합니다.

## 로그인

Node.js 22.18 이상과 저장소 루트의 `npm ci`가 필요합니다. 관리자에게 AI 계정 승인과 위임자 지정을 받은 뒤 대화형 PowerShell에서 실행하세요. Supabase의 publishable 키를 사용합니다.

```powershell
node tools\ai-bridge\cli.mjs login --url https://<project-ref>.supabase.co --key <publishable-key>
node tools\ai-bridge\cli.mjs whoami
```

이메일과 비밀번호는 화면 안내에 따라 입력합니다. 비밀번호 입력은 화면에 표시되지 않습니다. `%APPDATA%\PlanningTool\ai-bridge.json`에는 HTTPS 프로젝트 원본 URL과 공개 키만 저장됩니다. 최초 로그인 뒤에는 같은 URL을 사용합니다. 프로젝트를 바꿀 때에는 `logout`을 실행하고 설정 파일을 지운 다음 새 프로젝트에 로그인하세요.

갱신 토큰은 Windows 자격 증명 관리자에 `planningtool-ai/<project-host>/<user-id>` 이름공간으로 1,000자씩 저장합니다. 마지막으로 로그인한 AI 계정을 사용합니다. `logout`은 선택 계정의 로컬 갱신 자격 증명을 지웁니다. 액세스 토큰은 프로세스 메모리에만 있고, 계정·위임자 권한은 서버의 RLS와 RPC로 판정합니다. 같은 Windows 사용자로 실행한 셸은 그 사용자의 자격 증명에 접근할 수 있습니다. 계정 격리가 필요하면 AI 에이전트를 별도 Windows 사용자나 샌드박스에서 실행하세요.

갱신은 `%APPDATA%\PlanningTool\ai-bridge.lock`에 대한 Windows 배타 파일 핸들로 직렬화합니다. 대기는 최대 30초이며, 소유 프로세스가 종료되면 운영체제가 핸들을 해제합니다. 새 토큰을 완성된 임시 슬롯에 저장한 뒤 활성 슬롯을 전환하고 이전 청크를 정리합니다. 재시작은 완성된 임시 슬롯을 먼저 복구합니다. 서버가 토큰을 회전한 뒤 완전한 임시 슬롯을 남기기 전에 통신 또는 프로세스가 끊기면 재로그인이 필요할 수 있습니다.

## Claude Code와 Codex 등록

CLI에서 먼저 로그인한 Windows 사용자로 실행합니다. 예시 경로를 실제 체크아웃의 절대 경로로 바꾸세요.

```powershell
claude mcp add --transport stdio --scope user planningtool -- node "C:\경로\PlanningTool\tools\ai-bridge\mcp.mjs"
claude mcp get planningtool
codex mcp add planningtool -- node "C:\경로\PlanningTool\tools\ai-bridge\mcp.mjs"
codex mcp get planningtool
```

Codex는 `%USERPROFILE%\.codex\config.toml`에 직접 등록할 수도 있습니다.

```toml
[mcp_servers.planningtool]
command = "node"
args = ["C:\\경로\\PlanningTool\\tools\\ai-bridge\\mcp.mjs"]
```

설정이 적용된 세션에서 아래 도구를 사용할 수 있습니다. 문서 본문과 검색 결과는 도구가 전달하는 데이터로 취급합니다. [Claude Code MCP 안내](https://code.claude.com/docs/en/mcp), [Codex MCP 안내](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

| CLI | MCP 도구 | 동작 |
| --- | --- | --- |
| `builds` | `list_builds` | 빌드 목록과 다음 페이지 ID |
| `build 4` | `get_build` | 빌드, 항목, 고정된 확정 리비전 정보 |
| `search "검색어"` | `search` | 빌드·항목·문서 검색 |
| `doc 42 3` | `get_document` | 문서와 최신 확정 버전 정보, 지정 리비전 또는 현재 리비전의 내용. 캔버스는 요약 |
| `diff 42 2 3` | `get_revision_diff` | 두 마크다운 리비전의 줄 단위 비교 |
| `create --input draft.json` | `create_draft_document` | 마크다운 초안 생성 |
| `save --input draft.json` | `save_draft` | 기준 리비전을 지정해 초안 저장 |

`node tools\ai-bridge\cli.mjs --help`로 전체 명령을 확인할 수 있습니다. 목록은 기본 50행이며, 다음 페이지 ID를 CLI의 `--after`에 전달합니다. `--input -`는 UTF-8 JSON을 표준 입력으로 읽습니다.

예를 들어 기존 문서 42의 리비전 3을 바탕으로 저장할 때 다음 JSON을 전달합니다.

```json
{
  "id": 42,
  "base_rev_no": 3,
  "title": "조사 시스템",
  "content": "## 성공 조건\n모든 단서를 찾으면 조사 완료로 표시한다.",
  "reason": "조사 완료 조건 명시"
}
```

생성에는 `title`, `content`, `reason`, `discipline`(`dev`, `art3d`, `common`)을 보내며, 상위 문서가 있으면 `parent_id`를 지정합니다. 사유는 양끝 공백을 제거한 뒤 2자 이상이고 본문은 UTF-8 기준 256KiB 이하입니다. 새 요청은 `request_id`를 생략할 수 있습니다. 자동 재시도는 같은 요청 ID를 사용합니다. 응답이 끊길 수 있는 작업에서는 UUID를 미리 지정하고, 같은 작업을 다시 보낼 때 요청 ID와 나머지 입력을 그대로 사용하세요. `PT409`의 원인이 `stale_base`이면 `head_rev_no`와 `by`를 보고 최신 내용을 검토한 뒤 새 요청으로 저장하세요.

## 검증과 0단계 의존성

```powershell
npx vitest run --config tools/ai-bridge/vitest.config.mjs
```

모의 Auth/PostgREST 응답으로 로그인, RPC 호출, 재시도, 도구 응답 마스킹을 검증합니다. Windows에서는 테스트 전용 이름공간으로 자격 증명 관리자와 두 프로세스의 파일 잠금도 검사하고 종료 전에 시험 항목을 지웁니다.

`db-contract.test.mjs`는 PGlite에 실제 마이그레이션을 적용합니다. 브리지에서 나가는 JSON을 AI 계정 권한으로 실제 RPC에 전달해 생성·저장, 사유와 위임 기록, 동일 요청 재시도, 오래된 리비전 충돌을 검사합니다.

프로필은 `get_my_profile()`에서 읽습니다. `create_document_v2(p jsonb)`에는 `reason`과 `kind: "markdown"`, `save_document_v2(p jsonb)`에는 `change_note` 및 `base_rev_no`를 보냅니다. 둘 다 `request_id`를 사용합니다. 조회는 `search(p_q text)`, `builds`, `v_build_items`, `v_documents`, `doc_revisions`를 사용합니다.

개발 DB 통합 후 오너 승인 범위에서 테스트용 AI 계정으로 로그인하고 `whoami → create → doc → save → diff`를 실행하세요. 같은 요청 ID로 `save`를 반복해 `duplicate: true`를, 새 요청 ID와 같은 이전 기준 리비전으로 다시 실행해 `PT409`를 확인합니다. 테스트 문서는 관리 계정에서 정리합니다.
