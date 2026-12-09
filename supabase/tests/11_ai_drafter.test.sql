select no_plan();
select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('editor', tests.create_user('editor', 'editor')::text);
select tests.put('ai', tests.create_user('ai', 'viewer', 'pending')::text);
select tests.put('ordinary', tests.create_user('ordinary', 'viewer')::text);
select tests.put('approve', format('select public.approve_user_v2(%L)', jsonb_build_object(
  'user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('editor'))));
select is(tests.try_as(tests.u('editor'), tests.id('approve')), 'PT403', '관리자만 AI를 승인한다');
select is(tests.try_as(tests.u('admin'), tests.id('approve')), 'ok', 'AI 승인 및 위임');

-- v0.5.0: 이 파일은 v0.2 초안 작성자 범위(doc.write만)를 검사한다. 나머지 능력은 회수한다(전체 능력은 5x_cli 테스트).
delete from public.ai_grants where ai_user = tests.u('ai') and capability <> 'doc.write';
select is(tests.try_as(tests.u('admin'), format('select public.set_user_role(%L,%L,%L)', tests.u('ai'),'admin','테스트')), 'PT403', 'AI 계정은 승격할 수 없다');
select is(tests.try_as(tests.u('admin'), format('select public.set_user_role(%L,%L,%L)', tests.u('ordinary'),'ai_drafter','테스트')), 'PT403', '사람 계정에서 AI로 전환할 수 없다');
select is(tests.try_as(tests.u('admin'), format('select public.set_ai_delegate(%L,%L,%L)', tests.u('ai'),tests.u('ai'),'테스트')), 'PT422', 'AI는 위임자가 될 수 없다');

select tests.put('create_request', gen_random_uuid()::text);
select tests.put('create', jsonb_build_object('title','새 기획서','discipline','dev',
  'kind','markdown','content','# 새 초안','reason','초안 생성','request_id',tests.id('create_request'))::text);
select tests.put('doc', tests.val_as(tests.u('ai'), format('select public.create_document_v2(%L)->>''id''', tests.id('create'))));
select is(tests.val_as(tests.u('ai'), format('select public.create_document_v2(%L)->>''duplicate''', tests.id('create'))), 'true', '생성 요청 재시도');
select is(tests.try_as(tests.u('ai'), format('select public.create_document_v2(%L)', tests.id('create')::jsonb || '{"content":"다른 본문"}')), 'PT409', '생성 요청 ID 재사용 충돌');
select is(tests.try_as(tests.u('ai'), 'select public.create_document(null, ''dev'', ''AI'')'), 'PT403', 'v1 생성 금지');
select is(tests.try_as(tests.u('ai'), format('select public.save_document(%s,1,''AI'',''본문'')', tests.id('doc'))), 'PT403', 'v1 저장 금지');
select is(tests.try_as(tests.u('ai'), format('select public.publish_document(%s,1,''확정'')', tests.id('doc'))), 'PT403', '확정 금지');
select is(tests.try_as(tests.u('ai'), format('select public.create_document_v2(%L)',
  tests.id('create')::jsonb - 'request_id' || '{"kind":"canvas"}')), 'PT403', '캔버스 생성 금지');
select is(tests.try_as(tests.u('ai'), 'select public.update_my_profile(''AI'')'), 'PT403', '프로필 쓰기 금지');
select is(tests.try_as(tests.u('ai'), 'select public.record_backup()'), 'PT403', 'v1 백업 시각 쓰기 금지');
select is(tests.try_as(tests.u('ai'), 'select public.record_backup_v2(''full'')'), 'PT403', 'v2 백업 시각 쓰기 금지');
select is(tests.try_as(tests.u('ai'), 'select public.create_build(''954.0.1'')'), 'PT403', '빌드 쓰기 금지');
select is(tests.try_as(tests.u('ai'), 'select public.add_comment(''revision'',1,''본문'',''comment'',null,null)'), 'PT403', '댓글 금지');
select is(tests.try_as(tests.u('ai'), format('insert into storage.objects(bucket_id,name) values (%L,%L)',
  'attachments',format('docs/%s/%s.png',tests.id('doc'),gen_random_uuid()))), '42501', '첨부 업로드 금지');

select tests.put('save', jsonb_build_object('id',tests.id('doc')::bigint,'base_rev_no',1,'title','수정',
  'content','# 개정','reason','초안 개정','request_id',gen_random_uuid())::text);
select is(tests.val_as(tests.u('ai'), format('select public.save_document_v2(%L)->>''rev_no''', tests.id('save'))), '2', 'AI 마크다운 저장');
select is(tests.val_as(tests.u('ai'), format('select public.save_document_v2(%L)->>''duplicate''', tests.id('save'))), 'true', '오래된 기준보다 중복 조회가 먼저');
select is(tests.try_as(tests.u('ai'), format('select public.save_document_v2(%L)', tests.id('save')::jsonb || '{"content":"다른 본문"}')), 'PT409', '저장 요청 ID 재사용 충돌');
select is(tests.try_as(tests.u('ai'), format('select public.save_document_v2(%L)', tests.id('save')::jsonb - 'request_id' || '{"reason":"x","base_rev_no":2}')), 'PT422', 'AI 사유 최소 2자');
select is(tests.try_as(tests.u('ai'), format('select public.save_document_v2(%L)', tests.id('save')::jsonb - 'request_id' || jsonb_build_object('content', repeat('a',262145),'base_rev_no',2))), 'PT422', '256KiB AI 제한');
select is((select ai_delegator from public.doc_revisions where document_id = tests.id('doc')::bigint and rev_no = 2), tests.u('editor'), '위임자를 리비전에 기록');
select is(tests.try(format('update public.doc_revisions set search_text=%L where document_id=%s', 'x', tests.id('doc'))), 'PT422', '검색 텍스트 불변');
select is(tests.try(format('update public.doc_revisions set request_id=null where document_id=%s and rev_no=2', tests.id('doc'))), 'PT422', '요청 ID 불변');
select is(tests.try(format('update public.doc_revisions set ai_delegator=null where document_id=%s', tests.id('doc'))), 'PT422', 'AI 위임자 불변');

insert into storage.objects(bucket_id,name) values ('attachments','fixture.png');
select is(tests.count_as(tests.u('ai'), 'select name from storage.objects where name=''fixture.png'''), 1::bigint, 'AI는 Storage를 읽을 수 있다');
select is(tests.count_as(tests.u('ai'), format('select id from public.v_documents where id=%s', tests.id('doc'))), 1::bigint, 'AI는 문서 뷰를 읽을 수 있다');

create temp table ai_readable(name text);
insert into ai_readable values ('public.app_meta'),('public.builds'),('public.categories'),('public.documents'),
  ('public.doc_revisions'),('public.attachments'),('public.revision_attachments'),('public.build_items'),('public.change_log'),
  ('public.comments'),('public.notification_state'),('public.v_documents'),('public.v_build_items'),('public.v_unassigned_items'),
  ('public.v_unlinked_documents'),('public.v_change_log'),('public.v_revisions'),('storage.objects');
update public.profiles set status='disabled' where id=tests.u('editor');
select is(tests.count_as(tests.u('ai'), format('select id from public.profiles where id=%L',tests.u('ai'))), 0::bigint, '위임 중단 시 프로필 직접 읽기 차단');
select is(tests.count_as(tests.u('ai'), format('select * from public.v_documents where id=%s',tests.id('doc'))), 0::bigint, '돌려받을 행 없음');
select is(tests.count_as(tests.u('ai'), 'select * from storage.objects'), 0::bigint, 'Storage 읽기도 즉시 차단');
select is(tests.try_as(tests.u('ai'), format('select public.create_document_v2(%L)',tests.id('create'))), 'PT403', '재시도도 현재 위임 검사');
select is(tests.count_as(tests.u('ai'), 'select id from public.documents'), 0::bigint, '테이블 직접 읽기 차단');
select is(sum(tests.count_as(tests.u('ai'), format('select * from %s', name))), 0::numeric, '비활성 위임자: 모든 읽기 표와 뷰 차단') from ai_readable;
update public.profiles set status='active',must_change_password=true where id=tests.u('editor');
select is(sum(tests.count_as(tests.u('ai'), format('select * from %s', name))), 0::numeric, '위임자 비밀번호 교체 중 차단') from ai_readable;
update public.profiles set must_change_password=false,role='viewer' where id=tests.u('editor');
select is(sum(tests.count_as(tests.u('ai'), format('select * from %s', name))), 0::numeric, '위임자 강등 시 차단') from ai_readable;

update public.profiles set role='editor' where id=tests.u('editor');
insert into public.change_log(actor_id,entity_type,entity_id,action,summary,data)
  select tests.u('ai'),'document','1','create','테스트','{"by_ai":true,"bytes":1}' from generate_series(1,28);
select is(tests.try_as(tests.u('ai'), format('select public.create_document_v2(%L)',tests.id('create')::jsonb - 'request_id')), 'PT429', '시간당 30회 이후 차단');
select is(tests.val_as(tests.u('ai'), format('select public.create_document_v2(%L)->>''duplicate''', tests.id('create'))), 'true', '한도 초과 시에도 동일 요청 재시도 허용');
select * from finish();
