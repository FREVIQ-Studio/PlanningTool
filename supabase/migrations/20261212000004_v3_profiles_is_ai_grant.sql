-- 구성원 목록(담당자 후보)이 AI 계정을 걸러 내려고 profiles.is_ai를 읽는다.
-- 0.2.0부터 이 열의 권한이 빠져 있어 구성원 목록 조회가 403(42501)을 받았다.
-- 열 단위로 is_ai만 더 연다. 행 범위는 기존 RLS(profiles_self, profiles_members)를 그대로 따르고,
-- must_change_password·delegate_of 같은 관리 칸과 anon 권한은 바꾸지 않는다.
grant select (is_ai) on public.profiles to authenticated;
