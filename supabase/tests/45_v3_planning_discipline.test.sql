-- v0.3.1: 모든 사람 직군(기획·개발·3D 아트)이 자기 직군으로 기획서·항목·이슈·템플릿을 만들 수 있다
select no_plan();

select tests.put('pl', tests.create_user('pl_disc', 'editor')::text);
select tests.put('dv', tests.create_user('dv_disc', 'editor')::text);
select tests.put('ar', tests.create_user('ar_disc', 'editor')::text);
select tests.put('adm', tests.create_user('adm_disc', 'admin')::text);
select tests.put('pl2', tests.create_user('pl2_disc', 'viewer')::text);
update public.profiles set discipline = 'planning' where id in (tests.u('pl'), tests.u('pl2'));
update public.profiles set discipline = 'dev' where id = tests.u('dv');
update public.profiles set discipline = 'art3d' where id = tests.u('ar');

select tests.put('build', tests.val_as(tests.u('pl'), $$select public.create_build('45.0.1', '직군')$$));

-- 사용자마다 자기 직군으로 기획서·반영 항목·이슈를 만든다
select is(tests.try_as(tests.u(k), format($$select public.create_document(null, %L, '내 직군 문서', 'x')$$, d)), 'ok', k || ': 자기 직군 기획서')
  from (values ('pl', 'planning'), ('dv', 'dev'), ('ar', 'art3d')) v(k, d);
select is(tests.try_as(tests.u(k), format($$select public.create_item(%s, null, '내 직군 항목', %L, 'feature', '', null)$$, tests.id('build'), d)), 'ok', k || ': 자기 직군 항목')
  from (values ('pl', 'planning'), ('dv', 'dev'), ('ar', 'art3d')) v(k, d);
select is(tests.try_as(tests.u(k), format($$select public.create_issue(jsonb_build_object('title', '내 직군 이슈', 'discipline', %L, 'assignee_id', %L))$$, d, tests.u(k))), 'ok',
  k || ': 자기 직군·자기 담당 이슈')
  from (values ('pl', 'planning'), ('dv', 'dev'), ('ar', 'art3d')) v(k, d);
select is((select count(*)::int from public.documents where discipline = 'planning' and title = '내 직군 문서'), 1, '기획 직군 기획서 저장');
select is((select count(*)::int from public.issues where discipline = 'planning'), 1, '기획 직군 이슈 저장');
select is(tests.try_as(tests.u('adm'), $$select public.save_doc_template('{"name":"기획 템플릿","default_discipline":"planning"}'::jsonb)$$), 'ok', '템플릿 기본 직군도 기획 허용');

-- 공통 항목 알림 범위는 그대로, 기획 항목은 기획 직군에게
select tests.put('doc', tests.val_as(tests.u('pl'), $$select public.create_document(null, 'planning', '기획 확정', 'x')$$));
select tests.val_as(tests.u('pl'), format($$select public.create_item(%s, null, '기획 항목', 'planning', 'feature', '', %s)$$, tests.id('build'), tests.id('doc')));
select tests.val_as(tests.u('pl'), format($$select public.publish_document(%s, 1, '확정')$$, tests.id('doc')));
select is(tests.count_as(tests.u('pl2'), $$select * from public.get_notifications(null, 100) n where n->>'action' = 'publish'$$), 1::bigint, '다른 기획 직군 사용자가 기획 항목 확정 알림을 받음');
select is(tests.count_as(tests.u('ar'), $$select * from public.get_notifications(null, 100) n where n->>'action' = 'publish'$$), 0::bigint, '다른 직군은 받지 않음');

-- 잘못된 직군은 여전히 거부
select is(tests.try_as(tests.u('pl'), $$select public.create_document(null, 'sound', '없는 직군', 'x')$$), 'PT422', '없는 직군 거부');
select is(tests.try_as(tests.u('pl'), $$select public.create_issue('{"title":"없는 직군","discipline":"sound"}'::jsonb)$$), '23514', '이슈도 없는 직군 거부');

select * from finish();
