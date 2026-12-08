select no_plan();
select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(p_parent_id=>null,p_discipline=>'dev',p_title=>'기획',p_content=>'초안')$$));
select is(tests.val_as(tests.u('ed'),format($$select public.save_document(p_id=>%s,p_base_rev_no=>1,p_title=>'기획',p_content=>'수정',p_change_note=>null)->>'rev_no'$$,tests.id('doc'))),'2','v1 실제 저장 인자');
select is(tests.try_as(tests.u('ed'),format($$select public.publish_document(p_id=>%s,p_rev_no=>1,p_publish_note=>'검토')$$,tests.id('doc'))),'PT409','대화 중 새 리비전을 저장하면 확정 충돌');
select is(tests.val_as(tests.u('ed'),format($$select public.publish_document(p_id=>%s,p_rev_no=>2,p_publish_note=>'검토')->>'version_no'$$,tests.id('doc'))),'1','v1 실제 확정 인자');
select is(tests.try_as(tests.u('ed'),$$select public.search(p_q=>'기획')$$),'ok','v1 검색');
select is(tests.try_as(tests.u('ed'),$$select public.get_home()$$),'ok','v1 홈');
select is(tests.try_as(tests.u('ed'),$$select public.record_backup()$$),'ok','v1 전체 백업 기록');
select ok((select last_backup_at is not null from public.app_meta where id),'홈 백업 시각 기록');
update public.app_meta set last_backup_at = '2000-01-01'::timestamptz where id;
select is(tests.try_as(tests.u('ed'),$$select public.record_backup_v2('db_only')$$),'ok','DB 전용 백업 기록');
select ok((select last_db_only_backup_at is not null and last_backup_at = '2000-01-01'::timestamptz from public.app_meta where id),
  'DB 전용 백업은 전체 백업 시각과 분리된다');
update public.documents set kind='canvas' where id=tests.id('doc')::bigint;
select is(tests.try_as(tests.u('ed'),format($$select public.save_document(p_id=>%s,p_base_rev_no=>2,p_title=>'기획',p_content=>'저장',p_change_note=>null)$$,tests.id('doc'))),'PT426','v1 캔버스 저장 거부');
select is(tests.try_as(tests.u('ed'),$$select public.create_document_v2('{"discipline":"dev","title":"캔버스","kind":"canvas"}')$$),'PT422','0단계 캔버스 기능 비활성');
select is((select kind from public.v_documents where id=tests.id('doc')::bigint),'canvas','뷰에서 문서 종류 제공');
select * from finish();
