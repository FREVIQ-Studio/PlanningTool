-- Folio 서버 실시간 신호 (docs/design/folio-server-design.md 4.5)
-- change_log에 행이 들어오면 문장마다 한 번 pg_notify('folio_change')를 보낸다. FolioServer가 LISTEN해서
-- 구독한 앱에 "다시 읽어라" 신호만 보낸다(행 내용은 보내지 않는다. 앱도 내용을 읽지 않는다).
-- 클라우드에서는 듣는 쪽이 없어 아무 일도 하지 않는다. 클라우드 실시간(supabase_realtime 발행)은 그대로다.
create or replace function app.folio_change_notify() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_notify('folio_change', '');
  return null;
end $$;

revoke all on function app.folio_change_notify() from public, anon, authenticated;

drop trigger if exists change_log_folio_notify on public.change_log;
create trigger change_log_folio_notify
  after insert on public.change_log
  for each statement execute function app.folio_change_notify();
