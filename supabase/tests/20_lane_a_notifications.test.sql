select plan(20);
select tests.put('author', tests.create_user('author','editor')::text);
select tests.put('editor', tests.create_user('other-editor','editor')::text);
select tests.put('dev', tests.create_user('dev')::text);
select tests.put('no_disc', tests.create_user('same-name')::text);
select tests.put('namesake', tests.create_user('same-name')::text);
select tests.put('ai', tests.create_user('ai','viewer','pending')::text);
update public.profiles set discipline = null where id in (tests.u('author'),tests.u('editor'),tests.u('no_disc'),tests.u('namesake'));
update public.profiles set discipline = 'dev' where id = tests.u('dev');
update public.profiles set role = 'ai_drafter', status = 'active', is_ai = true, delegate_of = tests.u('editor') where id = tests.u('ai');

-- v0.5.0: 이 파일은 능력이 없는 AI의 거부를 검사한다(능력 부여 동작은 5x_cli 테스트).
delete from public.ai_grants where ai_user = tests.u('ai') and capability <> 'doc.write';

select tests.put('doc', tests.val_as(tests.u('author'), $$select public.create_document(null,'dev','Origin','Draft')$$));
select tests.put('rev', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select tests.put('build', tests.val_as(tests.u('author'), $$select public.create_build('9.1.0','Test','',null,null)$$));
select tests.put('other', tests.val_as(tests.u('editor'), $$select public.create_document(null,'dev','Other','Draft')$$));
select tests.val_as(tests.u('author'), format($$select public.publish_document(%s,1,'Baseline')$$, tests.id('doc')));
select tests.put('item', tests.val_as(tests.u('author'), format($$select public.create_item(%s,null,'Feature','dev','feature','',%s)$$, tests.id('build'), tests.id('doc'))));
select tests.val_as(tests.u('editor'), format($$select public.save_document(%s,1,'Origin','Finished','News')$$, tests.id('doc')));
select tests.put('newrev', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select tests.val_as(tests.u('editor'), format($$select public.publish_document(%s,2,'Reviewed')$$, tests.id('doc')));
select is(tests.count_as(tests.u('dev'), $$select * from public.get_notifications(null,100)$$), 1::bigint, '직군 멤버는 문서 확정 알림을 받는다');
select is(tests.count_as(tests.u('author'), $$select * from public.get_notifications(null,100)$$), 1::bigint, '직군이 없는 작성자도 자기 문서 확정 알림은 받는다');
select is(tests.count_as(tests.u('no_disc'), $$select * from public.get_notifications(null,100)$$), 0::bigint, '다른 직군 없는 사용자는 확정 알림을 받지 않는다');
update public.profiles set discipline = 'art3d' where id = tests.u('dev');
select is(tests.count_as(tests.u('dev'), $$select * from public.get_notifications(null,100)$$), 1::bigint, '이후 직군 변경은 기존 알림 수신자를 바꾸지 않는다');
update public.profiles set discipline = 'dev' where id = tests.u('dev');

select is(tests.try_as(tests.u('editor'), format($$select public.repin_item(%s,%s,%s,'Latest')$$,
  tests.id('item'), tests.id('newrev'), tests.id('rev'))), 'ok', '레인 A 알림 훅이 v1 재고정을 보존한다');
select is(tests.try_as(tests.u('editor'), format($$select public.request_item_ack(%s,%s)$$, tests.id('item'), tests.id('newrev'))),
  'ok', '열람 확인을 요청할 수 있다');
select tests.put('comment', tests.val_as(tests.u('dev'), format(
  $$select public.add_comment('revision',%s,'@[same-name](%s) 확인 부탁','question',null,null)$$, tests.id('newrev'), tests.u('no_disc'))));
select tests.put('reply', tests.val_as(tests.u('author'), format(
  $$select public.add_comment('revision',%s,'답글','comment',%s,null)$$, tests.id('newrev'), tests.id('comment'))));
select is(tests.count_as(tests.u('no_disc'), $$select * from public.get_notifications(null,100)$$), 1::bigint, '멘션 대상은 직군이 없어도 알림을 받는다');
select is(tests.count_as(tests.u('namesake'), $$select * from public.get_notifications(null,100)$$), 0::bigint, '동명이인은 알림을 받지 않는다');
select is(tests.val_as(tests.u('no_disc'), $$select value->>'path' from public.get_notifications(null,100) value$$),
  format('/docs/%s/v/2#comment-%s', tests.id('doc'), tests.id('comment')), '댓글 알림이 정확한 확정 리비전과 스레드를 가리킨다');
select is(tests.count_as(tests.u('dev'), $$select * from public.get_notifications(null,100) as n where n->>'summary' = '댓글 작성'$$),
  1::bigint, '질문 작성자는 답글 알림을 받는다');
select is(tests.val_as(tests.u('dev'), $$select public.get_sync_state(0)->>'unread_notifications'$$), '4', '경량 폴링에 읽지 않은 수가 포함된다');
select tests.put('newest', tests.val_as(tests.u('dev'), $$select n->>'id' from public.get_notifications(null,1) n$$));
select tests.put('older', tests.val_as(tests.u('dev'), format($$select n->>'id' from public.get_notifications(%s,1) n$$, tests.id('newest'))));
select is(tests.try_as(tests.u('dev'), format($$select public.mark_notifications_seen(%s)$$, tests.id('newest'))), 'ok', '읽음 워터마크를 저장한다');
select is(tests.try_as(tests.u('dev'), format($$select public.mark_notifications_seen(%s)$$, tests.id('older'))), 'ok', '뒤늦은 요청도 허용한다');
select is(tests.val_as(tests.u('dev'), $$select last_seen_id from public.notification_state$$), tests.id('newest'), '읽음 워터마크가 내려가지 않는다');
select is(tests.try_as(tests.u('namesake'), format($$select public.mark_notifications_seen(%s)$$, tests.id('newest'))), 'PT404', '타인의 알림을 읽을 수 없다');
select is(tests.try_as(tests.u('ai'), format($$select public.mark_notifications_seen(%s)$$, tests.id('newest'))), 'PT403', 'AI는 워터마크를 바꿀 수 없다');
select is(tests.try_as(tests.u('ai'), format($$select public.save_document_v2(jsonb_build_object(
  'id',%s,'base_rev_no',2,'title','AI draft','content','Draft','change_note','AI review','request_id',gen_random_uuid()))$$, tests.id('doc'))),
  'ok', 'AI 초안 알림이 실제 저장을 방해하지 않는다');
select is(tests.count_as(tests.u('editor'), $$select * from public.get_notifications(null,100) n where n->>'by_ai' = 'true'$$),
  1::bigint, '위임자가 AI 초안 알림을 받는다');
select is(tests.count_as(tests.u('author'), $$select * from public.get_notifications(null,100) n where n->>'by_ai' = 'true'$$),
  1::bigint, '직군이 없는 원 작성자도 AI 초안 알림을 받는다');
update public.documents set deleted_at = now() where id = tests.id('doc')::bigint;
select is(tests.val_as(tests.u('no_disc'), $$select public.get_sync_state(0)->>'unread_notifications'$$),
  '0', '삭제된 대상을 폴링 수와 알림에서 제외한다');
select * from finish();
