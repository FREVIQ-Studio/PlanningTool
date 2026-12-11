// Phase 0 spike probe (throwaway). Runs as plain node AND as a Node SEA exe.
// Usage: probe <sqlite|age|all|serve|outbound> [workdir]
// Prints one JSON object per check; exit code 0 only if every check passed.
import { DatabaseSync, backup } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import * as age from 'age-encryption';

const [, , mode = 'all', workArg] = process.argv;
const workdir = workArg ?? fs.mkdtempSync(path.join(os.tmpdir(), 'folio-p0-'));
fs.mkdirSync(workdir, { recursive: true });

let sea = false;
try { sea = (await import('node:sea')).isSea(); } catch { /* not available */ }

const results = [];
function record(name, ok, detail = {}) {
  const r = { check: name, ok, ...detail };
  results.push(r);
  console.log(JSON.stringify(r));
}
async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, detail ?? {});
  } catch (e) {
    record(name, false, { error: String(e?.stack ?? e) });
  }
}

function sqliteChecks() {
  return (async () => {
    const dbPath = path.join(workdir, 'messenger.db');
    for (const f of [dbPath, dbPath + '-wal', dbPath + '-shm']) fs.rmSync(f, { force: true });
    const db = new DatabaseSync(dbPath);

    await check('sqlite.version', () => {
      const v = db.prepare('select sqlite_version() as v').get().v;
      return { sqlite: v, node: process.version, sea };
    });

    await check('sqlite.wal', () => {
      const m = db.prepare('pragma journal_mode=wal').get().journal_mode;
      if (m !== 'wal') throw new Error('journal_mode=' + m);
      db.exec('pragma synchronous=normal');
      return { journal_mode: m };
    });

    await check('sqlite.fts5_trigram_and_unicode61', () => {
      db.exec(`
        create table messages(id integer primary key, body text not null);
        create virtual table msg_tri using fts5(body, content='messages', content_rowid='id', tokenize='trigram');
        create virtual table msg_uni using fts5(body, content='messages', content_rowid='id', tokenize='unicode61');
      `);
      const ins = db.prepare('insert into messages(id, body) values(?, ?)');
      const it = db.prepare('insert into msg_tri(rowid, body) values(?, ?)');
      const iu = db.prepare('insert into msg_uni(rowid, body) values(?, ?)');
      const rows = [
        [1, '오늘 빌드 배포 완료했습니다'],
        [2, 'Release build 0.5.6 is out'],
        [3, '디자인 문서 검토 부탁드려요'],
      ];
      db.exec('begin');
      for (const [id, b] of rows) { ins.run(id, b); it.run(id, b); iu.run(id, b); }
      db.exec('commit');
      const tri = db.prepare(`select rowid from msg_tri where msg_tri match ?`).all('"배포 완"').map(r => r.rowid);
      const triEn = db.prepare(`select rowid from msg_tri where msg_tri match ?`).all('"leas"').map(r => r.rowid);
      const uni = db.prepare(`select rowid from msg_uni where msg_uni match ?`).all('검토').map(r => r.rowid);
      if (tri.join() !== '1' || triEn.join() !== '2' || uni.join() !== '3') {
        throw new Error(`unexpected hits tri=${tri} triEn=${triEn} uni=${uni}`);
      }
      db.exec(`insert into msg_tri(msg_tri) values('integrity-check')`);
      db.exec(`insert into msg_uni(msg_uni) values('integrity-check')`);
      const ic = db.prepare('pragma integrity_check').get().integrity_check;
      if (ic !== 'ok') throw new Error('integrity_check=' + ic);
      return { trigram: tri, trigramEn: triEn, unicode61: uni, integrity: ic };
    });

    await check('sqlite.online_backup', async () => {
      const dst = path.join(workdir, 'snapshot.db');
      fs.rmSync(dst, { force: true });
      // write while WAL has uncheckpointed frames, then back up
      db.prepare('insert into messages(id, body) values(?, ?)').run(4, 'wal frame before backup');
      const pages = await backup(db, dst);
      const snap = new DatabaseSync(dst, { readOnly: true });
      const n = snap.prepare('select count(*) as n from messages').get().n;
      const ic = snap.prepare('pragma integrity_check').get().integrity_check;
      snap.close();
      if (n !== 4 || ic !== 'ok') throw new Error(`snapshot rows=${n} integrity=${ic}`);
      return { pages, rows: n, integrity: ic, bytes: fs.statSync(dst).size };
    });

    await check('sqlite.wal_checkpoint', () => {
      const r = db.prepare('pragma wal_checkpoint(truncate)').get();
      return r;
    });
    db.close();
  })();
}

function ageChecks() {
  return (async () => {
    await check('age.x25519_roundtrip', async () => {
      const identity = await age.generateIdentity();
      const recipient = await age.identityToRecipient(identity);
      const plain = crypto.randomBytes(256 * 1024);
      const e = new age.Encrypter();
      e.addRecipient(recipient);
      const ct = await e.encrypt(plain);
      const d = new age.Decrypter();
      d.addIdentity(identity);
      const back = await d.decrypt(ct);
      if (!Buffer.from(back).equals(plain)) throw new Error('roundtrip mismatch');
      fs.writeFileSync(path.join(workdir, 'sample.bin.age'), ct);
      return { recipientPrefix: recipient.slice(0, 5), plainBytes: plain.length, ctBytes: ct.length };
    });

    await check('age.passphrase_locked_private_key', async () => {
      // recovery-key.age: the X25519 identity encrypted with the owner's passphrase (scrypt)
      const identity = await age.generateIdentity();
      const recipient = await age.identityToRecipient(identity);
      const lock = new age.Encrypter();
      lock.setPassphrase('correct horse battery staple');
      lock.setScryptWorkFactor(18); // age default; ~1s
      const t0 = Date.now();
      const locked = await lock.encrypt(identity);
      const lockMs = Date.now() - t0;
      fs.writeFileSync(path.join(workdir, 'recovery-key.age'), age.armor.encode(locked));

      // backup encrypted with the public key only
      const e = new age.Encrypter();
      e.addRecipient(recipient);
      const ct = await e.encrypt('db snapshot bytes');

      // restore: unlock identity with passphrase, then decrypt
      const unlock = new age.Decrypter();
      unlock.addPassphrase('correct horse battery staple');
      const armored = fs.readFileSync(path.join(workdir, 'recovery-key.age'), 'utf8');
      const id2 = await unlock.decrypt(age.armor.decode(armored), 'text');
      const d = new age.Decrypter();
      d.addIdentity(id2);
      const out = await d.decrypt(ct, 'text');
      if (out !== 'db snapshot bytes') throw new Error('mismatch');

      let wrongRejected = false;
      try {
        const bad = new age.Decrypter();
        bad.addPassphrase('wrong');
        await bad.decrypt(locked);
      } catch { wrongRejected = true; }
      if (!wrongRejected) throw new Error('wrong passphrase accepted');
      return { scryptLogN: 18, lockMs, wrongPassphraseRejected: wrongRejected };
    });

    await check('age.streaming_25mb', async () => {
      // streaming API: encrypt a 25 MB file without holding the ciphertext twice
      const identity = await age.generateIdentity();
      const recipient = await age.identityToRecipient(identity);
      const src = path.join(workdir, 'big.bin');
      const buf = crypto.randomBytes(25 * 1024 * 1024);
      fs.writeFileSync(src, buf);
      const h0 = crypto.createHash('sha256').update(buf).digest('hex');
      const { Readable, Writable } = await import('node:stream');
      const e = new age.Encrypter();
      e.addRecipient(recipient);
      const t0 = Date.now();
      const encStream = await e.encrypt(Readable.toWeb(fs.createReadStream(src)));
      const dst = path.join(workdir, 'big.bin.age');
      await encStream.pipeTo(Writable.toWeb(fs.createWriteStream(dst)));
      const encMs = Date.now() - t0;
      const d = new age.Decrypter();
      d.addIdentity(identity);
      const decStream = await d.decrypt(Readable.toWeb(fs.createReadStream(dst)));
      const h = crypto.createHash('sha256');
      for await (const chunk of decStream) h.update(chunk);
      const h1 = h.digest('hex');
      if (h0 !== h1) throw new Error('hash mismatch');
      fs.rmSync(src); fs.rmSync(dst);
      return { bytes: buf.length, encMs };
    });
  })();
}

// Outbound connection probe: used inside the service to test the firewall block.
async function tryConnect(host, port, timeoutMs = 4000) {
  return new Promise(resolve => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(); resolve('timeout'); }, timeoutMs);
    s.on('connect', () => { clearTimeout(t); s.destroy(); resolve('connected'); });
    s.on('error', e => { clearTimeout(t); resolve('error:' + e.code); });
  });
}

async function outboundChecks() {
  const targets = (process.env.PROBE_TARGETS ?? '1.1.1.1:443,8.8.8.8:53').split(',');
  const out = {};
  for (const t of targets) {
    const [h, p] = t.split(':');
    out[t] = await tryConnect(h, Number(p));
  }
  record('outbound', true, { targets: out });
}

function whoami() {
  try { return execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).trim(); }
  catch (e) { return 'whoami failed: ' + e.message; }
}

async function serve() {
  // Long-running mode for the service test: listen on 127.0.0.1, log identity,
  // run the checks into the work dir, and probe outbound periodically.
  const port = Number(process.env.PROBE_PORT ?? 18787);
  const logFile = path.join(workdir, 'serve.log');
  const log = o => fs.appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ...o }) + '\n');
  log({ event: 'start', whoami: whoami(), sea, node: process.version, execPath: process.execPath, ppid: process.ppid });
  // Mitigation for wrapper death: WinSW does not kill its child when the wrapper itself
  // is killed, so the child watches its parent and exits when it is gone.
  if (process.env.PROBE_WATCH_PARENT === '1') {
    const parent = process.ppid;
    setInterval(() => {
      try { process.kill(parent, 0); } catch { log({ event: 'parent_gone', parent }); process.exit(3); }
    }, 1000).unref();
  }
  await sqliteChecks();
  await ageChecks();
  log({ event: 'checks', results: results.splice(0) });
  // Folder isolation: try to write where this service account must not be able to.
  for (const dir of (process.env.PROBE_FORBIDDEN_DIRS ?? '').split(';').filter(Boolean)) {
    let r;
    try { fs.writeFileSync(path.join(dir, `probe-${process.pid}.txt`), 'x'); r = 'WROTE'; } catch (e) { r = 'denied:' + e.code; }
    let rd;
    try { fs.readdirSync(dir); rd = 'LISTED'; } catch (e) { rd = 'denied:' + e.code; }
    log({ event: 'forbidden_dir', dir, write: r, list: rd });
  }
  http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ pid: process.pid, ok: true }));
  }).listen(port, '127.0.0.1', () => log({ event: 'listening', port }));
  const probe = async () => {
    const targets = (process.env.PROBE_TARGETS ?? '1.1.1.1:443').split(',');
    const out = {};
    // timeout short so blocked results show up within one interval
    for (const t of targets) { const [h, p] = t.split(':'); out[t] = await tryConnect(h, Number(p), 3000); }
    log({ event: 'outbound', targets: out });
  };
  await probe();
  setInterval(probe, Number(process.env.PROBE_INTERVAL_MS ?? 5000));
  const stop = sig => { log({ event: 'signal', sig }); process.exit(0); };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

if (mode === 'serve') {
  await serve();
} else {
  if (mode === 'sqlite' || mode === 'all') await sqliteChecks();
  if (mode === 'age' || mode === 'all') await ageChecks();
  if (mode === 'outbound') await outboundChecks();
  const ok = results.every(r => r.ok);
  console.log(JSON.stringify({ summary: ok ? 'PASS' : 'FAIL', sea, node: process.version, workdir, passed: results.filter(r => r.ok).length, total: results.length }));
  process.exit(ok ? 0 : 1);
}
