-- v0.5.4: 상위 기획서 확인 시 하위 전체 확인·해제와 되돌리기 (set_doc_check_tree, restore_doc_checks)
select no_plan();

select tests.put('ed', tests.create_user('ed_dct', 'editor')::text);
select tests.put('vw', tests.create_user('vw_dct', 'viewer')::text);
select tests.put('pend', tests.create_user('pend_dct', 'viewer', 'pending')::text);
select tests.put('ai', tests.create_user('ai_dct', 'viewer', 'pending')::text);
select tests.put('adm', tests.create_user('adm_dct', 'admin')::text);
select tests.try_as(tests.u('adm'), format('select public.approve_user_v2(%L)', jsonb_build_object(
  'user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));

-- 트리: root > mid > (leaf1, leaf2), root > gone(삭제), other(무관)
select tests.put('root', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '상위', '상위 본문')$$));
select tests.put('mid', tests.val_as(tests.u('ed'), format($$select public.create_document(%s, 'dev', '중간', '중간 본문')$$, tests.id('root'))));
select tests.put('leaf1', tests.val_as(tests.u('ed'), format($$select public.create_document(%s, 'dev', '잎1', '잎1 본문')$$, tests.id('mid'))));
select tests.put('leaf2', tests.val_as(tests.u('ed'), format($$select public.create_document(%s, 'dev', '잎2', '잎2 본문')$$, tests.id('mid'))));
select tests.put('gone', tests.val_as(tests.u('ed'), format($$select public.create_document(%s, 'dev', '삭제됨', '본문')$$, tests.id('root'))));
select tests.val_as(tests.u('ed'), format($$select public.delete_document_v2(%s, '정리')$$, tests.id('gone')));
select tests.put('other', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '무관', '본문')$$));

-- ── 권한 ──
select ok(not has_function_privilege('anon', 'public.set_doc_check_tree(bigint, boolean)', 'execute'), 'anon은 하위 일괄 확인 불가');
select ok(not has_function_privilege('anon', 'public.restore_doc_checks(jsonb)', 'execute'), 'anon은 되돌리기 불가');
select is(tests.try_as(tests.u('pend'), format($$select public.set_doc_check_tree(%s, true)$$, tests.id('root'))), 'PT403', '승인 전 사용자 거부');
select is(tests.try_as(tests.u('ai'), format($$select public.set_doc_check_tree(%s, true)$$, tests.id('root'))), 'PT403', 'AI 계정은 일괄 확인하지 않음');
select is(tests.try_as(tests.u('ai'), $$select public.restore_doc_checks('[]'::jsonb)$$), 'PT403', 'AI 계정은 되돌리기 않음');
select is(tests.try_as(tests.u('vw'), $$select public.set_doc_check_tree(999999999, true)$$), 'PT404', '없는 기획서');
select is(tests.try_as(tests.u('vw'), format($$select public.set_doc_check_tree(%s, true)$$, tests.id('gone'))), 'PT404', '삭제된 기획서');
select is(tests.try_as(tests.u('vw'), format($$select public.set_doc_check_tree(%s, null)$$, tests.id('root'))), 'PT422', '체크 값 없음 거부');

-- ── 하위 일괄 확인 ──
-- 잎1만 먼저 확인하고 원본을 고쳐 "수정됨" 상태로 둔다
select tests.val_as(tests.u('vw'), format($$select public.set_doc_check(%s, true)$$, tests.id('leaf1')));
select tests.val_as(tests.u('ed'), format($$select public.save_document(%s, 1, '잎1', '잎1 본문 수정', null)$$, tests.id('leaf1')));
select is(tests.val_as(tests.u('vw'), format($$select stale::text from public.v_doc_checks where document_id = %s and user_id = auth.uid()$$, tests.id('leaf1'))),
  'true', '잎1은 수정됨');
select tests.put('res', tests.val_as(tests.u('vw'), format($$select public.set_doc_check_tree(%s, true)::text$$, tests.id('root'))));
select is((tests.id('res')::jsonb->>'count')::int, 4, '상위·중간·잎 둘(삭제된 하위 제외)');
select is(jsonb_array_length(tests.id('res')::jsonb->'previous'), 4, '바꾸기 전 상태를 돌려준다');
select is((select count(*)::int from jsonb_array_elements(tests.id('res')::jsonb->'previous') e where (e->>'checked')::boolean), 1, '이전에는 잎1만 확인');
select is(tests.count_as(tests.u('vw'), format($$select * from public.v_doc_checks where user_id = auth.uid() and not stale and document_id in (%s, %s, %s, %s)$$,
  tests.id('root'), tests.id('mid'), tests.id('leaf1'), tests.id('leaf2'))), 4::bigint, '하위 모두 최신으로 확인');
select is(tests.count_as(tests.u('vw'), format($$select * from public.doc_checks where user_id = auth.uid() and document_id in (%s, %s)$$,
  tests.id('gone'), tests.id('other'))), 0::bigint, '삭제된 하위·무관한 기획서는 건드리지 않음');
select is(tests.val_as(tests.u('vw'), format($$select (head_rev_id = (select head_rev_id from public.documents where id = %s))::text from public.doc_checks where user_id = auth.uid() and document_id = %s$$,
  tests.id('leaf1'), tests.id('leaf1'))), 'true', '수정됨이던 하위는 현재 리비전 기준');
select is(tests.count_as(tests.u('ed'), format($$select * from public.v_doc_checks where user_id = auth.uid() and document_id = %s$$, tests.id('root'))), 0::bigint,
  '다른 사람의 체크는 그대로');

-- ── 되돌리기 ──
select is(tests.val_as(tests.u('vw'), format($$select public.restore_doc_checks(%L::jsonb)->>'restored'$$, tests.id('res')::jsonb->'previous')), '4', '이전 상태로 되돌림');
select is(tests.count_as(tests.u('vw'), format($$select * from public.doc_checks where user_id = auth.uid() and document_id in (%s, %s, %s)$$,
  tests.id('root'), tests.id('mid'), tests.id('leaf2'))), 0::bigint, '전에 확인 안 한 기획서는 다시 확인 안 함');
select is(tests.val_as(tests.u('vw'), format($$select stale::text from public.v_doc_checks where document_id = %s and user_id = auth.uid()$$, tests.id('leaf1'))),
  'true', '잎1은 다시 수정됨(예전 기준 리비전)');

-- 되돌리기 입력 검증: 다른 기획서의 리비전, 형식 오류
select is(tests.try_as(tests.u('vw'), format($$select public.restore_doc_checks(%L::jsonb)$$, jsonb_build_array(jsonb_build_object(
  'document_id', tests.id('leaf2')::bigint, 'checked', true, 'checked_at', '2026-12-01T00:00:00Z',
  'head_rev_id', (select head_rev_id from public.documents where id = tests.id('other')::bigint), 'published_rev_id', null)))), 'PT422', '다른 기획서의 리비전 거부');
select is(tests.try_as(tests.u('vw'), format($$select public.restore_doc_checks(%L::jsonb)$$, jsonb_build_array(jsonb_build_object(
  'document_id', tests.id('leaf2')::bigint, 'checked', true, 'checked_at', '2999-01-01T00:00:00Z',
  'head_rev_id', (select head_rev_id from public.documents where id = tests.id('leaf2')::bigint), 'published_rev_id', null)))), 'PT422', '미래 시각 거부');
select is(tests.try_as(tests.u('vw'), $$select public.restore_doc_checks('{"a":1}'::jsonb)$$), 'PT422', '배열이 아니면 거부');
select is(tests.try_as(tests.u('vw'), $$select public.restore_doc_checks('[{"document_id":"x","checked":true}]'::jsonb)$$), 'PT422', '형식 오류 거부');
select is(tests.try_as(tests.u('vw'), $$select public.restore_doc_checks('[{"document_id":999999999,"checked":false}]'::jsonb)$$), 'PT404', '없는 기획서 거부');

-- ── 하위 일괄 해제 ──
select tests.val_as(tests.u('vw'), format($$select public.set_doc_check_tree(%s, true)$$, tests.id('root')));
select tests.val_as(tests.u('vw'), format($$select public.set_doc_check(%s, true)$$, tests.id('other')));
select is(tests.val_as(tests.u('vw'), format($$select public.set_doc_check_tree(%s, false)->>'count'$$, tests.id('mid'))), '3', '중간에서 해제하면 중간·잎 둘');
select is(tests.count_as(tests.u('vw'), format($$select * from public.doc_checks where user_id = auth.uid() and document_id in (%s, %s, %s)$$,
  tests.id('mid'), tests.id('leaf1'), tests.id('leaf2'))), 0::bigint, '하위 모두 해제');
select is(tests.count_as(tests.u('vw'), format($$select * from public.doc_checks where user_id = auth.uid() and document_id in (%s, %s)$$,
  tests.id('root'), tests.id('other'))), 2::bigint, '상위와 무관한 기획서는 그대로');

select * from finish();
