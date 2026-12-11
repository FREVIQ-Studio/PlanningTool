// 개발·시험용 Windows PostgreSQL 클러스터(Folio 서버 설계 7장). 운영 설치는 설치기가 따로 한다(scram 비밀번호).
//   FOLIO_PG_BIN=<PostgreSQL bin 폴더> node messenger/folio/scripts/dev-pg.mjs start|stop|status|url
// 데이터: %TEMP%/folio-dev-pg (FOLIO_PG_DATA로 바꿀 수 있다), 포트 55432(FOLIO_PG_PORT), 127.0.0.1에서만 듣는다.
// 시험 전용이라 127.0.0.1 접속은 trust다. 슈퍼유저 이름은 folio_admin.
import { spawnSync } from 'node:child_process';
import { existsSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bin = process.env.FOLIO_PG_BIN;
const data = process.env.FOLIO_PG_DATA ?? join(tmpdir(), 'folio-dev-pg');
const port = process.env.FOLIO_PG_PORT ?? '55432';
const exe = (name) => join(bin, process.platform === 'win32' ? `${name}.exe` : name);
const run = (name, args, opts = {}) => {
  const r = spawnSync(exe(name), args, { encoding: 'utf8', ...opts });
  if (r.status !== 0 && !opts.allowFail) {
    console.error(`${name} 실패 (${r.status}): ${(r.stderr || r.stdout || '').trim().slice(0, 500)}`);
    process.exit(1);
  }
  return r;
};
export const url = `postgres://folio_admin@127.0.0.1:${port}/postgres`;

const cmd = process.argv[2] ?? 'status';
if (cmd === 'url') { console.log(url); process.exit(0); }
if (!bin || !existsSync(exe('pg_ctl'))) { console.error('FOLIO_PG_BIN에 PostgreSQL bin 폴더를 넣으세요.'); process.exit(2); }

if (cmd === 'start') {
  if (!existsSync(join(data, 'PG_VERSION'))) {
    run('initdb', ['-D', data, '-U', 'folio_admin', '-E', 'UTF8', '--locale=C', '--auth-local=trust', '--auth-host=trust']);
    appendFileSync(join(data, 'postgresql.conf'), `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nmax_connections = 50\nfsync = off\n`);
  }
  const st = run('pg_ctl', ['-D', data, 'status'], { allowFail: true });
  if (st.status !== 0) run('pg_ctl', ['-D', data, '-l', join(data, 'server.log'), '-w', 'start'], { stdio: 'ignore' });
  console.log(url);
} else if (cmd === 'stop') {
  run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'], { allowFail: true });
  console.log('멈춤');
} else {
  const st = run('pg_ctl', ['-D', data, 'status'], { allowFail: true });
  console.log(st.status === 0 ? `실행 중: ${url}` : '멈춤');
}
