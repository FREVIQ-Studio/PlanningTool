-- 마지막 복구 시험 결과 (docs/design/folio-server-design.md 6.2)
-- 서버 PC의 messenger/installer/tools/Test-FolioRestoreDrill.ps1이 끝에 결과 요약을 남기고, 관리자 화면과 pt가 읽는다.
-- 앱에서 복구를 실행하는 길은 없다. 기록은 서버 PC의 DB 관리자만 한다(앱 역할에는 실행 권한을 주지 않는다).
-- 비밀·원문 오류는 담지 않는다. 자세한 기록은 서버 PC의 logs\restore-drill-<시각>.txt에만 있다.
create table app.restore_drills (
  id bigint generated always as identity primary key,
  drilled_at timestamptz not null,
  ok boolean not null,
  -- 시험한 백업(yyyy-MM-dd 또는 yyyy-MM-dd.HHmmss). 백업을 고르기 전에 멈췄으면 비어 있다
  backup_stamp text check (backup_stamp ~ '^\d{4}-\d{2}-\d{2}(\.\d{6}(-\d{1,4})?)?$'),
  tables integer check (tables >= 0),
  total_rows bigint check (total_rows >= 0),
  changed_tables integer check (changed_tables >= 0),
  files integer check (files >= 0),
  file_rows integer check (file_rows >= 0),
  failed text[] not null default '{}',
  created_at timestamptz not null default now(),
  check (ok = (cardinality(failed) = 0))
);
create index restore_drills_recent on app.restore_drills (drilled_at desc, id desc);
alter table app.restore_drills enable row level security;
revoke all on app.restore_drills from public, anon, authenticated, service_role;

create function app.record_restore_drill(p jsonb) returns bigint
language plpgsql set search_path = '' as $$
declare v_id bigint;
begin
  insert into app.restore_drills (drilled_at, ok, backup_stamp, tables, total_rows, changed_tables, files, file_rows, failed)
  values (
    coalesce((p->>'drilled_at')::timestamptz, now()),
    (p->>'ok')::boolean,
    nullif(p->>'backup_stamp', ''),
    (p->>'tables')::integer, (p->>'total_rows')::bigint, (p->>'changed_tables')::integer,
    (p->>'files')::integer, (p->>'file_rows')::integer,
    coalesce((select array_agg(left(x.v, 80) order by x.n)
              from jsonb_array_elements_text(coalesce(p->'failed', '[]'::jsonb)) with ordinality x(v, n) where x.n <= 20), '{}')
  ) returning id into v_id;
  -- 최근 50번만 둔다
  delete from app.restore_drills d where d.id not in (
    select k.id from app.restore_drills k order by k.drilled_at desc, k.id desc limit 50);
  return v_id;
end $$;
revoke all on function app.record_restore_drill(jsonb) from public, anon, authenticated, service_role;

create function app.get_restore_drills_admin__core() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return jsonb_build_object('drills', coalesce((
    select jsonb_agg(jsonb_build_object(
      'drilled_at', d.drilled_at, 'ok', d.ok, 'backup_stamp', d.backup_stamp, 'tables', d.tables, 'total_rows', d.total_rows,
      'changed_tables', d.changed_tables, 'files', d.files, 'file_rows', d.file_rows, 'failed', to_jsonb(d.failed)
    ) order by d.drilled_at desc, d.id desc)
    from (select * from app.restore_drills order by drilled_at desc, id desc limit 5) d), '[]'::jsonb));
end $$;
revoke all on function app.get_restore_drills_admin__core() from public, anon, authenticated, service_role;

insert into app.pt_ops (op, cap, is_write) values ('get_restore_drills_admin', 'admin.ops', false);

create function public.get_restore_drills_admin() returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('get_restore_drills_admin');
  v_result := app.get_restore_drills_admin__core();
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.get_restore_drills_admin() from public;
grant execute on function public.get_restore_drills_admin() to authenticated, service_role;

notify pgrst, 'reload schema';
