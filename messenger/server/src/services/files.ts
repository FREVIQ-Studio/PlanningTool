// 파일 (설계 6.5, 6.6, 11.4). 서버는 파일 내용을 해석하지 않는다: 앞부분 바이트로 형식만 확인하고,
// 이미지는 헤더에서 너비·높이만 읽는다(픽셀을 풀지 않는다). 저장은 files\ab\cd\<sha256>, 불변.
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statfsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { LIMITS } from '@folio/messenger-protocol';
import type { Actor, AppContext } from '../context';
import { E } from '../util/errors';
import { randomToken } from '../util/misc';
import { sanitizeFileName } from './text';

/** 실행·스크립트·바로 가기·디스크 이미지 등. 평문인 것이 많아 앞부분 바이트로 구별되지 않는다(설계 11.4) */
export const BLOCKED_EXT = new Set([
  'exe', 'msi', 'msp', 'mst', 'bat', 'cmd', 'com', 'cpl', 'scr', 'pif', 'lnk', 'url', 'scf', 'hta', 'js', 'jse', 'mjs', 'cjs',
  'vbs', 'vbe', 'wsf', 'wsh', 'ws', 'wsc', 'ps1', 'ps1xml', 'ps2', 'psc1', 'psd1', 'psm1', 'jar', 'reg', 'inf', 'dll', 'sys',
  'drv', 'ocx', 'msc', 'gadget', 'application', 'appx', 'appxbundle', 'msix', 'msixbundle', 'appref-ms', 'chm', 'hlp',
  'iso', 'img', 'vhd', 'vhdx', 'xll', 'library-ms', 'settingcontent-ms', 'diagcab', 'mde', 'ade', 'adp', 'ins', 'isp',
  'shs', 'shb', 'sct', 'jnlp', 'xbap', 'cab', 'ppkg', 'msh', 'msh1', 'msh2', 'mshxml', 'msh1xml', 'msh2xml',
]);

type Kind = 'png' | 'jpeg' | 'gif' | 'webp' | 'pdf' | 'zip';
const KIND_MIME: Record<Kind, string> = {
  png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', zip: 'application/zip',
};
/** 앞부분 바이트로 확인하는 확장자 → 형식 */
const EXT_KIND: Record<string, Kind> = {
  png: 'png', jpg: 'jpeg', jpeg: 'jpeg', jpe: 'jpeg', jfif: 'jpeg', gif: 'gif', webp: 'webp', pdf: 'pdf',
  zip: 'zip', docx: 'zip', xlsx: 'zip', pptx: 'zip', docm: 'zip', xlsm: 'zip', pptm: 'zip', odt: 'zip', ods: 'zip', odp: 'zip', '7z': 'zip',
};
/** 확인하지 않는 흔한 형식 → MIME(내려 줄 때 형식 이름. 항상 첨부로 내려 준다) */
const EXT_MIME: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', log: 'text/plain', xml: 'application/xml',
  html: 'text/html', htm: 'text/html', svg: 'image/svg+xml', psd: 'image/vnd.adobe.photoshop', fbx: 'application/octet-stream',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', doc: 'application/msword',
  xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint', hwp: 'application/x-hwp', rar: 'application/vnd.rar',
};
const DECLARED_MIME_KIND: Record<string, Kind> = {
  'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf', 'application/zip': 'zip',
};
const ZIP_FAMILY_MIME: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function extensions(name: string): string[] {
  const parts = name.toLowerCase().split('.');
  if (parts.length < 2) return [];
  return parts.slice(1).map((p) => p.trim()).filter(Boolean);
}

/** 이름 검사: 마지막 확장자와 그 앞 확장자(이중 확장자)를 모두 본다 */
export function checkName(raw: string): { name: string; ext: string | null } {
  const name = sanitizeFileName(raw);
  const exts = extensions(name);
  const last = exts[exts.length - 1] ?? null;
  const prev = exts.length >= 2 ? exts[exts.length - 2]! : null;
  if ((last && BLOCKED_EXT.has(last)) || (prev && BLOCKED_EXT.has(prev))) throw E.invalid('file_type_blocked', '실행 파일 형식은 올릴 수 없습니다.');
  return { name, ext: last };
}

export function sniff(head: Buffer): Kind | 'pe' | null {
  const b = head;
  if (b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a) return 'pe'; // MZ
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 6 && (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a')) return 'gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07)) return 'zip';
  if (b.length >= 6 && b.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return 'zip'; // 7z
  return null;
}

/** 이미지 헤더에서 너비·높이만 읽는다. 읽지 못하면 null */
export function imageSize(b: Buffer, kind: Kind): { w: number; h: number } | null {
  try {
    if (kind === 'png') {
      if (b.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
      return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    }
    if (kind === 'gif') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (kind === 'webp') {
      const chunk = b.subarray(12, 16).toString('latin1');
      if (chunk === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
      if (chunk === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (chunk === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      return null;
    }
    if (kind === 'jpeg') {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1]!;
        if (marker === 0xff) {
          i++;
          continue;
        }
        if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
          i += 2;
          continue;
        }
        const len = b.readUInt16BE(i + 2);
        if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

export interface Classified {
  content_type: string;
  width: number | null;
  height: number | null;
}

/** 형식 판정(설계 11.4). 선언(확장자·content-type)과 앞부분 바이트가 맞아야 한다 */
export function classify(head: Buffer, ext: string | null, declaredType: string): Classified {
  const got = sniff(head);
  if (got === 'pe') throw E.invalid('file_type_blocked', '실행 파일은 올릴 수 없습니다.');
  const extKind = ext ? EXT_KIND[ext] : undefined;
  const declKind = DECLARED_MIME_KIND[declaredType.split(';')[0]!.trim().toLowerCase()];
  for (const want of [extKind, declKind]) {
    if (want && want !== got) throw E.invalid('file_type_mismatch', '파일 내용이 선언한 형식과 다릅니다.');
  }
  if (got && got !== 'zip' && got !== 'pdf') {
    const size = imageSize(head, got);
    if (!size || size.w <= 0 || size.h <= 0) throw E.invalid('file_type_mismatch', '이미지 머리를 읽을 수 없습니다.');
    if (size.w > LIMITS.imageSideMax || size.h > LIMITS.imageSideMax) throw E.invalid('image_too_large', `이미지는 한 변 ${LIMITS.imageSideMax}px까지입니다.`);
    return { content_type: KIND_MIME[got], width: size.w, height: size.h };
  }
  if (got === 'zip') return { content_type: (ext && ZIP_FAMILY_MIME[ext]) || KIND_MIME.zip, width: null, height: null };
  if (got === 'pdf') return { content_type: KIND_MIME.pdf, width: null, height: null };
  return { content_type: (ext && EXT_MIME[ext]) || 'application/octet-stream', width: null, height: null };
}

export function storagePath(filesDir: string, sha: string): string {
  return join(filesDir, sha.slice(0, 2), sha.slice(2, 4), sha);
}

export type UsageLevel = 'ok' | 'caution' | 'limit' | 'critical';

export function filesBytes(ctx: AppContext): number {
  return ctx.db.get<{ n: number | null }>("select sum(size) as n from (select sha256, max(size) as size from files where status = 'ready' group by sha256)")!.n ?? 0;
}

export function usageLevel(used: number, limit: number): UsageLevel {
  const r = used / limit;
  return r >= 0.95 ? 'critical' : r >= 0.85 ? 'limit' : r >= 0.7 ? 'caution' : 'ok';
}

let diskCache: { at: number; free: number } | null = null;
export function diskFree(ctx: AppContext): number {
  const now = Date.now();
  if (diskCache && now - diskCache.at < 30_000) return diskCache.free;
  let free = Number.MAX_SAFE_INTEGER;
  try {
    const s = statfsSync(ctx.config.paths.data);
    free = Number(s.bavail) * Number(s.bsize);
  } catch {
    /* 알 수 없으면 막지 않는다 */
  }
  diskCache = { at: now, free };
  return free;
}
export function resetDiskCache(): void {
  diskCache = null;
}

export interface UploadHeaders {
  name: string;
  content_type: string;
  size: number;
  sha256: string;
}

/** 사전 검사(본문을 읽기 전): 이름, 크기, 저장소·디스크, 하루 합계 */
export function preflight(ctx: AppContext, actor: Actor, h: UploadHeaders, authorizeUsage: (level: UsageLevel) => void): { name: string; ext: string | null } {
  const checked = checkName(h.name);
  if (h.size > LIMITS.fileBytesMax) throw E.invalid('file_too_large', '파일은 25MB까지입니다.');
  if (diskFree(ctx) < ctx.config.limits.disk_min_free_upload_bytes) throw E.storage('disk_low', '서버 디스크 공간이 부족해 올릴 수 없습니다.');
  authorizeUsage(usageLevel(filesBytes(ctx) + h.size, ctx.config.limits.files_total_bytes));
  const quota = actor.isAi ? ctx.config.limits.upload_daily_bytes_ai : ctx.config.limits.upload_daily_bytes_human;
  const now = ctx.clock.now();
  const used = ctx.db.get<{ n: number | null }>('select sum(size) as n from files where uploaded_by = ? and created_at > ?', actor.id, now - 86400_000)!.n ?? 0;
  if (used + h.size > quota) throw E.rate(now + 3600_000, 'upload_quota', '하루 업로드 한도를 넘었습니다.');
  return checked;
}

/** 본문을 tmp\에 받으며 크기 제한·해시 계산. 다 받으면 닫고 다시 읽어 확인한 뒤 저장소로 옮긴다 */
export async function receive(ctx: AppContext, req: IncomingMessage, h: UploadHeaders, ext: string | null): Promise<{ sha256: string; size: number } & Classified> {
  const { tmp, files } = ctx.config.paths;
  mkdirSync(tmp, { recursive: true });
  const tmpPath = join(tmp, `${randomToken(12)}.part`);
  const hash = createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  const out = createWriteStream(tmpPath, { flags: 'wx' });
  const cleanup = () => {
    try {
      unlinkSync(tmpPath);
    } catch {
      /* 없음 */
    }
  };
  try {
    await new Promise<void>((resolve, reject) => {
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > h.size || size > LIMITS.fileBytesMax) {
          req.pause();
          reject(E.invalid('file_too_large', '선언한 크기보다 큰 파일입니다.'));
          return;
        }
        if (head.length < 256 * 1024) head = Buffer.concat([head, chunk.subarray(0, 256 * 1024 - head.length)]);
        hash.update(chunk);
        if (!out.write(chunk)) {
          req.pause();
          out.once('drain', () => req.resume());
        }
      });
      req.on('end', () => resolve());
      req.on('error', reject);
      req.on('aborted', () => reject(E.invalid('validation', '업로드가 중간에 끊겼습니다.')));
    });
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    if (size !== h.size) throw E.invalid('validation', '받은 크기가 선언한 크기와 다릅니다.');
    const sha = hash.digest('hex');
    if (sha !== h.sha256) throw E.invalid('file_hash_mismatch', '파일 해시가 맞지 않습니다.');
    const cls = classify(head, ext, h.content_type);
    // 닫은 뒤 다시 열어 읽히는지 확인(실시간 보호가 지웠거나 막았으면 차단)
    let reread: Buffer;
    try {
      reread = readFileSync(tmpPath);
    } catch {
      throw blockedByAv(ctx, sha);
    }
    if (createHash('sha256').update(reread).digest('hex') !== sha) throw blockedByAv(ctx, sha);
    const dest = storagePath(files, sha);
    if (existsSync(dest)) cleanup();
    else {
      mkdirSync(join(files, sha.slice(0, 2), sha.slice(2, 4)), { recursive: true });
      renameSync(tmpPath, dest);
    }
    return { sha256: sha, size, ...cls };
  } catch (e) {
    out.destroy();
    cleanup();
    throw e;
  }
}

function blockedByAv(ctx: AppContext, sha: string) {
  ctx.log.warn('upload.blocked_av', { sha256: sha });
  return E.invalid('file_type_blocked', '보안 검사에서 차단된 파일입니다.');
}

/** 형식·백신 차단은 보관하지 않고 sha256·올린 사람·시각만 audit_log에 남긴다 */
export function auditBlocked(ctx: AppContext, actor: Actor, reason: string, sha: string | null): void {
  ctx.db.run(
    'insert into audit_log (actor, action, target, reason, route, created_at) values (?, ?, ?, ?, ?, ?)',
    actor.id, 'file.blocked', sha, reason, 'files.upload', ctx.clock.now(),
  );
}
