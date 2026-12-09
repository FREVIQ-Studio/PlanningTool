-- v0.3.4: 알림 하나씩 읽음 처리, 안 읽은 개수, 확정 사유 선택
select no_plan();

select tests.put('a', tests.create_user('a_nr', 'editor')::text);
select tests.put('b', tests.create_user('b_nr', 'editor')::text);
select tests.put('c', tests.create_user('c_nr', 'viewer')::text);

-- ── 권한 ──
select ok(not has_function_privilege('anon', 'public.mark_notification_read(bigint)', 'execute'), 'anon은 읽음 처리 불가');
select ok(has_function_privilege('authenticated', 'public.mark_notification_read(bigint)', 'execute'), '로그인 사용자는 읽음 처리');
select ok(not has_function_privilege('authenticated', 'app.notification_seen(uuid, bigint, bigint)', 'execute'), '판정 함수는 직접 못 부름');
select is(tests.try_as(tests.u('b'), $$insert into public.notification_reads (user_id, log_id) select auth.uid(), max(id) from public.change_log$$), '42501',
  '읽음 표에 직접 쓰지 못함');

-- ── 멘션 세 건 ──
select tests.put('doc', tests.val_as(tests.u('a'), $$select public.create_document(null, 'dev', '읽음 문서', 'x')$$));
select tests.put('rev', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select tests.put('start', (select coalesce(max(id), 0)::text from public.change_log));
select tests.val_as(tests.u('a'), format($$select public.add_comment('revision',%s,'@[b_nr](%s) 하나','comment',null,null)$$, tests.id('rev'), tests.u('b')));
select tests.val_as(tests.u('a'), format($$select public.add_comment('revision',%s,'@[b_nr](%s) 둘','comment',null,null)$$, tests.id('rev'), tests.u('b')));
select tests.val_as(tests.u('a'), format($$select public.add_comment('revision',%s,'@[b_nr](%s) 셋','comment',null,null)$$, tests.id('rev'), tests.u('b')));
select tests.put('n1', tests.val_as(tests.u('b'), format($$select min((n->>'id')::bigint)::text from public.get_notifications_v2(%s, 50) n$$, tests.id('start'))));
select tests.put('n3', tests.val_as(tests.u('b'), format($$select max((n->>'id')::bigint)::text from public.get_notifications_v2(%s, 50) n$$, tests.id('start'))));

select is(tests.val_as(tests.u('b'), $$select (public.get_sync_state(0)->>'unread_notifications')$$), '3', '처음에는 안 읽음 3');

-- 가운데가 아닌 첫 알림 하나만 읽음
select is(tests.try_as(tests.u('b'), format($$select public.mark_notification_read(%s)$$, tests.id('n1'))), 'ok', '알림 하나 읽음');
select is(tests.try_as(tests.u('b'), format($$select public.mark_notification_read(%s)$$, tests.id('n1'))), 'ok', '같은 알림을 다시 읽어도 됨');
select is(tests.val_as(tests.u('b'), $$select (public.get_sync_state(0)->>'unread_notifications')$$), '2', '안 읽은 개수가 바로 줄어듦');
select is(tests.val_as(tests.u('b'), format($$select n->>'seen' from public.get_notifications(null, 50) n where (n->>'id')::bigint = %s$$, tests.id('n1'))),
  'true', 'v1 목록에서도 읽음');
select is(tests.val_as(tests.u('b'), format($$select n->>'seen' from public.get_notifications_v2(%s, 50) n where (n->>'id')::bigint = %s$$, tests.id('start'), tests.id('n3'))),
  'false', '다른 알림은 그대로 안 읽음');

-- 남의 알림은 읽음 처리 못 함
select is(tests.try_as(tests.u('c'), format($$select public.mark_notification_read(%s)$$, tests.id('n1'))), 'PT404', '받지 않은 알림은 거부');

-- 모두 읽음이 개별 읽음 행을 정리
select is(tests.try_as(tests.u('b'), format($$select public.mark_notifications_seen(%s)$$, tests.id('n3'))), 'ok', '모두 읽음');
select is(tests.val_as(tests.u('b'), $$select (public.get_sync_state(0)->>'unread_notifications')$$), '0', '모두 읽음 뒤 0');
select is((select count(*)::text from public.notification_reads where user_id = tests.u('b')), '0', '워터마크 아래 개별 읽음 행 정리');
select is(tests.try_as(tests.u('b'), format($$select public.mark_notification_read(%s)$$, tests.id('n1'))), 'ok', '이미 읽은 알림은 그냥 통과');
select is((select count(*)::text from public.notification_reads where user_id = tests.u('b')), '0', '워터마크 아래는 행을 만들지 않음');

-- ── 확정 사유 선택 ──
select is(tests.val_as(tests.u('a'), format($$select public.publish_document(%s, 1, '')->>'version_no'$$, tests.id('doc'))), '1', '사유 없이 확정');
select is((select publish_note is null and published_at is not null and published_by is not null
  from public.doc_revisions where id = tests.id('rev')::bigint)::text, 'true', '빈 사유는 null로 저장');
select is((select reason is null from public.change_log where entity_type = 'revision' and action = 'publish'
  and entity_id = tests.id('rev') order by id desc limit 1)::text, 'true', '이력의 사유도 비어 있음');
select is(tests.val_as(tests.u('a'), format($$select count(*)::text from public.v_revisions where document_id = %s and version_no = 1$$, tests.id('doc'))),
  '1', '확정본 목록에 보임');
select is(tests.try(format($$update public.doc_revisions set publish_note = '  ' where id = %s$$, tests.id('rev'))), 'PT422', '확정 뒤 사유 변경 거부');
select is(tests.val_as(tests.u('a'), format($$select public.save_document(%s, 1, '읽음 문서', 'y', null)->>'rev_no'$$, tests.id('doc'))), '2', '새 리비전');
select is(tests.val_as(tests.u('a'), format($$select public.publish_document(%s, 2, '  검토 완료 ')->>'version_no'$$, tests.id('doc'))), '2', '사유 있는 확정');
select is((select publish_note from public.doc_revisions where document_id = tests.id('doc')::bigint and version_no = 2), '검토 완료', '사유는 앞뒤 공백 제거');
select is(tests.try(format($$insert into public.doc_revisions (document_id, rev_no, title, content, created_by, version_no, published_at, published_by, publish_note)
  values (%s, 99, 't', 'c', '%s', 99, now(), '%s', ' ')$$, tests.id('doc'), tests.u('a'), tests.u('a'))), '23514', '공백만 있는 사유는 제약 위반');

-- ── 목록 N/U 확인 기록 ──
select ok(not has_function_privilege('anon', 'public.mark_entity_seen(text, bigint)', 'execute'), 'anon은 확인 기록 불가');
select is(tests.try_as(tests.u('b'), format($$select public.mark_entity_seen('document', %s)$$, tests.id('doc'))), 'ok', '기획서 확인 기록');
select is(tests.try_as(tests.u('c'), format($$select public.mark_entity_seen('item', %s)$$, tests.id('doc'))), 'ok', '뷰어도 확인 기록');
select is(tests.try_as(tests.u('b'), $$select public.mark_entity_seen('issue', 1)$$), 'PT422', '모르는 종류 거부');
select is(tests.try_as(tests.u('b'), $$select public.mark_entity_seen('item', 0)$$), 'PT422', '잘못된 id 거부');
select is(tests.count_as(tests.u('b'), $$select * from public.entity_views$$), 1::bigint, '내 기록만 보임');
select is(tests.count_as(tests.u('a'), $$select * from public.entity_views$$), 0::bigint, '다른 사람 기록은 안 보임');
select is(tests.try_as(tests.u('b'), format($$select public.mark_entity_seen('document', %s)$$, tests.id('doc'))), 'ok', '다시 열면 시각만 갱신');
select is(tests.count_as(tests.u('b'), $$select * from public.entity_views$$), 1::bigint, '행은 하나');
select is(tests.try_as(tests.u('b'), $$insert into public.entity_views (user_id, entity_type, entity_id) values (auth.uid(), 'item', 5)$$), '42501', '표에 직접 쓰지 못함');
update public.entity_views set seen_at = now() - interval '8 days' where user_id = tests.u('c');
select tests.try_as(tests.u('c'), format($$select public.mark_entity_seen('document', %s)$$, tests.id('doc')));
select is((select count(*)::text from public.entity_views where user_id = tests.u('c')), '1', '7일 지난 기록은 정리');

select * from finish();
