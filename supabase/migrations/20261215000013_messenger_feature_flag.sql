-- 메신저 기능 플래그 app_meta.features.messenger (docs/design/messenger-design.md 4.3)
--
-- 앱은 features.messenger가 true이고 messenger_endpoint가 등록되어 있을 때만 메신저 탭을 보인다.
-- 기존 canvas 플래그와 같이 꺼진 값으로 시작하고, 관리자가 update_app_meta_v2({features:{messenger:true}})
-- (pt admin meta set --feature messenger=true 또는 운영 → 메신저 서버)로 켠다. 이미 값이 있으면 건드리지 않는다.

alter table public.app_meta alter column features set default '{"canvas":false,"messenger":false}'::jsonb;
update public.app_meta set features = features || '{"messenger":false}'::jsonb where not features ? 'messenger';

notify pgrst, 'reload schema';
