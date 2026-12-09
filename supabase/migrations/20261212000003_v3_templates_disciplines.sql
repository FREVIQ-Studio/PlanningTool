-- v0.3: 새 기획서 템플릿과 직군 표시를 관리자가 설정한다.
-- 템플릿은 모든 구성원이 읽고 관리자만 RPC로 바꾼다. 앱 번들의 기본 템플릿 5종과 캔버스 2종을 그대로 옮겨 심는다.
-- 직군 코드(dev, art3d, common, planning)는 문서·항목·프로필의 CHECK와 AI 브리지가 쓰므로 그대로 두고,
-- 표시 이름·순서·숨김만 설정한다.

-- ── 템플릿 ───────────────────────────────────────────────────
create table public.doc_templates (
  id bigint generated always as identity primary key,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  icon text not null default 'file-text' check (icon ~ '^[a-z0-9-]{1,40}$'),
  description text not null default '' check (char_length(description) <= 200),
  kind text not null default 'markdown' check (kind in ('markdown', 'canvas')),
  body text not null default '' check (octet_length(body) <= 200000),
  default_discipline text check (default_discipline in ('dev', 'art3d', 'common')),
  sort_order integer not null default 0,
  hidden boolean not null default false,
  -- 앱에 들어 있던 기본 템플릿의 이름표. 캔버스 기본 템플릿은 앱 코드가 본문을 만든다
  builtin_key text unique check (builtin_key ~ '^[a-z0-9-]{1,40}$'),
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id)
);
create index doc_templates_order_idx on public.doc_templates (sort_order, id);

alter table public.doc_templates enable row level security;
create policy members_read on public.doc_templates for select to authenticated using ((select app.is_member()));
grant select on public.doc_templates to authenticated;

insert into public.doc_templates (builtin_key, name, icon, description, kind, body, default_discipline, sort_order) values
  ('system-feature', '시스템 기능', 'settings', '기능의 목적, 흐름, 규칙과 예외를 정리합니다.', 'markdown', $tpl$## 목표와 범위

- 플레이어가 할 수 있게 되는 것
- 적용 모드와 빌드
- 관련 기획서와 선행 조건

## 기능 흐름

| 단계 | 플레이어 행동 또는 트리거 | 처리 규칙 | 결과와 피드백 |
| --- | --- | --- | --- |
| 진입 | | | |
| 진행 | | | |
| 종료 | | | |

## 규칙과 예외

- 실패, 취소, 중복 요청 처리
- 재진입 시 상태와 저장 데이터
- 다른 시스템에 미치는 영향

## 확인 항목

- [ ] 기본 흐름에서 목표한 결과를 확인한다.
- [ ] 실패·취소 후 다시 진입했을 때의 상태를 확인한다.
$tpl$, null, 10),
  ('ui-screen', 'UI 화면', 'monitor', '화면 구성, 상태, 입력과 전환을 정리합니다.', 'markdown', $tpl$## 화면 목적

- 진입 경로와 이탈 경로
- 화면에서 완료해야 하는 핵심 작업
- 관련 화면 또는 와이어프레임

## 화면 구성

| 영역 | 표시할 정보 | 조작 | 이동 또는 결과 |
| --- | --- | --- | --- |
| | | | |

## 상태별 동작

| 상태 | 표시 내용 | 가능한 조작과 복구 방법 |
| --- | --- | --- |
| 로딩 | | |
| 데이터 없음 | | |
| 오류 | | |
| 접근 제한 | | |

## 입력과 접근성

- 키보드·패드 조작과 초기 포커스, 포커스 이동 순서
- 화면 크기, 긴 문구, 확대 시 레이아웃

## 확인 항목

- [ ] 주요 조작을 마친 뒤 결과나 다음 행동을 확인할 수 있다.
- [ ] 각 상태의 문구와 입력 동작을 확인한다.
$tpl$, null, 20),
  ('monster', '몬스터/괴이 시트', 'skull', '행동 전이, 패턴, 수치를 한 장에 정리합니다.', 'markdown', $tpl$## 기본 정보

- 이름과 분류
- 등장 장소, 등장 조건, 동시 등장 수
- 플레이어에게 주는 위협과 대응 수단

## 행동과 전이

| 상태 | 진입 조건 | 행동 | 종료 조건과 다음 상태 |
| --- | --- | --- | --- |
| 대기 | | | |
| 탐지·추적 | | | |
| 공격·발동 | | | |
| 이탈·종료 | | | |

## 패턴

| 패턴 | 예고 연출 | 판정 범위와 지속 시간 | 회피·대응 | 재사용 조건 |
| --- | --- | --- | --- | --- |
| | | | | |

## 리소스와 난이도

- 모델, 애니메이션, 효과음, 이펙트 참조
- 난이도별 수치나 행동 차이, 처치 또는 회피 보상

## 확인 항목

- [ ] 예고만 보고 대응을 선택할 수 있다.
- [ ] 경계 이탈·리셋·다수 등장 시 동작을 확인한다.
$tpl$, null, 30),
  ('asset-3d', '3D 리소스 발주', 'box', '모델·텍스처·애니메이션 발주 사양을 정리합니다.', 'markdown', $tpl$## 발주 개요

- 리소스명과 사용처
- 담당과 납기
- 레퍼런스 이미지 또는 링크

## 제작 사양

| 항목 | 요구 사항 |
| --- | --- |
| 크기·단위·축·피벗 | |
| 폴리곤 예산과 LOD | |
| 텍스처 크기·맵 구성 | |
| 머티리얼·셰이더 | |
| 콜라이더·리깅·애니메이션 | |

## 납품물

| 파일 | 형식과 경로 | 파일명 규칙 |
| --- | --- | --- |
| 원본 | | |
| 엔진용 모델 | | |
| 텍스처 및 기타 파일 | | |

## 검수 기준

- [ ] 엔진에 불러온 뒤 크기·방향·머티리얼을 확인한다.
- [ ] 목표 카메라 거리와 조명에서 실루엣을 확인한다.
- [ ] 납품 목록, 성능 예산과 사양을 확인한다.
$tpl$, 'art3d', 40),
  ('balance', '밸런스 수치', 'scale', '수치 표와 조정 근거를 함께 남깁니다.', 'markdown', $tpl$## 목표

- 대상 시스템과 대상 빌드
- 조정하려는 플레이 경험과 관측 지표
- 비교할 기준 빌드와 테스트 조건

## 변경 수치

| 변수·데이터 키 | 단위 | 기존 값 | 변경 값 | 유효 범위 | 변경 근거 |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

## 적용 규칙

- 공식, 보정 순서, 반올림
- 난이도·레벨별 예외와 극단값
- 기존 저장 데이터에 적용하는 기준

## 검증

| 시나리오 | 입력과 조건 | 기대 결과 또는 허용 범위 | 실측 결과 |
| --- | --- | --- | --- |
| 기준값 | | | |
| 최솟값·최댓값 | | | |

- [ ] 동일 조건의 변경 전후 지표를 비교한다.
- [ ] 목표 범위를 벗어났을 때 되돌릴 값과 판단 기준을 기록한다.
$tpl$, null, 50),
  ('canvas-empty', '빈 캔버스', 'frame', '자유롭게 그리는 화이트보드입니다.', 'canvas', $tpl$$tpl$, null, 60),
  ('canvas-wireframe', 'UI 와이어프레임', 'layout', '화면 틀이 그려진 캔버스로 시작합니다.', 'canvas', $tpl$$tpl$, null, 70)
;

-- 만들기·고치기 한 번에: id가 있으면 고친다. 바꿀 수 있는 키만 받는다
create function public.save_doc_template(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_id bigint;
  t public.doc_templates;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  if exists (select 1 from jsonb_object_keys(p) k
      where k not in ('id', 'name', 'icon', 'description', 'kind', 'body', 'default_discipline', 'sort_order', 'hidden')) then
    perform app.fail('PT403', '바꿀 수 없는 항목이 있습니다.');
  end if;
  begin
    if p ? 'id' and jsonb_typeof(p->'id') <> 'null' then
      v_id := (p->>'id')::bigint;
      select * into t from public.doc_templates where id = v_id for update;
      if not found then perform app.fail('PT404', '템플릿을 찾을 수 없습니다.'); end if;
      update public.doc_templates set
        name = case when p ? 'name' then btrim(p->>'name') else name end,
        icon = case when p ? 'icon' then p->>'icon' else icon end,
        description = case when p ? 'description' then coalesce(p->>'description', '') else description end,
        kind = case when p ? 'kind' then p->>'kind' else kind end,
        body = case when p ? 'body' then coalesce(p->>'body', '') else body end,
        default_discipline = case when p ? 'default_discipline' then nullif(p->>'default_discipline', '') else default_discipline end,
        sort_order = case when p ? 'sort_order' then (p->>'sort_order')::integer else sort_order end,
        hidden = case when p ? 'hidden' then (p->>'hidden')::boolean else hidden end,
        updated_at = now(), updated_by = v_actor
      where id = v_id;
      perform app.log(v_actor, 'settings', 'template:' || v_id, 'update', format('템플릿 수정: %s', coalesce(btrim(p->>'name'), t.name)));
    else
      insert into public.doc_templates (name, icon, description, kind, body, default_discipline, sort_order, hidden, created_by, updated_by)
      values (btrim(p->>'name'), coalesce(p->>'icon', 'file-text'), coalesce(p->>'description', ''), coalesce(p->>'kind', 'markdown'),
        coalesce(p->>'body', ''), nullif(p->>'default_discipline', ''),
        coalesce((p->>'sort_order')::integer, (select coalesce(max(sort_order), 0) + 10 from public.doc_templates)),
        coalesce((p->>'hidden')::boolean, false), v_actor, v_actor)
      returning id into v_id;
      perform app.log(v_actor, 'settings', 'template:' || v_id, 'create', format('템플릿 추가: %s', btrim(p->>'name')));
    end if;
  exception
    when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range then
      perform app.fail('PT422', '템플릿 값이 올바르지 않습니다. (이름 1~60자, 설명 200자, 본문 200KB 이하)');
  end;
  return v_id;
end $$;

create function public.delete_doc_template(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  t public.doc_templates;
begin
  delete from public.doc_templates where id = p_id returning * into t;
  if not found then perform app.fail('PT404', '템플릿을 찾을 수 없습니다.'); end if;
  perform app.log(v_actor, 'settings', 'template:' || p_id, 'delete', format('템플릿 삭제: %s', t.name));
end $$;

-- 보이는 순서 그대로 id 목록을 받는다. 목록에 없는 템플릿은 뒤로 보낸다
create function public.reorder_doc_templates(p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
begin
  if p_ids is null or cardinality(p_ids) > 500 then perform app.fail('PT422', '순서 목록이 올바르지 않습니다.'); end if;
  perform 1 from public.doc_templates order by id for update;
  update public.doc_templates t set sort_order = coalesce(o.ord * 10, 100000 + t.id), updated_at = now(), updated_by = v_actor
  from public.doc_templates t2
  left join (select x.id, x.ord from unnest(p_ids) with ordinality as x(id, ord)) o on o.id = t2.id
  where t.id = t2.id;
  perform app.log(v_actor, 'settings', 'templates', 'reorder', '템플릿 순서 변경');
end $$;

-- ── 직군 표시 ────────────────────────────────────────────────
create table public.discipline_settings (
  code text primary key check (code in ('planning', 'dev', 'art3d', 'common')),
  label text not null check (char_length(btrim(label)) between 1 and 20),
  sort_order integer not null default 0,
  hidden boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id)
);
alter table public.discipline_settings enable row level security;
create policy members_read on public.discipline_settings for select to authenticated using ((select app.is_member()));
grant select on public.discipline_settings to authenticated;
insert into public.discipline_settings (code, label, sort_order) values
  ('planning', '기획', 10), ('dev', '개발', 20), ('art3d', '3D 아트', 30), ('common', '공통', 40);

-- [{code, label, sort_order, hidden}, ...]
create function public.save_discipline_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  r jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 10 then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  perform 1 from public.discipline_settings order by code for update;
  begin
    for r in select value from jsonb_array_elements(p) loop
      update public.discipline_settings set
        label = case when r ? 'label' then btrim(r->>'label') else label end,
        sort_order = case when r ? 'sort_order' then (r->>'sort_order')::integer else sort_order end,
        hidden = case when r ? 'hidden' then (r->>'hidden')::boolean else hidden end,
        updated_at = now(), updated_by = v_actor
      where code = r->>'code';
      if not found then perform app.fail('PT404', '없는 직군입니다.'); end if;
    end loop;
  exception
    when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range then
      perform app.fail('PT422', '직군 이름은 1~20자여야 합니다.');
  end;
  perform app.log(v_actor, 'settings', 'disciplines', 'update', '직군 표시 설정 변경');
end $$;

revoke execute on function public.save_doc_template(jsonb), public.delete_doc_template(bigint),
  public.reorder_doc_templates(bigint[]), public.save_discipline_settings(jsonb) from public, anon;
grant execute on function public.save_doc_template(jsonb), public.delete_doc_template(bigint),
  public.reorder_doc_templates(bigint[]), public.save_discipline_settings(jsonb) to authenticated;
