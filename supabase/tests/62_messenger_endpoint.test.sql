-- 메신저 서버 연결 정보 app_meta.messenger_endpoint (docs/design/messenger-design.md 4.3)
select no_plan();
select tests.put('admin', tests.create_user('me_adm', 'admin')::text);
select tests.put('ed', tests.create_user('me_ed', 'editor')::text);
select tests.put('vw', tests.create_user('me_vw', 'viewer')::text);
select tests.put('ai_a', tests.create_user('me_ai_a', 'viewer', 'pending')::text);
select is(tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai_a'), 'role', 'ai_drafter', 'delegate_of', tests.u('admin')))), 'ok', 'admin 위임 AI 승인');

select tests.put('pem', E'-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIU\n-----END CERTIFICATE-----\n');
select tests.put('ep', jsonb_build_object('urls', jsonb_build_array('https://203.0.113.7:8443'),
  'tls', jsonb_build_object('mode', 'pinned', 'ca_pem', jsonb_build_array(tests.id('pem'))), 'reason', '설치')::text);

select is((select messenger_endpoint from public.app_meta), null, '처음에는 등록되지 않았다');
select is(tests.try_as(tests.u('ed'), format('select public.set_messenger_endpoint(%L)', tests.id('ep'))), 'PT403', 'editor는 등록할 수 없다');
select is(tests.try_as(tests.u('ai_a'), format('select public.set_messenger_endpoint(%L)', tests.id('ep'))), 'PT403', 'admin 위임 AI도 등록할 수 없다(사람 관리자만)');
select is(tests.try_as(tests.u('admin'), format('select public.set_messenger_endpoint(%L)', tests.id('ep'))), 'ok', '관리자 등록');
select is((select messenger_endpoint->'urls'->>0 from public.app_meta), 'https://203.0.113.7:8443', '주소 저장');
select is((select messenger_endpoint->'tls'->>'mode' from public.app_meta), 'pinned', '사설 CA 방식');
select ok((select messenger_endpoint ? 'updated_at' and not messenger_endpoint ? 'reason' from public.app_meta), '갱신 시각을 서버가 넣고 사유는 저장하지 않는다');
select ok(exists (select 1 from public.change_log where entity_type = 'settings' and entity_id = 'messenger_endpoint' and actor_id = tests.u('admin')), '변경 이력');
select is(tests.val_as(tests.u('vw'), $$select messenger_endpoint->'urls'->>0 from public.app_meta$$), 'https://203.0.113.7:8443', '구성원은 app_meta에서 읽는다');

-- 형식 검사
select is(tests.try_as(tests.u('admin'), format('select public.set_messenger_endpoint(%L)', jsonb_build_object('urls', jsonb_build_array('http://203.0.113.7:8443'), 'tls', jsonb_build_object('mode', 'public')))), 'PT422', 'http 주소 거부');
select is(tests.try_as(tests.u('admin'), format('select public.set_messenger_endpoint(%L)', jsonb_build_object('urls', jsonb_build_array('https://203.0.113.7:8443/path'), 'tls', jsonb_build_object('mode', 'public')))), 'PT422', '경로가 있는 주소 거부');
select is(tests.try_as(tests.u('admin'), format('select public.set_messenger_endpoint(%L)', jsonb_build_object('urls', jsonb_build_array('https://a:1', 'https://b:2', 'https://c:3'), 'tls', jsonb_build_object('mode', 'public')))), 'PT422', '주소는 둘까지');
select is(tests.try_as(tests.u('admin'), format('select public.set_messenger_endpoint(%L)', jsonb_build_object('urls', jsonb_build_array('https://203.0.113.7:8443'), 'tls', jsonb_build_object('mode', 'pinned', 'ca_pem', jsonb_build_array())))), 'PT422', '사설 CA 방식에 루트 없음 거부');
select is(tests.try_as(tests.u('admin'), format('select public.set_messenger_endpoint(%L)', jsonb_build_object('urls', jsonb_build_array('https://203.0.113.7:8443'), 'tls', jsonb_build_object('mode', 'insecure')))), 'PT422', '모르는 tls.mode 거부');
select is(tests.try_as(tests.u('admin'), format('select public.set_messenger_endpoint(%L)', jsonb_build_object('urls', jsonb_build_array('https://203.0.113.7:8443', 'https://[fd00::7]:8443'), 'tls', jsonb_build_object('mode', 'public', 'ca_pem', jsonb_build_array('x'))))), 'ok', '공인 인증서 방식, 둘째 주소');
select is((select messenger_endpoint->'tls' from public.app_meta), '{"mode": "public"}'::jsonb, '공인 방식에는 루트를 남기지 않는다');
select is(tests.try_as(tests.u('admin'), $$select public.set_messenger_endpoint('{"clear": true, "reason": "제거"}'::jsonb)$$), 'ok', '등록 지우기');
select is((select messenger_endpoint from public.app_meta), null, '지운 뒤 null');

select ok(exists (select 1 from app.pt_ops where op = 'set_messenger_endpoint' and cap = 'human.only'), '게이트: 사람 전용');
select is(tests.try_as(tests.u('admin'), $$select public.set_messenger_endpoint(p_endpoint => '{"clear": true}'::jsonb)$$), 'ok', '인자 이름은 p_endpoint(앱이 이름으로 부른다)');

-- 기능 플래그 features.messenger (20261215000013)
select is((select features->'messenger' from public.app_meta), 'false'::jsonb, '메신저 플래그는 꺼진 값으로 시작');
select is(tests.try_as(tests.u('ed'), $$select public.update_app_meta_v2('{"features": {"messenger": true}}'::jsonb)$$), 'PT403', 'editor는 켤 수 없다');
select is(tests.try_as(tests.u('admin'), $$select public.update_app_meta_v2('{"features": {"messenger": true}}'::jsonb)$$), 'ok', '관리자가 켠다');
select is((select features->'messenger' from public.app_meta), 'true'::jsonb, '켜짐');
select is((select features->'canvas' from public.app_meta) is not null, true, '다른 플래그는 그대로');

select * from finish();
