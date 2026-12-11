#!/usr/bin/env bash
# 덤프 → 자체 호스팅 Supabase DB(supabase-db 컨테이너). 빈 자체 호스팅(처음 기동 직후)에만 쓴다.
# 설계: docs/design/supabase-selfhost-migration.md
#   DUMP_DIR  dump.sh 결과 폴더
set -uo pipefail
D=${DUMP_DIR:-/opt/folio-migrate/dump}; cd "$D"
P="docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q"
R="docker exec -i -e PGOPTIONS=-csession_replication_role=replica supabase-db psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 -1"
t0=$(date +%s)
# 운영에는 있고 자체 호스팅 기본값에는 없는 확장
$P -v ON_ERROR_STOP=1 -c "create extension if not exists pg_trgm with schema extensions" || exit 1
# 구조. 'schema "public" already exists' 1건은 정상
$P < schema.sql > /dev/null 2> restore-schema.err
grep ERROR restore-schema.err | grep -v 'schema "public" already exists' && { echo "구조 복원 오류(위)"; exit 1; }
$P -v ON_ERROR_STOP=1 < extra.sql > /dev/null || exit 1
$P -v ON_ERROR_STOP=1 -c "alter publication supabase_realtime add table only public.change_log" || exit 1
# 데이터: 트리거를 끄고(replica) 한 트랜잭션으로
$R < data-app.sql > /dev/null || { echo "앱 데이터 복원 실패"; exit 1; }
$R < data-auth.sql > /dev/null || { echo "계정 데이터 복원 실패"; exit 1; }
# 권한을 운영과 똑같이: 자체 호스팅 기본 권한은 새 표·함수에 anon/authenticated 전체 권한을 주므로,
# 앱 객체 권한을 모두 걷고 덤프의 GRANT/REVOKE만 다시 적용한다. postgres의 public 기본 권한도 운영처럼 맞춘다.
{
echo "begin;"
cat <<'SQL'
do $$ declare r record; begin
  for r in select format('%s %s', case c.relkind when 'S' then 'SEQUENCE' else 'TABLE' end, c.oid::regclass) o from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('app','public','supabase_migrations') and c.relkind in ('r','v','m','p','S','f') loop
    execute 'revoke all on '||r.o||' from anon, authenticated, service_role, public'; end loop;
  for r in select p.oid::regprocedure o, p.prokind from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('app','public','supabase_migrations') loop
    execute format('revoke all on %s %s from anon, authenticated, service_role, public', case r.prokind when 'p' then 'procedure' else 'function' end, r.o); end loop;
  revoke all on schema app, supabase_migrations from anon, authenticated, service_role, public;
end $$;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
SQL
grep -E '^(GRANT|REVOKE) ' schema.sql
echo "commit;"
} > acl.sql
$P -v ON_ERROR_STOP=1 < acl.sql > /dev/null || { echo "권한 맞춤 실패"; exit 1; }
# 행 수 대조
bad=0
while IFS=$'\t' read -r t n; do
  m=$(docker exec supabase-db psql -U supabase_admin -d postgres -X -A -t -c "select count(*) from $t" 2>&1)
  [ "$m" = "$n" ] || { echo "행 수 다름: $t 원본=$n 복원=$m"; bad=1; }
done < counts-src.tsv
[ $bad = 0 ] || exit 1
echo "restore ok: $(( $(date +%s) - t0 ))s, rows $(awk -F'\t' '{s+=$2} END{print s}' counts-src.tsv)"
