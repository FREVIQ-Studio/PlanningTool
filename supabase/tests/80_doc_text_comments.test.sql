-- 기획서 문단·구절 댓글 (add_comment_v2, v_doc_comments)
select no_plan();

select tests.put('ed', tests.create_user('ed_tc', 'editor')::text);
select tests.put('vw', tests.create_user('vw_tc', 'viewer')::text);
select tests.put('pend', tests.create_user('pend_tc', 'viewer', 'pending')::text);
select tests.put('ai', tests.create_user('ai_tc', 'viewer', 'pending')::text);
select tests.put('adm', tests.create_user('adm_tc', 'admin')::text);
select tests.try_as(tests.u('adm'), format('select public.approve_user_v2(%L)', jsonb_build_object(
  'user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '구절 문서', '보스 체력은 3000이다.')$$));
select tests.put('rev', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select tests.try_as(tests.u('adm'), $$select public.update_app_meta_v2('{"features":{"canvas":true}}'::jsonb)$$);
select tests.put('canvas', tests.val_as(tests.u('ed'), format('select (public.create_document_v2(%L))->>%L', jsonb_build_object(
  'parent_id', null, 'discipline', 'dev', 'title', '그림', 'kind', 'canvas',
  'content', '{"pt_schema":1,"type":"excalidraw","version":2,"elements":[],"appState":{},"pt_files":{}}', 'request_id', gen_random_uuid()), 'id')));

-- 요청 만들기: 기본 요청에 덮어쓴다
create function pg_temp.req(p jsonb) returns text language sql as $f$
  select format('select public.add_comment_v2(%L)', jsonb_build_object('target_type', 'revision', 'target_id', tests.id('rev'), 'body', '왜 3000?',
    'kind', 'comment', 'anchor', jsonb_build_object('type', 'text', 'quote', '체력은 3000', 'prefix', '보스', 'suffix', '이다.', 'nth', 0)) || p)
$f$;

-- ── 권한 ──
select ok(not has_function_privilege('anon', 'public.add_comment_v2(jsonb)', 'execute'), 'anon은 쓰지 못함');
select ok(not has_table_privilege('anon', 'public.v_doc_comments', 'select'), 'anon은 읽지 못함');
select ok(not has_function_privilege('authenticated', 'app.add_comment_v2__core(jsonb)', 'execute'), '안쪽 함수는 직접 부르지 못함');
select is((select reloptions::text from pg_class where oid = 'public.v_doc_comments'::regclass), '{security_invoker=true}', '뷰는 호출자 권한(RLS)으로 읽음');
select is(tests.try_as(tests.u('pend'), pg_temp.req('{}')), 'PT403', '승인 전 사용자 거부');

-- ── 구절 댓글 ──
select tests.put('c1', tests.val_as(tests.u('vw'), pg_temp.req('{}')));
select is((select anchor->>'quote' from public.comments where id = tests.id('c1')::bigint), '체력은 3000', '뷰어도 구절 댓글을 쓰고 위치가 저장됨');
select is((select count(*)::int from public.change_log where entity_type = 'comment' and entity_id = tests.id('c1')), 1, '이력은 한 번');
select tests.put('c2', tests.val_as(tests.u('vw'), pg_temp.req('{"anchor": null, "kind": "question"}')));
select ok((select anchor is null and kind = 'question' from public.comments where id = tests.id('c2')::bigint), '위치 없이도 씀');
select is(tests.try_as(tests.u('ed'), pg_temp.req(jsonb_build_object('anchor', null, 'parent_id', tests.id('c1')))), 'ok', '답글');
select is(tests.try_as(tests.u('ed'), pg_temp.req(jsonb_build_object('parent_id', tests.id('c1')))), 'PT422', '답글에는 구절을 붙이지 않음');

-- ── 잘못된 요청 ──
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"anchor": {"type":"text","quote":" "}}')), 'PT422', '빈 구절 거부');
select is(tests.try_as(tests.u('vw'), pg_temp.req(jsonb_build_object('anchor', jsonb_build_object('type', 'text', 'quote', repeat('가', 1001))))), 'PT422', '긴 구절 거부');
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"anchor": {"type":"text","quote":"체력","html":"<b>"}}')), 'PT422', '모르는 키 거부');
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"anchor": {"type":"text","quote":"체력","nth":-1}}')), 'PT422', '순번 형식 거부');
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"anchor": {"type":"range","quote":"체력"}}')), 'PT422', '모르는 종류 거부');
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"anchor": {"x":1,"y":2}}')), 'PT422', '글 기획서의 좌표 핀은 전처럼 거부');
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"target_id": "abc"}')), 'PT422', '대상 번호 형식');
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"target_id": 999999999}')), 'PT404', '없는 리비전');
select is(tests.try_as(tests.u('vw'), pg_temp.req('{"body": " "}')), 'PT422', '빈 내용 거부');
select is(tests.try_as(tests.u('vw'), 'select public.add_comment_v2(null)'), 'PT422', '빈 요청 거부');

-- ── 캔버스 ──
select is(tests.try_as(tests.u('vw'), pg_temp.req(jsonb_build_object('target_id', (select head_rev_id from public.documents where id = tests.id('canvas')::bigint)))), 'PT422', '캔버스에는 구절 댓글 없음');
select is(tests.try_as(tests.u('vw'), pg_temp.req(jsonb_build_object('target_id', (select head_rev_id from public.documents where id = tests.id('canvas')::bigint), 'anchor', '{"x":1,"y":2}'::jsonb))), 'ok', '캔버스 핀은 그대로 됨');

-- ── 이전 리비전 ──
select tests.val_as(tests.u('ed'), format($$select public.save_document(%s, 1, '구절 문서', '보스 체력은 2500이다.', null)$$, tests.id('doc')));
select is(tests.val_as(tests.u('vw'), format($$select string_agg(distinct rev_no::text || author_name, ',') from public.v_doc_comments where document_id = %s and parent_id is null$$, tests.id('doc'))),
  '1vw_tc', '리비전이 바뀌어도 이전 리비전 댓글로 읽음');
select is(tests.count_as(tests.u('pend'), format($$select * from public.v_doc_comments where document_id = %s$$, tests.id('doc'))), 0::bigint, '승인 전 사용자는 읽지 못함');

-- ── AI 능력 ──
select is(tests.try_as(tests.u('ai'), pg_temp.req('{"body": "AI 의견"}')), (select case when exists (
  select 1 from public.ai_grants where ai_user = tests.u('ai') and capability = 'comment') then 'ok' else 'PT403' end), 'comment 능력이 있는 AI만 씀');
delete from public.ai_grants where ai_user = tests.u('ai') and capability = 'comment';
select is(tests.try_as(tests.u('ai'), pg_temp.req('{"body": "AI 의견"}')), 'PT403', 'comment 능력이 없으면 거부');

-- ── 삭제된 기획서 ──
select tests.val_as(tests.u('ed'), format($$select public.delete_document_v2(%s, '정리')$$, tests.id('doc')));
select is(tests.try_as(tests.u('vw'), pg_temp.req('{}')), 'PT404', '삭제된 기획서에는 쓰지 못함');

select * from finish();
