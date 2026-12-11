#!/usr/bin/env bash
# 되돌리기(이전 뒤): 자체 호스팅의 데이터(앱 스키마 + 계정·세션)를 떠서 대상 DB에 통째로 다시 넣는다.
# 대상은 구조가 이미 있는 DB(클라우드)다. 한 트랜잭션: 실패하면 대상은 그대로다. 첨부는 storage-copy.mjs를 반대로 돌린다.
# 설계: docs/design/supabase-selfhost-migration.md 7장
#   TARGET_PSQL  대상에 붙는 psql 명령(예: psql "$(cat url-file)"). 대상 접속 정보는 argv·로그에 남기지 않도록 파일에서 읽는다.
#   OUT_DIR      자체 호스팅에서 뜬 데이터를 둘 폴더(700)
set -uo pipefail
: "${TARGET_PSQL:?}"
O=${OUT_DIR:-/opt/folio-migrate/rollback}
rm -rf "$O"; mkdir -p "$O"; chmod 700 "$O"; cd "$O"
t0=$(date +%s)
SRC="docker exec supabase-db pg_dump -U supabase_admin -d postgres --data-only --quote-all-identifiers"
$SRC -n app -n public -n supabase_migrations > data-app.sql || exit 1
$SRC -t auth.users -t auth.identities -t auth.sessions -t auth.refresh_tokens -t auth.mfa_amr_claims > data-auth.sql || exit 1
# 지울 표: 덤프에 든 표 그대로(COPY 대상)
grep -h '^COPY ' data-app.sql data-auth.sql | awk '{print $2}' | paste -sd, > tables.txt
{
  echo "\\set ON_ERROR_STOP on"
  echo "begin;"
  echo "set local session_replication_role = replica;"
  # CASCADE: auth.users를 가리키는 일회성 표(one_time_tokens, flow_state 등)도 비운다. 버킷·첨부 행은 건드리지 않는다
  echo "truncate $(cat tables.txt) cascade;"
  sed -E '/^SET (transaction_timeout|default_table_access_method)/d' data-app.sql
  sed -E '/^SET (transaction_timeout|default_table_access_method)/d' data-auth.sql
  echo "commit;"
} > load.sql
$TARGET_PSQL -X -q < load.sql > /dev/null || { echo "되돌려 넣기 실패: 대상은 바뀌지 않았다"; exit 1; }
echo "rollback-data ok: $(( $(date +%s) - t0 ))s, tables $(tr ',' '\n' < tables.txt | wc -l)"
