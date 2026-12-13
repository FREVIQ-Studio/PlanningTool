-- 복구 시험 결과 (20261214100001): 기록은 DB 관리자만, 읽기는 관리자만
select no_plan();
select tests.put('admin', tests.create_user('rd_adm', 'admin')::text);
select tests.put('ed', tests.create_user('rd_ed', 'editor')::text);
select tests.put('vw', tests.create_user('rd_vw', 'viewer')::text);
select tests.put('ai', tests.create_user('rd_ai', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));

select is(tests.val_as(tests.u('admin'), $$select public.get_restore_drills_admin()->'drills'$$), '[]', '기록이 없으면 빈 목록');
select ok(app.record_restore_drill('{"drilled_at":"2026-12-12T03:00:00Z","ok":true,"backup_stamp":"2026-12-12.115900","tables":60,"total_rows":4321,"changed_tables":2,"files":12,"file_rows":12,"failed":[]}') > 0, '성공 기록');
select ok(app.record_restore_drill('{"drilled_at":"2026-12-13T03:00:00Z","ok":false,"backup_stamp":"2026-12-13","failed":["표 목록"]}') > 0, '실패 기록(대조 전 멈춤)');
select is(tests.val_as(tests.u('admin'), $$select public.get_restore_drills_admin()#>>'{drills,0,backup_stamp}'$$), '2026-12-13', '최신 기록이 앞');
select is(tests.val_as(tests.u('admin'), $$select public.get_restore_drills_admin()#>>'{drills,0,failed,0}'$$), '표 목록', '실패한 점검 이름');
select is(tests.val_as(tests.u('admin'), $$select public.get_restore_drills_admin()#>>'{drills,1,total_rows}'$$), '4321', '대조 수치');
select throws_ok($$select app.record_restore_drill('{"ok":true,"failed":["x"]}')$$, '23514', null, '실패가 있는데 성공으로 적을 수 없다');
select throws_ok($$select app.record_restore_drill('{"ok":true,"backup_stamp":"C:\\secret"}')$$, '23514', null, '백업 이름 모양이 아니면 거부');

select is(tests.try_as(tests.u('ed'), 'select public.get_restore_drills_admin()'), 'PT403', '편집자는 볼 수 없다');
select is(tests.try_as(tests.u('vw'), 'select public.get_restore_drills_admin()'), 'PT403', '뷰어는 볼 수 없다');
select is(tests.try_as(tests.u('ai'), 'select public.get_restore_drills_admin()'), 'PT403', '편집자가 위임한 AI는 볼 수 없다');
select is(tests.try_as(tests.u('admin'), 'select * from app.restore_drills'), '42501', '표를 직접 읽을 수 없다');
select is(tests.try_as(tests.u('admin'), $$select app.record_restore_drill('{"ok":true}')$$), '42501', '앱에서는 기록할 수 없다');
select ok(not has_function_privilege('anon', 'public.get_restore_drills_admin()', 'execute'), '익명은 실행할 수 없다');
select ok(not has_function_privilege('service_role', 'app.record_restore_drill(jsonb)', 'execute'), 'service_role도 기록할 수 없다');

select count(app.record_restore_drill(jsonb_build_object('ok', true, 'drilled_at', now() + make_interval(mins => g)))) from generate_series(1, 55) g;
select is((select count(*)::int from app.restore_drills), 50, '최근 50번만 남는다');
select * from finish();
