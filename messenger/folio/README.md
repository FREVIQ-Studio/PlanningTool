# Folio 서버

Supabase 없이 팀 서버 PC에서 Folio를 돌리는 서버다. 설계는 `docs/design/folio-server-design.md`에 있다.

- `db/bootstrap.sql`: Windows PostgreSQL 새 DB에 클라우드와 같은 역할, auth·storage 표, `auth.uid()`를 만든다(슈퍼유저로 실행).
- `src/db/migrate.ts`: 부트스트랩을 적용한 뒤 `supabase/migrations`를 postgres 역할(슈퍼유저 아님)로 적용한다.

## 개발·시험 환경

1. PostgreSQL 17 Windows 바이너리(EDB zip)를 풀고, 그 `bin` 폴더를 `FOLIO_PG_BIN`에 넣는다.
2. pgTAP을 넣는다. SQL만으로 된 확장이라 파일 복사로 된다:
   `node_modules/@electric-sql/pglite-pgtap/dist/pgtap.tar.gz`를 풀고 `share/postgresql/extension/pgtap*`를 PostgreSQL의 `share/extension`으로 복사한다.
3. 시험 클러스터를 띄운다: `node messenger/folio/scripts/dev-pg.mjs start` (127.0.0.1:55432, 시험 전용 trust)
4. DB 테스트: `node scripts/db-test.mjs --native`
5. 서버 시험: `FOLIO_TEST_PG_URL=postgres://folio_admin@127.0.0.1:55432/postgres npx vitest run --config messenger/vitest.config.ts folio`
   - `FOLIO_POSTGREST_BIN`(postgrest.exe)도 주면 실제 PostgREST로 확인한다. PostgREST는 PostgreSQL `bin`의 `libpq.dll`이 필요해서 `FOLIO_PG_BIN`을 PATH 앞에 둔다.

환경 변수가 없으면 이 시험들은 건너뛴다.
