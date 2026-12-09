-- v0.3.4: 목록의 N(새로 생김)·U(최근 바뀜) 표시를 사용자가 열어 본 뒤에는 지운다.
-- 지금까지 N/U는 "최근 3일 안에 생기거나 바뀜"만 보고 붙어서, 확인한 뒤에도 남았다.
-- 사용자별로 마지막으로 연 시각을 계정에 저장한다(다른 PC·재시작 뒤에도 유지, 다른 사람에게는 영향 없음).
-- 표시 기간(3일)보다 오래된 기록은 쓸모가 없어 저장할 때 정리한다.

create table public.entity_views (
  user_id uuid not null references public.profiles(id),
  entity_type text not null check (entity_type in ('item', 'document')),
  entity_id bigint not null check (entity_id > 0),
  seen_at timestamptz not null default now(),
  primary key (user_id, entity_type, entity_id)
);
create index entity_views_user_seen on public.entity_views (user_id, seen_at);
alter table public.entity_views enable row level security;
create policy entity_views_self on public.entity_views for select to authenticated
  using (user_id = (select auth.uid()) and (select app.is_member()));
revoke all on public.entity_views from public, anon, authenticated;
grant select on public.entity_views to authenticated;

create function public.mark_entity_seen(p_type text, p_id bigint) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.actor();
  v_at timestamptz := now();
begin
  if not app.is_member() then perform app.fail('PT403', '회원만 사용할 수 있습니다.'); end if;
  if p_type is null or p_type not in ('item', 'document') or p_id is null or p_id <= 0 then
    perform app.fail('PT422', '확인 대상이 올바르지 않습니다.');
  end if;
  insert into public.entity_views (user_id, entity_type, entity_id, seen_at) values (uid, p_type, p_id, v_at)
  on conflict (user_id, entity_type, entity_id) do update set seen_at = excluded.seen_at;
  delete from public.entity_views where user_id = uid and seen_at < v_at - interval '7 days';
  return v_at;
end $$;

revoke all on function public.mark_entity_seen(text, bigint) from public, anon;
grant execute on function public.mark_entity_seen(text, bigint) to authenticated;
