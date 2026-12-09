-- v0.3: 새 기획서 템플릿과 직군 표시 설정 (읽기는 구성원 모두, 쓰기는 관리자만)
select no_plan();

select tests.put('admin', tests.create_user('adm_tpl', 'admin')::text);
select tests.put('ed', tests.create_user('ed_tpl', 'editor')::text);
select tests.put('vw', tests.create_user('vw_tpl', 'viewer')::text);

-- ── 심은 기본 템플릿 ──
-- 관리자는 기본 템플릿도 지울 수 있다(팀 서버에서 실제로 지움). 그래서 심은 행 개수·특정 행에 기대지 않고,
-- 남아 있는 기본 템플릿이 알려진 7종 안에 있고 원래 순서를 지키는지만 본다. 지워진 행의 내용 검사는 건너뛴다.
select tests.put('log0', (select count(*)::text from public.change_log where entity_type = 'settings' and entity_id like 'template%'));
select ok((select count(*) from public.doc_templates where builtin_key is not null
    and builtin_key not in ('system-feature','ui-screen','monster','asset-3d','balance','canvas-empty','canvas-wireframe')) = 0
  and (select count(*) from public.doc_templates where builtin_key is not null) <= 7,
  '기본 템플릿은 앱 기본 5종 + 캔버스 2종 안에서만 심음');
select is((select string_agg(builtin_key, ',' order by sort_order) from public.doc_templates),
  (select string_agg(k, ',' order by o) from unnest(array['system-feature','ui-screen','monster','asset-3d','balance','canvas-empty','canvas-wireframe'])
     with ordinality as e(k, o) where exists (select 1 from public.doc_templates where builtin_key = e.k)),
  '남은 기본 템플릿은 기존 순서 유지');
select case when exists (select 1 from public.doc_templates where builtin_key = 'monster')
  then ok((select body like '%## 행동과 전이%' from public.doc_templates where builtin_key = 'monster'), '본문도 그대로 옮김')
  else skip('monster 기본 템플릿이 지워져 본문 검사를 건너뜀', 1) end;
select case when exists (select 1 from public.doc_templates where builtin_key = 'asset-3d')
  then is((select default_discipline from public.doc_templates where builtin_key = 'asset-3d'), 'art3d', '3D 발주는 3D 아트 직군 기본값')
  else skip('asset-3d 기본 템플릿이 지워져 직군 검사를 건너뜀', 1) end;
select ok(not exists (select 1 from public.doc_templates where kind = 'canvas' and builtin_key is not null and body <> ''),
  '캔버스 기본 템플릿 본문은 앱이 만든다');

-- ── 읽기 ──
select is(tests.count_as(tests.u('vw'), 'select * from public.doc_templates')::int,
  (select count(*)::int from public.doc_templates), 'viewer도 템플릿을 모두 읽음');
select is(tests.count_as(tests.u('ed'), 'select * from public.discipline_settings')::int, 4, '직군 설정도 모두 읽음');
select is(tests.try_as(tests.u('ed'), $$insert into public.doc_templates (name) values ('직접')$$), '42501', '표에 직접 쓰지 못함');
select is(tests.try_as(tests.u('admin'), $$update public.doc_templates set name = 'x'$$), '42501', '관리자도 표에 직접 쓰지 못함(RPC만)');

-- ── 쓰기 권한 ──
-- 순서·삭제 검사에 쓸 기존 템플릿: 맨 뒤 기본 템플릿(없으면 맨 뒤 템플릿). 원래는 balance였다.
select tests.put('b', (select id::text from public.doc_templates order by (builtin_key is not null) desc, sort_order desc, id desc limit 1));
select is(tests.try_as(tests.u('ed'), $$select public.save_doc_template('{"name":"편집자 템플릿"}'::jsonb)$$), 'PT403', 'editor는 템플릿 추가 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.delete_doc_template(%s)$$, tests.id('b'))), 'PT403', 'editor는 삭제 불가');
select is(tests.try_as(tests.u('ed'), $$select public.reorder_doc_templates(array[1]::bigint[])$$), 'PT403', 'editor는 순서 변경 불가');
select is(tests.try_as(tests.u('ed'), $$select public.save_discipline_settings('[{"code":"dev","label":"프로그래밍"}]'::jsonb)$$), 'PT403', 'editor는 직군 설정 불가');

-- ── 관리자 ──
select tests.put('t1', tests.val_as(tests.u('admin'),
  $$select public.save_doc_template('{"name":"퀘스트","icon":"map","description":"퀘스트 흐름","body":"## 목표\n\n## 보상\n","default_discipline":"dev"}'::jsonb)$$));
select ok((select name = '퀘스트' and icon = 'map' and kind = 'markdown' and not hidden and created_by = tests.u('admin')
  and sort_order > (select max(sort_order) from public.doc_templates where builtin_key is not null)
  from public.doc_templates where id = tests.id('t1')::bigint), '관리자는 템플릿을 추가(맨 뒤)');
select is(tests.try_as(tests.u('admin'), format($$select public.save_doc_template('{"id":%s,"name":"퀘스트 v2","hidden":true}'::jsonb)$$, tests.id('t1'))), 'ok', '관리자는 고침');
select ok((select name = '퀘스트 v2' and hidden and description = '퀘스트 흐름' from public.doc_templates where id = tests.id('t1')::bigint), '보낸 키만 바뀜');
select is(tests.try_as(tests.u('admin'), $$select public.save_doc_template('{"name":""}'::jsonb)$$), 'PT422', '빈 이름 거부');
select is(tests.try_as(tests.u('admin'), $$select public.save_doc_template('{"name":"x","kind":"pdf"}'::jsonb)$$), 'PT422', '모르는 종류 거부');
select is(tests.try_as(tests.u('admin'), $$select public.save_doc_template('{"name":"x","icon":"<svg>"}'::jsonb)$$), 'PT422', '아이콘 이름 형식 검사');
select is(tests.try_as(tests.u('admin'), $$select public.save_doc_template('{"name":"x","default_discipline":"sound"}'::jsonb)$$), 'PT422', '없는 직군 거부');
select is(tests.try_as(tests.u('admin'), $$select public.save_doc_template('{"name":"x","builtin_key":"monster"}'::jsonb)$$), 'PT403', '기본 이름표는 못 바꿈');
select is(tests.try_as(tests.u('admin'), $$select public.save_doc_template('{"id":999999,"name":"x"}'::jsonb)$$), 'PT404', '없는 템플릿');

-- 순서: 보낸 순서대로, 빠진 것은 뒤로 (기대값은 바꾸기 전 순서에서 만든다)
select tests.put('order0', concat_ws(',', tests.id('t1'), tests.id('b'),
  (select string_agg(id::text, ',' order by sort_order, id) from public.doc_templates
    where id not in (tests.id('t1')::bigint, tests.id('b')::bigint))));
select is(tests.try_as(tests.u('admin'), format($$select public.reorder_doc_templates(array[%s, %s]::bigint[])$$,
  tests.id('t1'), tests.id('b'))), 'ok', '관리자는 순서를 바꿈');
select is((select string_agg(id::text, ',' order by sort_order, id) from public.doc_templates),
  tests.id('order0'), '보낸 순서가 앞, 나머지는 원래 순서로 뒤');

select is(tests.try_as(tests.u('admin'), format($$select public.delete_doc_template(%s)$$, tests.id('t1'))), 'ok', '관리자는 삭제');
select is((select count(*)::int from public.doc_templates where id = tests.id('t1')::bigint), 0, '삭제됨');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_doc_template(%s)$$, tests.id('t1'))), 'PT404', '두 번 삭제는 404');

-- 직군 표시
select is(tests.try_as(tests.u('admin'), $$select public.save_discipline_settings('[{"code":"dev","label":"프로그래밍","sort_order":5},{"code":"common","hidden":true}]'::jsonb)$$),
  'ok', '관리자는 직군 이름·순서·숨김을 바꿈');
select ok((select label = '프로그래밍' and sort_order = 5 from public.discipline_settings where code = 'dev')
  and (select hidden and label = '공통' from public.discipline_settings where code = 'common'), '보낸 값만 바뀜');
select is(tests.try_as(tests.u('admin'), $$select public.save_discipline_settings('[{"code":"sound","label":"사운드"}]'::jsonb)$$), 'PT404', '새 직군 코드는 못 만듦');
select is(tests.try_as(tests.u('admin'), $$select public.save_discipline_settings('[{"code":"dev","label":""}]'::jsonb)$$), 'PT422', '빈 이름 거부');
select is((select label from public.discipline_settings where code = 'dev'), '프로그래밍', '실패한 요청은 아무것도 바꾸지 않음');

-- 기존 문서 만들기는 그대로 (템플릿과 무관)
select is(tests.try_as(tests.u('ed'), $$select public.create_document(null, 'common', '숨긴 직군이어도 만들기 가능', '# x')$$), 'ok',
  '직군 숨김은 표시 설정일 뿐 기존 RPC를 막지 않음');
select is((select count(*)::int from public.change_log where entity_type = 'settings' and entity_id like 'template%') - tests.id('log0')::int, 4,'템플릿 추가·수정·순서·삭제는 이력에 남음');

select * from finish();
