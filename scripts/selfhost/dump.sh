#!/usr/bin/env bash
# Supabase 클라우드(운영) → 덤프. 읽기 전용 세션으로만 접속한다. 설계: docs/design/supabase-selfhost-migration.md
#   SRC_URL_FILE  원본 DB 접속 URL이 든 파일(권한 600). URL은 argv·로그에 남기지 않는다.
#   SRC_CA        원본 DB CA 인증서 파일
#   DUMP_DIR      결과 폴더(기본 /opt/folio-migrate/dump). 팀 데이터·비밀번호 해시가 들어가므로 root 전용(700)
set -euo pipefail
: "${SRC_URL_FILE:?}" "${SRC_CA:?}"
D=${DUMP_DIR:-/opt/folio-migrate/dump}
# 읽기 전용은 세션 안에서 SET으로 건다. Supabase 풀러(Supavisor)는 PGOPTIONS를 무시한다(리허설에서 확인).
# pg_dump는 스스로 READ ONLY 트랜잭션으로 읽는다.
export PGSSLMODE=verify-full PGSSLROOTCERT="$SRC_CA"
RO=(-c 'set default_transaction_read_only = on')
U=$(cat "$SRC_URL_FILE")
rm -rf "$D"; mkdir -p "$D"; chmod 700 "$D"; cd "$D"
t0=$(date +%s)
# 1) 앱 스키마 구조(app, public, supabase_migrations)
pg_dump "$U" --schema-only --quote-all-identifiers -n app -n public -n supabase_migrations -f schema.sql
# 2) Supabase 관리 스키마 안의 앱 객체: auth.users 트리거, storage.objects 정책
psql "$U" -X -q -A -t "${RO[@]}" -c "select pg_get_triggerdef(t.oid)||';' from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace join pg_proc p on p.oid=t.tgfoid join pg_namespace pn on pn.oid=p.pronamespace where not t.tgisinternal and n.nspname='auth' and pn.nspname='app' order by t.tgname" > extra.sql
psql "$U" -X -q -A -t "${RO[@]}" -c "select format('CREATE POLICY %I ON storage.objects AS %s FOR %s TO %s%s%s;', p.polname, case when p.polpermissive then 'PERMISSIVE' else 'RESTRICTIVE' end, case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end, (select string_agg(case when r=0 then 'public' else quote_ident(pg_get_userbyid(r)) end, ', ') from unnest(p.polroles) r), coalesce(' USING ('||pg_get_expr(p.polqual,p.polrelid)||')',''), coalesce(' WITH CHECK ('||pg_get_expr(p.polwithcheck,p.polrelid)||')','')) from pg_policy p where p.polrelid='storage.objects'::regclass order by p.polname" >> extra.sql
# 3) 데이터: 앱 스키마 전체 / 계정(비밀번호 해시)·세션·갱신 토큰·버킷 (-n과 -t를 섞으면 -t만 나오므로 나눈다)
pg_dump "$U" --data-only --quote-all-identifiers -n app -n public -n supabase_migrations -f data-app.sql
pg_dump "$U" --data-only --quote-all-identifiers \
  -t auth.users -t auth.identities -t auth.sessions -t auth.refresh_tokens -t auth.mfa_amr_claims \
  -t storage.buckets -f data-auth.sql
# 4) 첨부 목록과 검증용 행 수
psql "$U" -X -q -A -F $'\t' -t "${RO[@]}" -c "select bucket_id, name, coalesce(metadata->>'mimetype',''), coalesce(metadata->>'size','0') from storage.objects order by name" > objects.tsv
# 첨부 소유자·시각(앱 RPC가 owner로 올린 사람을 확인한다). 파일을 올린 뒤 storage-meta.sh가 되살린다
psql "$U" -X -q "${RO[@]}" -c "\\copy (select bucket_id, name, owner, owner_id, created_at, updated_at, last_accessed_at, user_metadata from storage.objects order by name) to 'objects-meta.csv' csv"
psql "$U" -X -q -A -t "${RO[@]}" -c "select format('%s.%s', schemaname, relname) from pg_stat_user_tables where schemaname in ('app','public') order by 1" > tables.txt
: > counts-src.tsv
for t in $(cat tables.txt) auth.users auth.identities auth.sessions auth.refresh_tokens storage.buckets; do
  printf '%s\t%s\n' "$t" "$(psql "$U" -X -q -A -t "${RO[@]}" -c "select count(*) from $t")" >> counts-src.tsv
done
echo "dump ok: $(( $(date +%s) - t0 ))s, objects $(wc -l < objects.tsv), rows $(awk -F'\t' '{s+=$2} END{print s}' counts-src.tsv)"
