// 파일 (설계 6.5, 11.4): 위장 형식, 이중 확장자, RLO, 크기, 해시 불일치, 첨부 규칙, 내려받기 머리, 차단 파일 미보관, 요청 ID 중복.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestServer, U } from './helpers';

let s: TestServer;
let ed: string;
let vw: string;
let pub: number;

// 1×1 PNG
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const PE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 0)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function storeFiles(): string[] {
  const root = s.ctx.config.paths.files;
  const out: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(join(d, e.name)) : out.push(e.name));
  };
  walk(root);
  return out;
}
function tmpFiles(): string[] {
  const d = s.ctx.config.paths.tmp;
  return existsSync(d) ? readdirSync(d) : [];
}

beforeAll(async () => {
  s = await TestServer.start();
  ed = (await s.login(U.editor)).token;
  vw = (await s.login(U.viewer)).token;
  pub = (await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '파일', member_ids: [U.viewer] } })).body.channel.id;
});
afterAll(async () => {
  await s.stop();
});

describe('upload checks', () => {
  it('accepts a PNG and reports its size', async () => {
    const r = await s.upload(ed, PNG, '그림.png', 'image/png');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.file).toMatchObject({ name: '그림.png', size: PNG.length, width: 1, height: 1 });
    expect(r.body.duplicate).toBe(false);
  });

  it('rejects an executable disguised as an image and keeps nothing', async () => {
    const before = storeFiles().length;
    const r = await s.upload(ed, PE, 'photo.png', 'image/png');
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('file_type_blocked');
    expect(storeFiles().length).toBe(before);
    expect(tmpFiles()).toEqual([]);
    const audit = s.ctx.db.get<{ n: number }>("select count(*) as n from audit_log where action = 'file.blocked'");
    expect(audit!.n).toBeGreaterThan(0);
  });

  it('rejects content that does not match the declared image type', async () => {
    const r = await s.upload(ed, Buffer.from('%PDF-1.4 hello'), 'x.png', 'image/png');
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('file_type_mismatch');
  });

  it.each(['setup.exe', 'report.pdf.exe', 'run.bat', 'a.ps1', 'x.exe.txt', 'invoice‮txt.exe', 'doc.scr', 'm.msi'])('blocks %s', async (name) => {
    const r = await s.upload(ed, Buffer.from('plain'), name, 'application/octet-stream');
    expect(r.status, name).toBe(422);
    expect(r.body.details.reason).toBe('file_type_blocked');
  });

  it('strips RLO and control characters from the stored name', async () => {
    const r = await s.upload(ed, Buffer.from('note'), 'abc‮dcb.txt', 'text/plain');
    expect(r.status).toBe(200);
    expect(r.body.file.name).not.toMatch(/[‪-‮⁦-⁩]/);
  });

  it('rejects a hash mismatch and keeps nothing', async () => {
    const data = Buffer.from('content');
    const r = await s.upload(ed, data, 'a.txt', 'text/plain', { sha: sha(Buffer.from('other')) });
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('file_hash_mismatch');
    expect(tmpFiles()).toEqual([]);
  });

  it('rejects a declared size over 25MB before reading the body', async () => {
    const data = Buffer.alloc(25 * 1024 * 1024 + 1, 1);
    const r = await s.upload(ed, data, 'big.bin', 'application/octet-stream');
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('file_too_large');
  });

  it('returns the same file for a repeated request id and refuses reuse with other content', async () => {
    const rid = randomUUID();
    const data = Buffer.from('same');
    const a = await s.upload(ed, data, 's.txt', 'text/plain', { requestId: rid });
    const b = await s.upload(ed, data, 's.txt', 'text/plain', { requestId: rid });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.duplicate).toBe(true);
    expect(b.body.file.id).toBe(a.body.file.id);
    const c = await s.upload(ed, Buffer.from('diff'), 's.txt', 'text/plain', { requestId: rid });
    expect(c.status).toBe(409);
    expect(c.body.details.reason).toBe('request_id_reused');
  });

  it('stores identical content once', async () => {
    const data = Buffer.from('dedupe-me');
    const before = storeFiles().length;
    await s.upload(ed, data, '1.txt', 'text/plain');
    await s.upload(vw, data, '2.txt', 'text/plain');
    expect(storeFiles().length).toBe(before + 1);
  });
});

describe('attach and download', () => {
  it('attaches once, then members can download with safe headers', async () => {
    const up = await s.upload(ed, Buffer.from('hello world'), '보고서 (1).txt', 'text/plain');
    const fid = up.body.file.id as string;
    // 붙기 전에는 올린 사람만
    expect((await s.call('fileGet', { token: vw, params: { file_id: fid } })).status).toBe(404);
    const m = await s.call('messageSend', { token: ed, params: { channel_id: pub }, body: { body: '첨부', file_ids: [fid] } });
    expect(m.status).toBe(200);
    expect(m.body.message.files.map((f: { id: string }) => f.id)).toEqual([fid]);
    const again = await s.call('messageSend', { token: ed, params: { channel_id: pub }, body: { body: '다시', file_ids: [fid] } });
    expect(again.body.details.reason).toBe('file_not_attachable');
    const g = await s.call('fileGet', { token: vw, params: { file_id: fid } });
    expect(g.status).toBe(200);
    expect(g.raw.toString()).toBe('hello world');
    expect(g.headers['content-disposition']).toMatch(/^attachment; filename="file"; filename\*=UTF-8''/);
    expect(g.headers['content-disposition']).toContain('%EB%B3%B4%EA%B3%A0%EC%84%9C%20%281%29.txt');
    expect(g.headers['x-content-type-options']).toBe('nosniff');
    expect(g.headers['content-security-policy']).toContain('sandbox');
  });

  it('marks a file blocked when its content disappears from disk', async () => {
    const data = Buffer.from('vanish');
    const up = await s.upload(ed, data, 'v.txt', 'text/plain');
    const fid = up.body.file.id as string;
    const h = sha(data);
    rmSync(join(s.ctx.config.paths.files, h.slice(0, 2), h.slice(2, 4), h));
    const g = await s.call('fileGet', { token: ed, params: { file_id: fid } });
    expect(g.status).toBe(404);
    expect(g.body.details.blocked).toBe(true);
    const meta = await s.call('fileMeta', { token: ed, params: { file_id: fid } });
    expect(meta.body.file.status).toBe('blocked');
  });
});
