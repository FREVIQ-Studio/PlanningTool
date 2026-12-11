// 서버 업데이트 리허설(선택 시험): 실제 배포물의 두 실행 파일로 옛 버전 → 새 버전 업데이트와 되돌리기를 해 본다.
// FM_OLD_EXE=<옛 folio-messenger.exe> FM_NEW_EXE=<새 folio-messenger.exe> 가 있을 때만 돈다.
//   npx vitest run --config messenger/vitest.config.ts release.rehearsal
// 하는 일 (messenger.bat update·rollback이 하는 DB 순서와 같다)
//  1. 옛 서버로 데이터를 만든다(공개 채널·메시지·DM). 2. 멈추고 DB 사본을 뜬다.
//  3. 새 서버로 같은 데이터 폴더를 시작한다(스키마 마이그레이션). 데이터가 그대로인지, 새 기능이 되는지 본다.
//  4. 새 서버에서 메시지를 하나 더 쓰고 rollback-info로 사라질 메시지 수를 본다.
//  5. 사본으로 DB를 되돌리고 옛 서버를 다시 시작해 처음 데이터가 그대로인지 본다.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { AUD, PROXY_SECRET, TestServer, U, sleep } from './helpers';

const OLD = process.env.FM_OLD_EXE;
const NEW = process.env.FM_NEW_EXE;
const PORT = 18891;

function exe(bin: string, args: string[]) {
  const r = spawnSync(bin, args, { encoding: 'utf8' });
  const line = (r.stdout || '').trim().split('\n').pop() || '{}';
  return { code: r.status, out: JSON.parse(line) as Record<string, any> };
}

/** 실제 실행 파일을 띄우는 서버. 시험 도구(TestServer)의 표 서명·호출을 그대로 쓴다 */
class ExeServer extends TestServer {
  proc: ChildProcess | null = null;
  bin = '';
  async boot(dir?: string): Promise<void> {
    this.dir = dir ?? this.dir;
    writeFileSync(join(this.dir, 'proxy-secret'), PROXY_SECRET);
    writeFileSync(join(this.dir, 'config.json'), JSON.stringify({
      listen: { host: '127.0.0.1', port: PORT },
      data_dir: join(this.dir, 'data'),
      aud: AUD,
      ticket_public_keys: [{ kid: this.signer.kid, key: this.signer.pubRaw }],
      proxy_secret_file: join(this.dir, 'proxy-secret'),
      hourly_snapshot: false,
      log_console: false,
      limits: { disk_min_free_upload_bytes: 0, disk_min_free_write_bytes: 0 },
    }));
    this.proc = spawn(this.bin, ['serve', '--config', join(this.dir, 'config.json')], { stdio: 'ignore' });
    for (let i = 0; i < 100; i++) {
      try { if ((await this.raw('GET', '/v1/meta')).status === 200) return; } catch { /* 아직 */ }
      await sleep(100);
    }
    throw new Error(`${this.bin} 가 시작하지 않았습니다`);
  }
  get port(): number { return PORT; }
  async halt(): Promise<void> {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    const gone = new Promise((r) => p.once('exit', r));
    p.kill();
    await gone;
    await sleep(300);
  }
  async stop(): Promise<void> { await this.halt(); }
  config() { return join(this.dir, 'config.json'); }
  db() { return join(this.dir, 'data', 'db', 'messenger.db'); }
  async run(bin: string) { this.bin = bin; await this.boot(this.dir); }
}

describe.skipIf(!OLD || !NEW)('서버 업데이트 리허설(실제 실행 파일)', () => {
  const s = new ExeServer();
  s.dir = mkdtempSync(join(tmpdir(), 'fm-rehearsal-'));
  afterAll(async () => { await s.halt(); rmSync(s.dir, { recursive: true, force: true }); });

  it('옛 → 새 업데이트(스키마 마이그레이션)와 DB 사본으로 되돌리기', async () => {
    const oldV = exe(OLD!, ['version']).out;
    const newV = exe(NEW!, ['version']).out;
    expect(newV.schema).toBeGreaterThan(oldV.schema);

    // 1. 옛 서버로 데이터 만들기
    await s.run(OLD!);
    expect((await s.call('meta')).body.server_version).toBe(oldV.version);
    let tok = { admin: (await s.login(U.admin)).token, editor: (await s.login(U.editor)).token, editor2: (await s.login(U.editor2)).token };
    const cid = (await s.call('channelCreate', { token: tok.admin, body: { kind: 'public', name: '리허설-공지' } })).body.channel.id as number;
    for (const m of ['하나', '둘', '셋']) expect((await s.call('messageSend', { token: tok.admin, params: { channel_id: cid }, body: { body: m } })).status).toBe(200);
    const dm = (await s.call('dmOpen', { token: tok.admin, body: { user_ids: [U.editor] } })).body.channel.id as number;
    await s.call('messageSend', { token: tok.admin, params: { channel_id: dm }, body: { body: 'DM 안녕' } });
    const bodies = async (who: string, id: number) =>
      ((await s.call('messageList', { token: who, params: { channel_id: id }, query: { limit: '50' } })).body.messages as P.Message[]).map((m) => m.body);
    expect(await bodies(tok.admin, cid)).toEqual(['하나', '둘', '셋']);
    await s.halt();

    // 2. DB 사본(멈춘 상태의 파일 복사, update-apply와 같다)
    const snap = join(s.dir, 'snap');
    mkdirSync(snap);
    for (const suf of ['', '-wal', '-shm']) if (existsSync(s.db() + suf)) copyFileSync(s.db() + suf, join(snap, 'messenger.db' + suf));
    expect(existsSync(join(snap, 'messenger.db'))).toBe(true);

    // 3. 새 서버로 시작: 마이그레이션, 데이터 그대로, 새 기능
    await s.run(NEW!);
    expect((await s.call('meta')).body.server_version).toBe(newV.version);
    expect(exe(NEW!, ['migrate', '--config', s.config()]).out.schema_version).toBe(newV.schema);
    tok = { admin: (await s.login(U.admin)).token, editor: (await s.login(U.editor)).token, editor2: (await s.login(U.editor2)).token };
    expect(await bodies(tok.admin, cid)).toEqual(['하나', '둘', '셋']);
    expect(await bodies(tok.editor, dm)).toEqual(['DM 안녕']);
    // 이미 있던 공개 채널은 들어가지 않은 사람에게 초대로 보인다(마이그레이션 3)
    const sy = P.SyncResponse.parse((await s.call('sync', { token: tok.editor2 })).body);
    expect(sy.invites.map((c) => c.id)).toContain(cid);
    expect((await s.call('channelOrder', { token: tok.admin, body: { channel_ids: [dm, cid] } })).status).toBe(200);
    // 통화 경로가 있다(이 시험 설정에는 음성 서버가 없어 voice_disabled로 답한다. 옛 서버면 404)
    const cs = await s.call('callStart', { token: tok.admin, params: { channel_id: dm } });
    expect(cs.status, JSON.stringify(cs.body)).not.toBe(404);

    // 4. 업데이트 뒤 메시지 하나(되돌리면 사라진다)
    await s.call('messageSend', { token: tok.admin, params: { channel_id: cid }, body: { body: '업데이트 뒤' } });
    await s.halt();
    const info = exe(NEW!, ['rollback-info', '--config', s.config(), '--snapshot', join(snap, 'messenger.db')]).out;
    expect(info.schema_changed).toBe(true);
    expect(info.messages_since).toBeGreaterThanOrEqual(1);

    // 옛 실행 파일은 새 스키마 DB를 열지 않는다(그래서 되돌릴 때 DB도 사본으로 돌린다)
    expect(exe(OLD!, ['migrate', '--config', s.config()]).code).not.toBe(0);

    // 5. DB 되돌리기(WAL·SHM 지우고 사본 복사) → 옛 서버
    for (const suf of ['-wal', '-shm']) if (existsSync(s.db() + suf)) unlinkSync(s.db() + suf);
    for (const suf of ['', '-wal', '-shm']) if (existsSync(join(snap, 'messenger.db' + suf))) copyFileSync(join(snap, 'messenger.db' + suf), s.db() + suf);
    await s.run(OLD!);
    expect((await s.call('meta')).body.server_version).toBe(oldV.version);
    tok = { admin: (await s.login(U.admin)).token, editor: (await s.login(U.editor)).token, editor2: (await s.login(U.editor2)).token };
    expect(await bodies(tok.admin, cid)).toEqual(['하나', '둘', '셋']);
    expect(await bodies(tok.editor, dm)).toEqual(['DM 안녕']);
    await s.halt();
    expect(exe(OLD!, ['integrity', s.db()]).out.ok).toBe(true);
  }, 120_000);
});
