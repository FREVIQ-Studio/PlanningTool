-- v0.5.3: 기획서 "확인함" 체크 (doc_checks, set_doc_check, v_doc_checks)
select no_plan();

select tests.put('ed', tests.create_user('ed_dc', 'editor')::text);
select tests.put('vw', tests.create_user('vw_dc', 'viewer')::text);
select tests.put('pend', tests.create_user('pend_dc', 'viewer', 'pending')::text);
select tests.put('ai', tests.create_user('ai_dc', 'viewer', 'pending')::text);
select tests.put('adm', tests.create_user('adm_dc', 'admin')::text);
select tests.try_as(tests.u('adm'), format('select public.approve_user_v2(%L)', jsonb_build_object(
  'user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));

select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '확인 문서', '본문')$$));

-- ── 권한 ──
select ok(not has_function_privilege('anon', 'public.set_doc_check(bigint, boolean)', 'execute'), 'anon은 체크 불가');
select ok(not has_table_privilege('anon', 'public.v_doc_checks', 'select'), 'anon은 체크 목록 불가');
select is(tests.try_as(tests.u('vw'), $$insert into public.doc_checks (user_id, document_id, head_rev_id) select auth.uid(), id, head_rev_id from public.documents limit 1$$),
  '42501', '표에 직접 쓰지 못함');
select is(tests.try_as(tests.u('pend'), format($$select public.set_doc_check(%s, true)$$, tests.id('doc'))), 'PT403', '승인 전 사용자 거부');
select is(tests.try_as(tests.u('ai'), format($$select public.set_doc_check(%s, true)$$, tests.id('doc'))), 'PT403', 'AI 계정은 체크하지 않음');
select is(tests.try_as(tests.u('vw'), $$select public.set_doc_check(999999999, true)$$), 'PT404', '없는 기획서');
select is(tests.try_as(tests.u('vw'), format($$select public.set_doc_check(%s, null)$$, tests.id('doc'))), 'PT422', '체크 값 없음 거부');

-- ── 체크·해제 ──
select is(tests.val_as(tests.u('vw'), format($$select public.set_doc_check(%s, true)->>'checked'$$, tests.id('doc'))), 'true', '뷰어도 체크');
select is(tests.val_as(tests.u('ed'), format($$select public.set_doc_check(%s, true)->>'checked'$$, tests.id('doc'))), 'true', '작성자도 체크');
select is(tests.count_as(tests.u('vw'), format($$select * from public.v_doc_checks where document_id = %s$$, tests.id('doc'))), 2::bigint, '팀원 모두의 체크가 보임');
select is(tests.val_as(tests.u('vw'), format($$select string_agg(display_name, ',' order by display_name) from public.v_doc_checks where document_id = %s$$, tests.id('doc'))),
  'ed_dc,vw_dc', '확인한 사람 이름');
select is(tests.val_as(tests.u('vw'), format($$select bool_or(stale)::text from public.v_doc_checks where document_id = %s$$, tests.id('doc'))), 'false', '처음에는 최신');
select is(tests.val_as(tests.u('vw'), format($$select public.set_doc_check(%s, true)->>'checked'$$, tests.id('doc'))), 'true', '다시 체크해도 됨');
select is(tests.count_as(tests.u('vw'), format($$select * from public.doc_checks where document_id = %s and user_id = auth.uid()$$, tests.id('doc'))), 1::bigint, '사용자별 행은 하나');

-- ── 원본이 바뀌면 다시 확인 필요 ──
select tests.val_as(tests.u('ed'), format($$select public.save_document(%s, 1, '확인 문서', '본문 수정', null)$$, tests.id('doc')));
select is(tests.val_as(tests.u('vw'), format($$select stale::text from public.v_doc_checks where document_id = %s and user_id = auth.uid()$$, tests.id('doc'))),
  'true', '새 리비전 뒤에는 다시 확인 필요');
select is(tests.val_as(tests.u('vw'), format($$select public.set_doc_check(%s, true)->>'stale'$$, tests.id('doc'))), 'false', '다시 체크하면 최신');
select is(tests.val_as(tests.u('vw'), format($$select stale::text from public.v_doc_checks where document_id = %s and user_id = auth.uid()$$, tests.id('doc'))),
  'false', '다시 체크한 뒤 최신');
select tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 2, null)$$, tests.id('doc')));
select is(tests.val_as(tests.u('vw'), format($$select stale::text from public.v_doc_checks where document_id = %s and user_id = auth.uid()$$, tests.id('doc'))),
  'true', '새 확정 버전 뒤에도 다시 확인 필요');
select tests.val_as(tests.u('ed'), format($$select public.update_document_meta_v2(%L)$$, jsonb_build_object('id', tests.id('doc')::bigint, 'due_date', '2026-12-31')));
select tests.val_as(tests.u('vw'), format($$select public.set_doc_check(%s, true)$$, tests.id('doc')));
select is(tests.val_as(tests.u('vw'), format($$select stale::text from public.v_doc_checks where document_id = %s and user_id = auth.uid()$$, tests.id('doc'))),
  'false', '확정 뒤 다시 체크하면 최신');

-- ── 해제 ──
select is(tests.val_as(tests.u('vw'), format($$select public.set_doc_check(%s, false)->>'checked'$$, tests.id('doc'))), 'false', '체크 해제');
select is(tests.count_as(tests.u('ed'), format($$select * from public.v_doc_checks where document_id = %s$$, tests.id('doc'))), 1::bigint, '해제하면 목록에서 빠짐');
select is(tests.try_as(tests.u('vw'), format($$select public.set_doc_check(%s, false)$$, tests.id('doc'))), 'ok', '체크 없는데 해제해도 됨');

-- ── 삭제된 기획서 ──
select tests.val_as(tests.u('ed'), format($$select public.delete_document_v2(%s, '정리')$$, tests.id('doc')));
select is(tests.try_as(tests.u('vw'), format($$select public.set_doc_check(%s, true)$$, tests.id('doc'))), 'PT404', '삭제된 기획서는 체크 불가');
select is(tests.count_as(tests.u('ed'), format($$select * from public.v_doc_checks where document_id = %s$$, tests.id('doc'))), 0::bigint, '삭제된 기획서의 체크는 숨김');

select * from finish();
