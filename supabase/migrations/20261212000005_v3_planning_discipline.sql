-- v0.3.1: 기획 직군(planning)도 기획서·반영 항목·이슈·템플릿 직군으로 고를 수 있게 한다.
-- 사람 직군(profiles)은 처음부터 planning을 허용했지만, 작업 직군 목록에는 없어서
-- 기획 소속 사용자가 기획서·이슈를 만들 때 자기 직군을 고르지 못했다.
-- 기존 값은 그대로 두고 허용 목록만 넓힌다. 이전 앱(0.2/0.3)은 planning 값을 읽어도 이름만 비어 보인다.
alter table public.documents drop constraint documents_discipline_check,
  add constraint documents_discipline_check check (discipline in ('planning', 'dev', 'art3d', 'common'));
alter table public.build_items drop constraint build_items_discipline_check,
  add constraint build_items_discipline_check check (discipline in ('planning', 'dev', 'art3d', 'common'));
alter table public.issues drop constraint issues_discipline_check,
  add constraint issues_discipline_check check (discipline is null or discipline in ('planning', 'dev', 'art3d', 'common'));
alter table public.doc_templates drop constraint doc_templates_default_discipline_check,
  add constraint doc_templates_default_discipline_check check (default_discipline in ('planning', 'dev', 'art3d', 'common'));

create or replace function app.check_doc_discipline(p_discipline text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_discipline is null or p_discipline not in ('planning', 'dev', 'art3d', 'common') then
    raise exception using errcode = 'PT422', message = '직군은 planning, dev, art3d, common 중 하나여야 합니다.';
  end if;
end $$;

create or replace function app.check_item_discipline(p text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p is null or p not in ('planning', 'dev', 'art3d', 'common') then
    raise exception using errcode = 'PT422', message = '직군은 planning, dev, art3d, common 중 하나여야 합니다.';
  end if;
end $$;
