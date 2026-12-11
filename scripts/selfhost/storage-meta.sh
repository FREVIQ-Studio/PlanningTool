#!/usr/bin/env bash
# 첨부를 API로 올린 뒤(소유자는 비어 있다) 원본의 owner·owner_id·시각·user_metadata를 되살리고 대조한다.
#   DUMP_DIR  dump.sh 결과 폴더(objects-meta.csv)
set -uo pipefail
D=${DUMP_DIR:-/opt/folio-migrate/dump}
docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 <<SQL || exit 1
begin;
create temp table m (bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz, updated_at timestamptz, last_accessed_at timestamptz, user_metadata jsonb);
copy m from stdin csv;
$(cat "$D/objects-meta.csv")
\.
update storage.objects o set owner=m.owner, owner_id=m.owner_id, created_at=m.created_at, updated_at=m.updated_at, last_accessed_at=m.last_accessed_at, user_metadata=m.user_metadata
  from m where o.bucket_id=m.bucket_id and o.name=m.name;
select 'objects', (select count(*) from m) src, (select count(*) from storage.objects o join m using (bucket_id, name) where o.owner is not distinct from m.owner and o.owner_id is not distinct from m.owner_id) matched;
commit;
SQL
