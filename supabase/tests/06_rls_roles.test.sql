-- 역할별 읽기·쓰기 (DESIGN 3장, 7장)
select plan(14);

select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('ed2', tests.create_user('editor2', 'editor')::text);
select tests.put('vw', tests.create_user('viewer', 'viewer')::text);
select tests.put('pend', tests.create_user('pending', 'viewer', 'pending')::text);
select tests.put('off', tests.create_user('disabled', 'editor', 'disabled')::text);

select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', 'RLS 문서', '본문')$$));
select tests.put('b', tests.val_as(tests.u('ed'), $$select public.create_build('920.0.1')$$));

-- 읽기
select ok(tests.count_as(tests.u('vw'), format($$select 1 from public.documents where id = %s$$, tests.id('doc'))) = 1, '열람자는 기획서를 읽음');
select ok(tests.count_as(tests.u('pend'), $$select 1 from public.documents$$) = 0, '승인 대기 사용자는 아무것도 못 읽음');
select ok(tests.count_as(tests.u('off'), $$select 1 from public.builds$$) = 0, '비활성 사용자는 아무것도 못 읽음');
select ok(tests.count_as(tests.u('pend'), $$select 1 from public.profiles$$) = 1, '승인 대기 사용자는 자기 프로필만 봄');
select ok(tests.count_as(tests.u('vw'), format($$select 1 from public.profiles where id = '%s'$$, tests.u('pend'))) = 0,
  '다른 회원 목록에 승인 대기자는 보이지 않음');
select is(tests.try_as(null, $$select 1 from public.builds$$), '42501', 'anon은 테이블 읽기 불가');

-- 쓰기는 RPC로만, 역할 확인
select is(tests.try_as(tests.u('vw'), $$select public.create_document(null, 'dev', '열람자 문서', '')$$), 'PT403', '열람자는 기획서 작성 불가');
select is(tests.try_as(tests.u('vw'), $$select public.create_build('920.0.2')$$), 'PT403', '열람자는 빌드 생성 불가');
select is(tests.try_as(tests.u('pend'), $$select public.create_build('920.0.3')$$), 'PT403', '승인 대기 사용자는 쓰기 불가');
select is(tests.try_as(tests.u('off'), format($$select public.save_document(%s, 1, 'x', 'y', null)$$, tests.id('doc'))), 'PT403',
  '비활성화된 작성자는 쓰기 불가');
select is(tests.try_as(tests.u('ed'), format($$update public.documents set title = '직접' where id = %s$$, tests.id('doc'))), '42501',
  '작성자도 테이블 직접 수정 불가');
select is(tests.try_as(tests.u('ed2'), format($$select public.delete_document(%s, '정리')$$, tests.id('doc'))), 'PT403',
  '남이 만든 기획서는 작성자가 삭제 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.approve_user('%s', 'editor', null)$$, tests.u('pend'))), 'PT403',
  '작성자는 회원 승인 불가');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_document(%s, '관리자 정리')$$, tests.id('doc'))), 'ok',
  '관리자는 남의 기획서도 삭제 가능');

select * from finish();
