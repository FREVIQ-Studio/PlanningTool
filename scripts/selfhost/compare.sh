#!/usr/bin/env bash
# 원본(읽기 전용)과 자체 호스팅의 구조·권한 지표를 같은 질의로 비교한다. 모두 SAME이어야 한다.
#   SRC_URL_FILE, SRC_CA: dump.sh와 같다
: "${SRC_URL_FILE:?}" "${SRC_CA:?}"
# 읽기 전용은 세션 안에서 SET으로 건다. Supabase 풀러(Supavisor)는 PGOPTIONS를 무시한다(리허설에서 확인).
# pg_dump는 스스로 READ ONLY 트랜잭션으로 읽는다.
export PGSSLMODE=verify-full PGSSLROOTCERT="$SRC_CA"
RO=(-c 'set default_transaction_read_only = on')
U=$(cat "$SRC_URL_FILE")
Q=(
"select 'functions '||count(*)||' '||md5(string_agg(x, ';' order by x)) from (select n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'||p.prosecdef||coalesce(array_to_string(p.proconfig,','),'')||md5(p.prosrc)||pg_get_userbyid(p.proowner) x from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('app','public')) s"
"select 'relations '||count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('app','public') and c.relkind in ('r','v','m','p')"
"select 'triggers '||count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname in ('app','public','auth')"
"select 'policies '||count(*) from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('app','public','storage')"
"select 'rls '||count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('app','public') and c.relrowsecurity"
"select 'table_grants '||count(*)||' '||md5(string_agg(x, ';' order by x)) from (select table_schema||'.'||table_name||':'||grantee||':'||privilege_type x from information_schema.role_table_grants where table_schema in ('app','public') and grantee in ('anon','authenticated','service_role','postgres')) s"
"select 'exec_grants '||count(*)||' '||md5(string_agg(x, ';' order by x)) from (select r.routine_schema||'.'||r.routine_name||'('||pg_get_function_identity_arguments(p.oid)||'):'||r.grantee x from information_schema.role_routine_grants r join pg_proc p on p.oid=substring(r.specific_name from '_([0-9]+)$')::oid where r.routine_schema in ('app','public') and r.grantee in ('anon','authenticated','service_role','PUBLIC')) s"
"select 'default_acl '||md5(coalesce(string_agg(pg_get_userbyid(defaclrole)||defaclobjtype::text||defaclacl::text, ';' order by pg_get_userbyid(defaclrole)||defaclobjtype::text),'')) from pg_default_acl d join pg_namespace n on n.oid=d.defaclnamespace where n.nspname='public'"
"select 'publication '||string_agg(schemaname||'.'||tablename, ',') from pg_publication_tables where pubname='supabase_realtime'"
"select 'last_migration '||max(version) from supabase_migrations.schema_migrations"
"select 'storage_policies '||string_agg(polname, ',' order by polname) from pg_policy where polrelid='storage.objects'::regclass"
)
bad=0
for q in "${Q[@]}"; do
  a=$(psql "$U" -X -q -A -t "${RO[@]}" -c "$q" 2>&1); b=$(docker exec supabase-db psql -U supabase_admin -d postgres -X -q -A -t -c "$q" 2>&1)
  if [ "$a" = "$b" ]; then echo "SAME  $a"; else echo "DIFF  원본=[$a] 자체=[$b]"; bad=1; fi
done
exit $bad
