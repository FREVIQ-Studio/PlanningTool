-- 기획서 문단·구절 댓글
-- comments.anchor에 글 위치를 담는다: {type:'text', quote, prefix, suffix, nth}. 위치는 본문을 그린 글자로 찾는다.
-- 배포된 add_comment의 시그니처와 뜻(마크다운에는 핀 거부)은 그대로 두고 새 인자 모양은 add_comment_v2에 둔다.
-- 구버전 앱은 anchor를 읽지 않고 일반 댓글로 보여 준다.

-- 글 위치 검사. 알 수 없는 키는 거부한다(나중에 뜻을 정할 수 있게).
create function app.is_text_anchor(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(
    jsonb_typeof(p) = 'object'
    and p->>'type' = 'text'
    and jsonb_typeof(p->'quote') = 'string' and char_length(btrim(p->>'quote')) between 1 and 1000
    and (not p ? 'prefix' or (jsonb_typeof(p->'prefix') = 'string' and char_length(p->>'prefix') <= 64))
    and (not p ? 'suffix' or (jsonb_typeof(p->'suffix') = 'string' and char_length(p->>'suffix') <= 64))
    and (not p ? 'nth' or (jsonb_typeof(p->'nth') = 'number' and p->>'nth' ~ '^[0-9]{1,6}$'))
    and (p - array['type','quote','prefix','suffix','nth']) = '{}'::jsonb, false)
$$;
revoke execute on function app.is_text_anchor(jsonb) from public, anon, authenticated, service_role;

-- p: {target_type, target_id, body, kind, parent_id?, anchor?}
-- 대상·내용·답글·한도 검사는 add_comment와 같다. 글 위치는 마크다운 기획서 리비전의 최상위 댓글에만 붙는다.
create function app.add_comment_v2__core(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_anchor jsonb;
  v_text boolean;
  v_type text;
  v_target bigint;
  v_id bigint;
begin
  if p is null or jsonb_typeof(p) <> 'object'
    or jsonb_typeof(p->'target_type') is distinct from 'string'
    or coalesce(p->>'target_id', '') !~ '^[1-9][0-9]{0,14}$'
    or (p ? 'parent_id' and jsonb_typeof(p->'parent_id') <> 'null' and p->>'parent_id' !~ '^[1-9][0-9]{0,14}$') then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  v_type := p->>'target_type';
  v_target := (p->>'target_id')::bigint;
  v_anchor := nullif(p->'anchor', 'null'::jsonb);
  v_text := v_anchor is not null and jsonb_typeof(v_anchor) = 'object' and v_anchor ? 'type';
  if v_text then
    if not app.is_text_anchor(v_anchor) then
      perform app.fail('PT422', '댓글을 달 구절은 1~1,000자여야 합니다.');
    end if;
    if v_type <> 'revision' or nullif(p->>'parent_id', '') is not null or exists (
      select 1 from public.doc_revisions r join public.documents d on d.id = r.document_id where r.id = v_target and d.kind <> 'markdown'
    ) then
      perform app.fail('PT422', '구절 댓글은 글 기획서의 리비전에만 달 수 있습니다.');
    end if;
  end if;
  v_id := app.add_comment__core(v_type, v_target, p->>'body', p->>'kind', (p->>'parent_id')::bigint,
    case when v_text then null else v_anchor end);
  if v_text then
    update public.comments set anchor = v_anchor where id = v_id;
  end if;
  return v_id;
end $$;
revoke execute on function app.add_comment_v2__core(jsonb) from public, anon, authenticated, service_role;

-- AI 게이트 래퍼 (gen-gate-wrappers.mjs와 같은 형태)
insert into app.pt_ops (op, cap, is_write) values ('add_comment_v2', 'comment', true);
create function public.add_comment_v2(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('add_comment_v2');
  v_result := app.add_comment_v2__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.add_comment_v2(jsonb) from public, anon;
grant execute on function public.add_comment_v2(jsonb) to authenticated, service_role;

-- 읽기: 한 기획서의 모든 리비전 댓글. 이전 리비전 댓글을 모아 보는 데 쓴다.
create view public.v_doc_comments with (security_invoker = true) as
select c.id, c.target_type, c.target_id, c.parent_id, c.kind, c.body, c.anchor, c.resolved_at, c.resolved_by,
  c.created_at, c.created_by, c.edited_at, c.deleted_at,
  r.document_id, r.rev_no, r.version_no, p.display_name as author_name
from public.comments c
join public.doc_revisions r on r.id = c.target_id
left join public.profiles p on p.id = c.created_by
where c.target_type = 'revision';
revoke all on public.v_doc_comments from public, anon, authenticated;
grant select on public.v_doc_comments to authenticated;

notify pgrst, 'reload schema';
