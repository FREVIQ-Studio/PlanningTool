-- v0.5.0 CLI S4: 모든 쓰기 RPC에 게이트 래퍼가 있고, 사람 권한은 그대로다 (docs/DESIGN-ai-cli.md 5.4)
select no_plan();

-- 래퍼 구조
select is(
  (select count(*)::int from app.pt_ops o
   where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = o.op and p.prosrc like '%app.pt_gate(''' || o.op || ''')%')),
  0, 'app.pt_ops의 모든 RPC는 public 래퍼에서 pt_gate를 부른다');
select is(
  (select count(*)::int from app.pt_ops o
   where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'app' and p.proname = o.op || '__core')),
  0, '원래 함수는 app.<이름>__core로 옮겨졌다');
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and p.proname like '%\_\_core'
     and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  0, '클라이언트는 __core 함수를 직접 부를 수 없다');
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile = 'v' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')
     and p.proname not in (select op from app.pt_ops)
     and p.proname not in ('create_document', 'save_document', 'delete_build', 'delete_category', 'delete_document',
       'delete_issue', 'delete_item', 'update_build', 'update_app_meta', 'approve_user', 'record_backup',
       'record_backup_v2', 'clear_must_change_password', 'set_ai_grants_admin')),
  0, '게이트가 없는 쓰기 RPC는 AI가 원래 거부되는 구버전·사람 전용 함수뿐');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'admin_begin_delete_user' and p.prosrc like '%guard_ai_target%'),
  'Edge Function용 사용자 삭제 시작 함수에 AI 대상 보호');

-- 사람 권한 보존(대표 경로)
select tests.put('admin', tests.create_user('g_adm', 'admin')::text);
select tests.put('ed', tests.create_user('g_ed', 'editor')::text);
select tests.put('vw', tests.create_user('g_vw', 'viewer')::text);
select is(tests.try_as(tests.u('ed'), $$select public.create_build('9.9.1')$$), 'ok', 'editor 빌드 생성');
select is(tests.try_as(tests.u('vw'), $$select public.create_build('9.9.2')$$), 'PT403', 'viewer 빌드 생성 거부');
select is(tests.try_as(tests.u('vw'), $$select public.create_issue('{"title":"뷰어 이슈"}'::jsonb)$$), 'ok', 'viewer 이슈 생성');
select is(tests.try_as(tests.u('vw'), $$select public.create_calendar_event('{"title":"뷰어 일정","start_date":"2026-12-20"}'::jsonb)$$), 'ok', 'viewer 일정 생성');
select is(tests.try_as(tests.u('ed'), $$select public.list_users_admin()$$), 'PT403', 'editor 사용자 목록 거부');
select is(tests.try_as(tests.u('admin'), $$select public.list_users_admin()$$), 'ok', 'admin 사용자 목록');
select is(tests.try_as(null, $$select public.create_build('9.9.3')$$), '42501', 'anon은 래퍼도 실행할 수 없다');
select is(tests.try_as(tests.u('ed'), $$select public.get_my_caps()->>'effective_role'$$), 'ok', '사람도 내 능력을 조회한다');
select is(tests.val_as(tests.u('ed'), $$select (public.get_my_caps()->>'is_ai')$$), 'false', '사람은 is_ai=false');

-- 게이트 실효 역할은 호출이 끝나면 되돌아간다
select is(current_setting('pt.ai_role', true), '', '게이트 뒤 실효 역할 설정이 남지 않는다');

select * from finish();
