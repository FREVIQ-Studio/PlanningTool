-- 메신저 서버 연결 정보 (docs/design/messenger-design.md 4.3, 4.6, 16.2 N-3)
--
-- app_meta.messenger_endpoint: { urls: ["https://<공인IP>:<포트>", …], tls: { mode: "pinned", ca_pem: [...] } | { mode: "public" }, updated_at }
-- 모두 공개 값(주소와 루트 인증서)이다. 앱과 pt가 지금 app_meta를 읽는 경로로 읽는다(열은 뒤에만 더한다).
-- 쓰기는 사람 관리자 전용 RPC set_messenger_endpoint 하나. 바뀐 내용은 change_log에 남는다.
-- 형식 검사는 messenger/protocol/src/endpoint.ts(MessengerEndpoint)와 같은 규칙의 최소 부분이다.

alter table public.app_meta
  add column messenger_endpoint jsonb check (messenger_endpoint is null or jsonb_typeof(messenger_endpoint) = 'object');

create function app.set_messenger_endpoint__core(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := nullif(btrim(coalesce(p->>'reason', '')), '');
  v_urls jsonb := p->'urls';
  v_tls jsonb := p->'tls';
  v_mode text := p->'tls'->>'mode';
  v_before jsonb;
  v_after jsonb;
begin
  if exists (select 1 from app.principal() where is_ai) then perform app.fail('PT403', '사람 관리자만 메신저 서버 주소를 바꿀 수 있습니다.'); end if;
  select messenger_endpoint into v_before from public.app_meta where id for update;
  if coalesce((p->>'clear')::boolean, false) then
    v_after := null;
  else
    if jsonb_typeof(v_urls) is distinct from 'array' or jsonb_array_length(v_urls) not between 1 and 2
       or exists (select 1 from jsonb_array_elements(v_urls) u
         where jsonb_typeof(u) <> 'string' or char_length(u #>> '{}') > 200
           or (u #>> '{}') !~ '^https://(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?/?$') then
      perform app.fail('PT422', '주소는 https://<주소>:<포트> 형식으로 1~2개여야 합니다.', jsonb_build_object('reason', 'validation'));
    end if;
    if v_mode = 'pinned' then
      if jsonb_typeof(v_tls->'ca_pem') is distinct from 'array' or jsonb_array_length(v_tls->'ca_pem') not between 1 and 2
         or exists (select 1 from jsonb_array_elements(v_tls->'ca_pem') c
           where jsonb_typeof(c) <> 'string' or char_length(c #>> '{}') > 16384
             or (c #>> '{}') !~ '^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$') then
        perform app.fail('PT422', '사설 CA 방식에는 PEM 루트 인증서가 1~2개 필요합니다.', jsonb_build_object('reason', 'validation'));
      end if;
      v_tls := jsonb_build_object('mode', 'pinned', 'ca_pem', v_tls->'ca_pem');
    elsif v_mode = 'public' then
      v_tls := jsonb_build_object('mode', 'public');
    else
      perform app.fail('PT422', 'tls.mode는 pinned 또는 public입니다.', jsonb_build_object('reason', 'validation'));
    end if;
    v_after := jsonb_build_object('urls', v_urls, 'tls', v_tls,
      'updated_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  end if;
  update public.app_meta set messenger_endpoint = v_after, updated_at = now() where id;
  perform app.log(v_actor, 'settings', 'messenger_endpoint', 'update', '메신저 서버 주소 변경', v_reason, null, null,
    jsonb_build_object('before_urls', v_before->'urls', 'after_urls', v_after->'urls', 'tls_mode', v_after->'tls'->>'mode'));
  return jsonb_build_object('messenger_endpoint', v_after);
end $$;
revoke execute on function app.set_messenger_endpoint__core(jsonb) from public, anon, authenticated, service_role;

-- AI 게이트 래퍼 (gen-gate-wrappers.mjs와 같은 형태). 사람 관리자만: AI는 게이트에서 거절된다.
insert into app.pt_ops (op, cap, is_write) values ('set_messenger_endpoint', 'human.only', true);
create function public.set_messenger_endpoint(p_endpoint jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('set_messenger_endpoint');
  v_result := app.set_messenger_endpoint__core(p_endpoint);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.set_messenger_endpoint(jsonb) from public;
grant execute on function public.set_messenger_endpoint(jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
