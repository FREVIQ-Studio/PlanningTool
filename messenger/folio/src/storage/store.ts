// 첨부 저장(설계 4.3). 파일은 <storage_dir>/<버킷>/<경로>, 메타는 storage.objects 행.
// 권한은 DB가 판단한다: 사용자 트랜잭션(role authenticated + claims)에서 행을 넣고·읽고·지운다. Storage 정책이 그대로 적용된다.
// 올리기 순서: 임시 파일에 쓰고 flush → 행 insert(RLS) → 최종 이름으로 바꾸기 → 커밋. 커밋이 실패하면 최종 파일을 지운다.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import type { Readable } from 'node:stream';
import type { Db } from '../db/pool';
import { checkObjectName, filePath } from './paths';
import type { LogSink } from '../http/server';

export class StorageError extends Error {
  constructor(readonly status: number, readonly error: string, message: string, readonly code?: string) {
    super(message);
  }
  body() {
    return { statusCode: String(this.status), ...(this.code ? { code: this.code } : {}), error: this.error, message: this.message };
  }
}

export const SE = {
  notFound: () => new StorageError(404, 'not_found', 'Object not found', 'NoSuchKey'),
  bucketNotFound: () => new StorageError(404, 'Bucket not found', 'Bucket not found', 'NoSuchBucket'),
  duplicate: () => new StorageError(409, 'Duplicate', 'The resource already exists', 'Duplicate'),
  rls: () => new StorageError(403, 'Unauthorized', 'new row violates row-level security policy', 'Unauthorized'),
  tooLarge: () => new StorageError(413, 'Payload too large', 'The object exceeded the maximum allowed size', 'EntityTooLarge'),
  badMime: (m: string) => new StorageError(415, 'invalid_mime_type', `mime type ${m} is not supported`, 'InvalidMimeType'),
  invalidKey: () => new StorageError(400, 'Invalid Input', 'Invalid key', 'InvalidKey'),
};

export interface Bucket {
  id: string;
  file_size_limit: number | null;
  allowed_mime_types: string[] | null;
}

export type Claims = Record<string, unknown> & { sub: string };

const TMP = '.tmp';
const QUARANTINE = '.quarantine';
const STALE_MS = 60 * 60_000;

/** 저장 폴더 안에 심볼릭 링크·junction이 있으면 시작하지 않는다 */
export async function assertNoReparsePoints(root: string): Promise<void> {
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const st = await lstat(p);
      if (st.isSymbolicLink()) throw new Error(`저장 폴더 안에 링크가 있습니다: ${relative(root, p)}`);
      if (st.isDirectory()) await walk(p);
    }
  };
  const st = await lstat(root);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('저장 폴더가 일반 폴더가 아닙니다.');
  await walk(root);
}

export class Store {
  private readonly buckets = new Map<string, { at: number; b: Bucket | null }>();
  constructor(private readonly db: Db, readonly root: string, private readonly log: LogSink) {}

  async init(): Promise<void> {
    await mkdir(join(this.root, TMP), { recursive: true });
    await mkdir(join(this.root, QUARANTINE), { recursive: true });
    await assertNoReparsePoints(this.root);
  }

  async bucket(id: string): Promise<Bucket> {
    const hit = this.buckets.get(id);
    if (hit && Date.now() - hit.at < 60_000) {
      if (!hit.b) throw SE.bucketNotFound();
      return hit.b;
    }
    const r = await this.db.asUser({}, (c) => c.query<Bucket>(`select id, file_size_limit, allowed_mime_types from storage.buckets where id = $1`, [id]), 'service_role');
    const b = r.rows[0] ? { ...r.rows[0], file_size_limit: r.rows[0].file_size_limit === null ? null : Number(r.rows[0].file_size_limit) } : null;
    this.buckets.set(id, { at: Date.now(), b });
    if (!b) throw SE.bucketNotFound();
    return b;
  }

  /** 받은 바이트를 검사하고 원자적으로 저장한다 */
  async put(claims: Claims, bucketId: string, name: string, bytes: Buffer, mime: string, cacheControl: string): Promise<{ id: string; key: string }> {
    const b = await this.bucket(bucketId);
    if (b.file_size_limit !== null && bytes.length > b.file_size_limit) throw SE.tooLarge();
    if (b.allowed_mime_types && b.allowed_mime_types.length && !b.allowed_mime_types.includes(mime)) throw SE.badMime(mime);
    const final = filePath(this.root, bucketId, name);
    const tmp = join(this.root, TMP, `${randomUUID()}.part`);
    const fh = await open(tmp, 'wx');
    try {
      await fh.writeFile(bytes);
      await fh.sync();
    } finally {
      await fh.close();
    }
    const md5 = createHash('md5').update(bytes).digest('hex');
    const now = new Date().toISOString();
    const metadata = { eTag: `"${md5}"`, size: bytes.length, mimetype: mime, cacheControl, lastModified: now, contentLength: bytes.length, httpStatusCode: 200 };
    let moved = false;
    try {
      const id = await this.db.asUser(claims, async (c) => {
        let row;
        try {
          await c.query('savepoint put');
          row = await c.query<{ id: string }>(
            `insert into storage.objects (bucket_id, name, owner, owner_id, metadata) values ($1, $2, $3::uuid, $3::text, $4::jsonb) returning id`,
            [bucketId, name, claims.sub, JSON.stringify(metadata)],
          );
        } catch (e) {
          await c.query('rollback to savepoint put');
          const code = (e as { code?: string }).code;
          if (code === '23505') {
            // 행이 이미 있다. 사용자에게 보이는 행이면 중복, 아니면 정책 거부와 같다
            throw SE.duplicate();
          }
          if (code === '42501') throw SE.rls();
          throw e;
        }
        await mkdir(dirname(final), { recursive: true });
        await rename(tmp, final);
        moved = true;
        return row.rows[0]!.id;
      });
      return { id, key: `${bucketId}/${name}` };
    } catch (e) {
      if (moved) await unlink(final).catch(() => {});
      else await unlink(tmp).catch(() => {});
      throw e;
    }
  }

  /** 보이는 행이 있을 때만 파일을 연다 */
  async get(claims: Claims, bucketId: string, name: string): Promise<{ stream: Readable; size: number; mime: string; etag?: string; cacheControl?: string }> {
    await this.bucket(bucketId);
    const r = await this.db.asUser(claims, (c) =>
      c.query<{ metadata: Record<string, unknown> | null }>(`select metadata from storage.objects where bucket_id = $1 and name = $2`, [bucketId, name]));
    const row = r.rows[0];
    if (!row) throw SE.notFound();
    const full = filePath(this.root, bucketId, name);
    let size: number;
    try {
      size = (await stat(full)).size;
    } catch {
      this.log.warn('storage.file_missing', { bucket: bucketId });
      throw SE.notFound();
    }
    const m = row.metadata ?? {};
    return {
      stream: createReadStream(full),
      size,
      mime: typeof m.mimetype === 'string' ? m.mimetype : 'application/octet-stream',
      etag: typeof m.eTag === 'string' ? m.eTag : undefined,
      cacheControl: typeof m.cacheControl === 'string' ? m.cacheControl : undefined,
    };
  }

  /** 지워진 행만 파일을 지운다. 파일 삭제 실패는 맞추기 작업이 처리한다 */
  async remove(claims: Claims, bucketId: string, prefixes: unknown): Promise<Record<string, unknown>[]> {
    await this.bucket(bucketId);
    if (!Array.isArray(prefixes) || prefixes.length === 0 || prefixes.length > 1000) throw SE.invalidKey();
    const names = prefixes.map(checkObjectName);
    if (names.some((n) => n === null)) throw SE.invalidKey();
    const rows = await this.db.asUser(claims, async (c) => {
      await c.query(`select set_config('storage.allow_delete_query', 'true', true)`);
      return (await c.query<Record<string, unknown> & { name: string }>(
        `delete from storage.objects where bucket_id = $1 and name = any($2::text[])
         returning id, bucket_id, name, owner, owner_id, metadata, created_at, updated_at, last_accessed_at`,
        [bucketId, names],
      )).rows;
    });
    for (const row of rows) {
      await unlink(filePath(this.root, bucketId, row.name)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') this.log.warn('storage.unlink_failed', { bucket: bucketId, err: e.code ?? 'unknown' });
      });
    }
    return rows;
  }

  /**
   * 맞추기: 행 없는 파일(1시간 지난 것)은 격리 폴더로, 파일 없는 행은 경고. 오래된 임시 파일은 지운다.
   * 행은 service_role로 읽는다(RLS 우회 역할).
   */
  async reconcile(): Promise<{ quarantined: number; missing: number }> {
    const now = Date.now();
    for (const f of await readdir(join(this.root, TMP)).catch(() => [] as string[])) {
      const p = join(this.root, TMP, f);
      const st = await stat(p).catch(() => null);
      if (st && now - st.mtimeMs > STALE_MS) await rm(p, { force: true });
    }
    const r = await this.db.asUser({}, (c) => c.query<{ bucket_id: string; name: string }>(`select bucket_id, name from storage.objects`), 'service_role');
    const known = new Set(r.rows.map((x) => `${x.bucket_id}/${x.name}`));
    const seen = new Set<string>();
    let quarantined = 0;
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          await walk(p);
          continue;
        }
        const key = relative(this.root, p).split(sep).join('/');
        if (known.has(key)) {
          seen.add(key);
          continue;
        }
        const st = await stat(p).catch(() => null);
        if (!st || now - st.mtimeMs <= STALE_MS) continue;
        const dest = join(this.root, QUARANTINE, new Date(now).toISOString().slice(0, 10), ...key.split('/'));
        await mkdir(dirname(dest), { recursive: true });
        await rename(p, dest).catch(() => {});
        quarantined++;
      }
    };
    for (const e of await readdir(this.root, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== TMP && e.name !== QUARANTINE) await walk(join(this.root, e.name));
    }
    const missing = [...known].filter((k) => !seen.has(k)).length;
    if (quarantined || missing) this.log.warn('storage.reconcile', { quarantined, missing });
    return { quarantined, missing };
  }
}
