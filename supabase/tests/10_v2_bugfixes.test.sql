-- 공통 버그 수정 pgTAP
select plan(26);

select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('vw', tests.create_user('viewer', 'viewer')::text);

-- ── B1. move_category: app.log 인자 순서 오류로 항상 실패하던 것 ──────────────
select tests.put('b', tests.val_as(tests.u('ed'), $$select public.create_build('930.0.1')$$));
select tests.put('c1', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '가')$$, tests.id('b'))));
select tests.put('c2', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '나')$$, tests.id('b'))));
select is(tests.try_as(tests.u('ed'), format($$select public.move_category(%s, 'down')$$, tests.id('c1'))), 'ok',
  'move_category가 오류 없이 실행된다');
select is((select string_agg(name, ',' order by sort_order) from public.categories where build_id = tests.id('b')::bigint), '나,가',
  '카테고리 순서가 바뀐다');
select is((select count(*)::int from public.change_log where entity_type = 'category' and entity_id = tests.id('c1') and action = 'move'), 1,
  '카테고리 이동 이력이 남는다');

-- ── B2. 소프트 삭제 문서의 첨부 복구 (restore-storage) ───────────────────────
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'art3d', '삭제될 문서', '본문')$$));
select tests.put('att', gen_random_uuid()::text);
select tests.put('path', format('docs/%s/%s.png', tests.id('doc'), tests.id('att')));
insert into public.attachments (id, document_id, storage_path, original_name, mime, size_bytes, created_by)
  values (tests.u('att'), tests.id('doc')::bigint, tests.id('path'), 'a.png', 'image/png', 10, tests.u('ed'));
select tests.try_as(tests.u('ed'), format('select public.delete_document(%s,%L)', tests.id('doc'), '정리'));
-- 새 프로젝트 복구 상황: 파일은 없고 첨부 행만 있다.
select is(tests.try_as(tests.u('ed'), format($$insert into storage.objects (bucket_id, name) values ('attachments', %L)$$, tests.id('path'))),
  '42501', '작성자는 등록된 경로를 복구할 수 없다');
select is(tests.try_as(tests.u('admin'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', '%s', '%s', '{"mimetype":"image/png","size":10}')$$, tests.id('path'), tests.u('admin'))), 'ok',
  '삭제된 문서라도 이미 등록된 첨부 경로는 복구 업로드할 수 있다');
select is(tests.try_as(tests.u('admin'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', 'docs/%s/%s.png', '%s', '{}')$$, tests.id('doc'), gen_random_uuid(), tests.u('ed'))), '42501',
  '삭제된 문서에 새 첨부는 여전히 올릴 수 없다');


select is(tests.val_as(tests.u('admin'), format('select public.verify_restored_attachment(%L)', tests.id('path'))), 'true',
  '복구된 객체의 크기와 MIME이 일치한다');
select tests.put('badatt', gen_random_uuid()::text);
select tests.put('badpath', format('docs/%s/%s.png', tests.id('doc'), tests.id('badatt')));
insert into public.attachments (id, document_id, storage_path, original_name, mime, size_bytes, created_by)
  values (tests.u('badatt'), tests.id('doc')::bigint, tests.id('badpath'), 'b.png', 'image/png', 10, tests.u('ed'));
select tests.try_as(tests.u('admin'), format($$insert into storage.objects (bucket_id,name,metadata)
  values ('attachments',%L,'{"mimetype":"image/png","size":9}')$$, tests.id('badpath')));
select is(tests.val_as(tests.u('admin'), format('select public.verify_restored_attachment(%L)', tests.id('badpath'))), 'false',
  '크기가 다른 복구는 검증 실패');

-- B4
select tests.put('begin', format('select public.admin_begin_password_reset(%L, %L, %L)', tests.u('admin'), tests.u('vw'), '분실'));
update auth.users set encrypted_password = 'hash-before' where id = tests.u('vw');
select is(tests.try(format('select public.admin_begin_password_reset(%L, %L, %L)', tests.u('ed'), tests.u('vw'), '분실')), 'PT403', '관리자만 시작');
select tests.put('reset', public.admin_begin_password_reset(tests.u('admin'), tests.u('vw'), '분실')::text);
select is((select state from app.password_resets where id = tests.u('reset')), 'pending', '시작은 pending');
select ok((select must_change_password from public.profiles where id = tests.u('vw')), 'Auth 호출 전 접근 차단');
select is(tests.try(tests.id('begin')), 'PT409', '동시 시작 거부');
select is(tests.try_as(tests.u('vw'), 'select public.clear_must_change_password()'), 'PT409', 'pending 해제 거부');
select is(tests.try(format('select public.admin_complete_password_reset(%L)', tests.u('reset'))), 'PT409', 'Auth 변경 없는 완료 거부');
update auth.users set encrypted_password = 'hash-temp' where id = tests.u('vw');
select lives_ok(format('select public.admin_complete_password_reset(%L)', tests.u('reset')), 'Auth 변경 후 완료');
select lives_ok(format('select public.admin_complete_password_reset(%L)', tests.u('reset')), '완료 재시도');
select is((select count(*)::int from public.change_log where entity_id = tests.id('vw') and data->>'stage' = 'applied'), 1, '완료 이력 하나');
select is(tests.try_as(tests.u('vw'), 'select public.clear_must_change_password()'), 'PT422', '임시 비밀번호 해제 거절');
update auth.users set encrypted_password = 'hash-before' where id = tests.u('vw');
select is(tests.try_as(tests.u('vw'), 'select public.clear_must_change_password()'), 'PT422', '이전 해시 해제 거절');
update auth.users set encrypted_password = 'hash-new' where id = tests.u('vw');
select is(tests.try_as(tests.u('vw'), 'select public.clear_must_change_password()'), 'ok', '새 비밀번호로 변경 후 해제');
select tests.put('reset2', public.admin_begin_password_reset(tests.u('admin'), tests.u('vw'), '분실')::text);
select public.admin_fail_password_reset(tests.u('reset2'), 'auth unavailable');
select is((select state from app.password_resets where id = tests.u('reset2')), 'failed', 'Auth 실패 기록');
select is(tests.try_as(tests.u('vw'), 'select public.clear_must_change_password()'), 'PT422', 'Auth 실패도 플래그 유지');
update auth.users set encrypted_password = 'hash-replacement' where id = tests.u('vw');
select is(tests.try_as(tests.u('vw'), 'select public.clear_must_change_password()'), 'ok', '실패 이후 본인 변경으로 해제');
update public.profiles set must_change_password = true where id = tests.u('admin');
select is(tests.try(tests.id('begin')), 'PT403', '교체 중 관리자는 재설정 시작 불가');
update auth.users set encrypted_password = 'hash-legacy' where id = tests.u('admin');
select app.normalize_password_resets();
select is(tests.try_as(tests.u('admin'), 'select public.clear_must_change_password()'), 'PT422', '기존 사용자의 해시를 정규화');
select ok(not has_function_privilege('authenticated', 'public.admin_begin_password_reset(uuid, uuid, text)', 'execute'), '서비스 역할 전용');
select * from finish();
