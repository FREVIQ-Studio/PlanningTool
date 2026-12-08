select plan(21);
select tests.put('editor', tests.create_user('editor','editor')::text);
select tests.put('dev', tests.create_user('dev')::text);
select tests.put('nodisc', tests.create_user('other')::text);
update public.profiles set discipline = 'dev' where id = tests.u('dev');
update public.profiles set discipline = null where id = tests.u('nodisc');
select tests.put('dev_total', (select count(*)::text from public.profiles
  where discipline = 'dev' and status = 'active' and not is_ai and not must_change_password));

select tests.put('target', tests.val_as(tests.u('editor'), $$select public.create_document(null,'dev','Target','')$$));
select tests.put('r1', (select head_rev_id::text from public.documents where id = tests.id('target')::bigint));
select tests.val_as(tests.u('editor'), format($$select public.publish_document(%s,1,'Test')$$, tests.id('target')));
select tests.put('build', tests.val_as(tests.u('editor'), $$select public.create_build('9.2.0','Build','',null,null)$$));
select tests.put('item', tests.val_as(tests.u('editor'), format($$select public.create_item(%s,null,'Item','dev','feature','',%s)$$, tests.id('build'), tests.id('target'))));
select tests.put('source', tests.val_as(tests.u('editor'), format($$select public.create_document(null,'dev','Source',
  'DOC-%1$s DOC-%1$s DOC-%1$s@v1 ITEM-%2$s@DOC-%1$s@v1 ISSUE-19 BUILD-9.2.0 BUILD-9.2.1 XDOC-9 DOC-8@oops DOC-9@DOC-3@v1')$$,
  tests.id('target'), tests.id('item'))));
select is((select count(*) from public.doc_links where revision_id = (select head_rev_id from public.documents where id = tests.id('source')::bigint)),
  6::bigint, '공유 코드 종류를 모두 저장하고 잘못된 코드와 중복을 제외한다');
select is((select target_name from public.doc_links where target_type = 'build' and target_id is null limit 1), '9.2.1', '없는 빌드 이름도 보존한다');
select is(tests.count_as(tests.u('dev'), format($$select * from public.get_doc_backlinks(%s)$$, tests.id('target'))), 1::bigint, '같은 리비전의 여러 링크를 통합한다');
delete from public.doc_links where revision_id = (select head_rev_id from public.documents where id = tests.id('source')::bigint);
select app.backfill_doc_links();
select is(tests.count_as(tests.u('dev'), format($$select * from public.get_doc_backlinks(%s)$$, tests.id('target'))), 1::bigint, '레인 A 이전 백업의 링크를 복원한다');
select tests.val_as(tests.u('editor'), format($$select public.save_document(%s,1,'Source','Nothing',null)$$, tests.id('source')));
select is(tests.count_as(tests.u('dev'), format($$select * from public.get_doc_backlinks(%s)$$, tests.id('target'))), 0::bigint, '이전 미확정 리비전은 역참조 목록에서 제외한다');
select is(tests.try_as(tests.u('dev'), $$select * from public.doc_links$$), '42501', '역참조는 검사하는 RPC를 통해 읽는다');

select is(tests.try_as(tests.u('dev'), format($$select public.ack_item(%s,%s)$$, tests.id('item'), tests.id('r1'))), 'ok', '현재 고정 리비전의 열람을 기록한다');
select is(tests.try_as(tests.u('dev'), format($$select public.ack_item(%s,%s)$$, tests.id('item'), tests.id('r1'))), 'ok', '열람 기록 재시도는 멱등이다');
select is(tests.try_as(tests.u('nodisc'), format($$select public.ack_item(%s,%s)$$, tests.id('item'), tests.id('r1'))), 'ok', '직군이 없는 멤버도 자신의 열람은 기록할 수 있다');
select is(tests.val_as(tests.u('dev'), format($$select public.get_ack_state(%s,%s)->>'confirmed'$$, tests.id('item'), tests.id('r1'))),
  '1', '분자에서 다른 직군과 직군 없는 멤버를 제외한다');
select is(tests.val_as(tests.u('dev'), format($$select public.get_ack_state(%s,%s)->>'total'$$, tests.id('item'), tests.id('r1'))),
  tests.id('dev_total'), '분모는 기존 개발 DB 계정을 포함하여 항목 담당 직군의 활성 멤버만 센다');
select is(tests.try_as(tests.u('dev'), format($$select public.ack_document(%s)$$, tests.id('r1'))), 'ok', '문서와 항목 열람을 별도로 기록한다');
select tests.val_as(tests.u('editor'), format($$select public.save_document(%s,1,'Target','New',null)$$, tests.id('target')));
select tests.val_as(tests.u('editor'), format($$select public.publish_document(%s,2,'New published')$$, tests.id('target')));
select tests.put('r2', (select head_rev_id::text from public.documents where id = tests.id('target')::bigint));
select tests.val_as(tests.u('editor'), format($$select public.repin_item(%s,%s,%s,'Update pin')$$, tests.id('item'), tests.id('r2'), tests.id('r1')));
select is(tests.try_as(tests.u('dev'), format($$select public.ack_item(%s,%s)$$, tests.id('item'), tests.id('r1'))), 'PT409', '재고정 뒤 오래된 화면에서 확인할 수 없다');
select is(tests.val_as(tests.u('dev'), format($$select public.get_lane_a_counts(%s)->>'ack_pending'$$, tests.id('build'))), '2', '대시보드에서 미확인 확정과 재고정을 센다');
select is(tests.val_as(tests.u('dev'), format($$select public.get_build_export(%s)#>>'{items,0,pinned_revision_id}'$$, tests.id('build'))),
  tests.id('r2'), '내보내기 스냅샷은 현재 고정 리비전 ID를 담는다');
select is(tests.try_as(tests.u('dev'), format($$select public.set_item_external_link(%s,'https://example.test/A','A-1')$$, tests.id('item'))), 'PT403', '열람자는 외부 링크를 변경할 수 없다');
select is(tests.try_as(tests.u('editor'), format($$select public.set_item_external_link(%s,'http://example.test/A','A-1')$$, tests.id('item'))), 'PT422', '외부 URL은 HTTPS만 받는다');
select is(tests.try_as(tests.u('editor'), format($$select public.set_item_external_link(%s,'https://example.test/A','A-1')$$, tests.id('item'))), 'ok', 'HTTPS URL과 이슈 키를 저장한다');
select is(tests.val_as(tests.u('dev'), format($$select external_key from public.build_items where id=%s$$, tests.id('item'))), 'A-1', '멤버가 저장된 이슈 키를 읽는다');
select is(tests.try_as(tests.u('editor'), format($$select public.update_item(%s,'Item','dev','feature','','done',null)$$, tests.id('item'))), 'ok', '레인 A 기능이 기존 완료 흐름을 보존한다');
select is(tests.val_as(tests.u('dev'), format($$select public.get_dashboard_series(%s)#>>'{points,0,items}'$$, tests.id('build'))), '1', '일별 누적 완료 항목 집계');
select * from finish();
