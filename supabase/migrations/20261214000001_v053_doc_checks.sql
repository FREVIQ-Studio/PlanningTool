-- v0.5.3: 기획서 "확인함" 체크
-- 팀원이 기획서를 읽고 확인했는지 사용자별로 체크·해제한다(계정에 저장, 다른 PC에서도 유지).
-- 체크할 때의 원본 최신 리비전과 최신 확정 리비전을 함께 기록하고, 원본이 그 뒤로 새 리비전·새 확정 버전을 얻으면
-- v_doc_checks.stale이 true가 되어 앱이 "수정됨, 다시 확인 필요"로 보여 준다.
-- 확정본 열람 확인(acks)과 다르다: acks는 확정 리비전 단위의 불변 영수증이고, 이 체크는 사용자가 켜고 끄는 문서 단위 표시다.
-- 팀원 누가 확인했는지 보이도록 회원은 모두의 체크를 읽는다. 쓰기는 set_doc_check로만 한다.

create table public.doc_checks (
  user_id uuid not null references public.profiles(id),
  document_id bigint not null references public.documents(id),
  checked_at timestamptz not null default now(),
  head_rev_id bigint not null references public.doc_revisions(id),
  published_rev_id bigint references public.doc_revisions(id),
  primary key (user_id, document_id)
);
create index doc_checks_document on public.doc_checks (document_id);
alter table public.doc_checks enable row level security;
create policy doc_checks_members on public.doc_checks for select to authenticated
  using ((select app.is_member()));
revoke all on public.doc_checks from public, anon, authenticated;
grant select on public.doc_checks to authenticated;

-- 체크(p_checked = true)는 지금 원본 상태를 기록하고, 다시 체크하면 그 시점으로 갱신한다(다시 확인).
-- 해제는 행을 지운다. 반환: {checked, checked_at, stale}
create function app.set_doc_check__core(p_document_id bigint, p_checked boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_human();
  d public.documents;
  v_at timestamptz := now();
begin
  if not app.is_member() then perform app.fail('PT403', '회원만 사용할 수 있습니다.'); end if;
  -- 사람이 읽었는지를 나타내므로 AI 계정은 체크하지 않는다(위임 역할과 능력에 관계없이).
  if exists (select 1 from public.profiles where id = uid and is_ai) then
    perform app.fail('PT403', '사람 계정에서만 사용할 수 있습니다.', jsonb_build_object('reason', 'human_only'));
  end if;
  if p_document_id is null or p_document_id <= 0 or p_checked is null then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  select * into d from public.documents where id = p_document_id for share;
  if not found or d.deleted_at is not null then perform app.fail('PT404', '기획서를 찾을 수 없습니다.'); end if;
  if not p_checked then
    delete from public.doc_checks where user_id = uid and document_id = d.id;
    return jsonb_build_object('checked', false, 'checked_at', null, 'stale', false);
  end if;
  insert into public.doc_checks (user_id, document_id, checked_at, head_rev_id, published_rev_id)
  values (uid, d.id, v_at, d.head_rev_id, d.latest_published_rev_id)
  on conflict (user_id, document_id) do update
    set checked_at = excluded.checked_at, head_rev_id = excluded.head_rev_id, published_rev_id = excluded.published_rev_id;
  return jsonb_build_object('checked', true, 'checked_at', v_at, 'stale', false);
end $$;
revoke execute on function app.set_doc_check__core(bigint, boolean) from public, anon, authenticated, service_role;

-- AI 게이트 래퍼 (gen-gate-wrappers.mjs와 같은 형태). 사람만 체크하므로 AI는 원래 함수에서 거절된다.
-- 생성기는 20261213000003 앞의 함수만 감싸므로 이후 마이그레이션의 쓰기 RPC는 같은 형태로 직접 둔다.
insert into app.pt_ops (op, cap, is_write) values ('set_doc_check', 'ack', true);
create function public.set_doc_check(p_document_id bigint, p_checked boolean) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('set_doc_check');
  v_result := app.set_doc_check__core(p_document_id, p_checked);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.set_doc_check(bigint, boolean) from public;
grant execute on function public.set_doc_check(bigint, boolean) to authenticated, service_role;

-- 읽기: 체크마다 확인한 사람 이름과 다시 확인 필요 여부. 삭제된 기획서·비활성 사용자는 뺀다.
create view public.v_doc_checks with (security_invoker = true) as
select c.document_id, c.user_id, p.display_name, c.checked_at,
  (d.head_rev_id is distinct from c.head_rev_id
    or d.latest_published_rev_id is distinct from c.published_rev_id) as stale
from public.doc_checks c
join public.documents d on d.id = c.document_id and d.deleted_at is null
join public.profiles p on p.id = c.user_id and p.status = 'active';
revoke all on public.v_doc_checks from public, anon, authenticated;
grant select on public.v_doc_checks to authenticated;

notify pgrst, 'reload schema';
