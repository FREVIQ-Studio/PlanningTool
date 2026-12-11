// FolioServer DB 연결(folio_server 역할). 설계 4.2~4.4
// - 서버 일(로그인, 세션)은 folio_server 권한 그대로 한다(auth 스키마 주인).
// - 사용자 대신 하는 일(첨부, 서버 기능)은 asUser로: 트랜잭션 안에서 역할을 authenticated로 바꾸고
//   PostgREST와 같은 request.jwt.claims를 넣는다. 그러면 DB의 RLS·정책이 그대로 적용된다.
import pg from 'pg';

export type Tx = pg.PoolClient;

export class Db {
  readonly pool: pg.Pool;
  constructor(url: string, max = 10) {
    this.pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000, application_name: 'folio-server' });
    this.pool.on('error', () => { /* 끊긴 유휴 연결: 다음 요청이 새로 맺는다 */ });
  }

  query<R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<pg.QueryResult<R>> {
    return this.pool.query<R>(sql, params);
  }

  /** folio_server 권한 트랜잭션 */
  async tx<T>(fn: (c: Tx) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      const out = await fn(c);
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  /** 사용자 권한 트랜잭션(role=authenticated, RLS 적용). claims는 PostgREST와 같은 모양 */
  asUser<T>(claims: Record<string, unknown>, fn: (c: Tx) => Promise<T>, role: 'authenticated' | 'service_role' = 'authenticated'): Promise<T> {
    return this.tx(async (c) => {
      await c.query(`select set_config('request.jwt.claims', $1, true), set_config('role', $2, true)`, [JSON.stringify({ ...claims, role }), role]);
      return fn(c);
    });
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
