-- Folio 서버 실시간 신호 트리거 (20261216000001)
select plan(4);

select has_trigger('public', 'change_log', 'change_log_folio_notify', 'change_log에 Folio 신호 트리거가 있다');
select trigger_is('public', 'change_log', 'change_log_folio_notify', 'app', 'folio_change_notify', '트리거 함수는 app.folio_change_notify');
select ok(not has_function_privilege('authenticated', 'app.folio_change_notify()', 'execute'), '로그인 사용자는 신호 함수를 직접 부를 수 없다');
select ok(not has_function_privilege('anon', 'app.folio_change_notify()', 'execute'), '익명은 신호 함수를 직접 부를 수 없다');

select * from finish();
