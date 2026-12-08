select plan(2);
select is(
  array(select (n.nspname || '.' || c.relname)::text from pg_class c
    join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r','p')
    and (n.nspname = 'public' or (n.nspname = 'app' and c.relname = 'password_resets'))
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
    order by n.nspname || '.' || c.relname),
  array(select qualified from backup_table_order order by qualified),
  '백업 목록은 public 베이스 테이블과 app.password_resets 전체를 덮는다'
);
select is((select count(*)::int from pg_constraint c
  join backup_table_order child on to_regclass(child.qualified) = c.conrelid
  join backup_table_order parent on to_regclass(parent.qualified) = c.confrelid
  where c.contype = 'f' and not c.condeferrable and child.ordinal <= parent.ordinal and child.qualified <> parent.qualified),
  0, '모든 일반 FK 부모는 자식보다 먼저 복구된다');
select * from finish();
