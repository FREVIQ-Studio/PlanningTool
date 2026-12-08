-- 빌드 이름·정렬, 완료 동결, 관리자 되돌림 (DESIGN 4.2, 6.4 / 오너 결정 Q1, Q4)
select plan(25);

select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('ed', tests.create_user('editor', 'editor')::text);

-- 이름 규칙
select is(tests.try_as(tests.u('ed'), $$select public.create_build('900.0.02')$$), 'PT422', '앞자리 0 거부');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('10000.0.0')$$), 'PT422', '다섯 자리 숫자 거부');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('v0.0.1')$$), 'PT422', '접두사 거부');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('900.0.9')$$), 'ok', '900.0.9 생성');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('900.0.10')$$), 'ok', '900.0.10 생성');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('900.0.10-Hotfix')$$), 'ok', '접미사는 소문자로 정리해 생성');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('900.0.10-hotfix')$$), 'PT409', '같은 이름 중복 거부');
select is(
  array(select name from public.builds where name in ('900.0.9', '900.0.10', '900.0.10-hotfix')
        order by ver_major desc, ver_minor desc, ver_patch desc, (ver_suffix is not null) desc, created_at desc, id desc),
  array['900.0.10-hotfix', '900.0.10', '900.0.9'],
  '최신순 정렬: 0.0.10-hotfix > 0.0.10 > 0.0.9 (숫자 기준)'
);

-- 빌드와 항목 준비: v1 확정 문서를 고정한 항목 2개
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '이동', '본문')$$));
select tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 1, '배포')$$, tests.id('doc')));
select tests.put('b', tests.val_as(tests.u('ed'), $$select public.create_build('900.0.1', '기본')$$));
select tests.put('cat', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '캐릭터')$$, tests.id('b'))));
select tests.put('i1', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, %s, '캐릭터 이동', 'dev', 'feature', '', %s)$$, tests.id('b'), tests.id('cat'), tests.id('doc'))));
select tests.put('i2', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, %s, '기본 상호작용', 'dev', 'feature', '', null)$$, tests.id('b'), tests.id('cat'))));
select is(tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active')$$, tests.id('b'))), 'ok', '예정 → 개발 중');

-- 완료 조건
select is(tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'done', '마감')$$, tests.id('b'))), 'PT422',
  '미완료 항목이 있으면 완료 거부');
select is(tests.try_as(tests.u('ed'), format($$select public.update_item(%s, '기본 상호작용', 'dev', 'feature', '', 'dropped', '')$$, tests.id('i2'))), 'PT422',
  '제외(dropped)는 사유 필수');
select tests.val_as(tests.u('ed'), format($$select public.update_item(%s, '기본 상호작용', 'dev', 'feature', '', 'dropped', '다음 빌드에서 재기획')$$, tests.id('i2')));
select tests.val_as(tests.u('ed'), format($$select public.update_item(%s, '캐릭터 이동', 'dev', 'feature', '', 'done', null)$$, tests.id('i1')));
select is(tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'done', '')$$, tests.id('b'))), 'PT422', '완료는 사유 필수');
select is(tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'done', '900.0.1 마감')$$, tests.id('b'))), 'ok', '작성자가 첫 완료');
select ok((select jsonb_array_length(data->'snapshot') = 2 and (data->>'first_completion')::boolean
           from public.change_log where build_id = tests.id('b')::bigint and action = 'complete'),
  '완료 이력에 항목 스냅샷(문서·고정 버전) 기록');

-- 완료 빌드 동결: RPC와 직접 SQL 모두
select is(tests.try_as(tests.u('ed'), format($$select public.create_item(%s, null, '추가', 'dev', 'feature', '', null)$$, tests.id('b'))), 'PT422',
  '완료 빌드에 항목 추가 거부');
select is(tests.try(format($$update public.build_items set title = '변조' where id = %s$$, tests.id('i1'))), 'PT422',
  '완료 빌드 항목 직접 수정도 트리거가 거부');
select is(tests.try(format($$delete from public.categories where id = %s$$, tests.id('cat'))), 'PT422',
  '완료 빌드 카테고리 삭제 거부');

-- 되돌림: 관리자만, 사유 필수
select is(tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active', '수정 필요')$$, tests.id('b'))), 'PT403',
  '작성자는 완료 빌드를 되돌릴 수 없음');
select is(tests.try_as(tests.u('admin'), format($$select public.set_build_status(%s, 'active', '')$$, tests.id('b'))), 'PT422',
  '되돌림은 사유 필수');
select is(tests.try_as(tests.u('admin'), format($$select public.set_build_status(%s, 'active', '범위 정정')$$, tests.id('b'))), 'ok',
  '관리자가 사유와 함께 되돌림');
select is(tests.try_as(tests.u('ed'), format($$select public.update_item(%s, '캐릭터 이동 (정정)', 'dev', 'feature', '', 'done', null)$$, tests.id('i1'))), 'PT403',
  '되돌린 빌드도 작성자는 수정 불가 (한 번 완료된 빌드)');
select is(tests.try_as(tests.u('admin'), format($$select public.update_item(%s, '캐릭터 이동 (정정)', 'dev', 'feature', '', 'done', null)$$, tests.id('i1'))), 'ok',
  '관리자는 수정 가능');
select is(tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'done', '재마감')$$, tests.id('b'))), 'PT403',
  '재완료는 관리자만');
select is(tests.try_as(tests.u('admin'), format($$select public.set_build_status(%s, 'done', '정정 후 재마감')$$, tests.id('b'))), 'ok',
  '관리자가 재완료');
select is((select string_agg(action, ',' order by id) from public.change_log
           where build_id = tests.id('b')::bigint and action in ('complete', 'reopen')), 'complete,reopen,complete',
  '완료 → 되돌림 → 재완료가 사유와 함께 이력에 남음');

select * from finish();
