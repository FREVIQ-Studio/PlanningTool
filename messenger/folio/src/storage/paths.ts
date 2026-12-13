// 첨부 경로 안전 검사(설계 4.3, Windows). 한 번만 디코드하고, 앱이 만드는 경로 모양만 받는다.
import { resolve, sep } from 'node:path';

/** 앱·CLI가 만드는 경로: docs/<문서 id>/<uuid>.<확장자>, issues/<이슈 id>/<uuid>.<확장자>, playtests/<회차 id>/<uuid>.<확장자> */
export const APP_PATH_RE = /^(docs|issues|playtests)\/[1-9][0-9]{0,17}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif|pdf|html)$/;
export const BUCKET_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** 확장자와 MIME이 맞아야 한다(HTML이 이미지 이름으로 들어오는 것 등을 막는다) */
export const EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', html: 'text/html',
};

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** 경로 한 조각 검사(디코드 뒤) */
export function safeSegment(s: string): boolean {
  if (!s || s === '.' || s === '..') return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f%:\\/<>"|?*]/.test(s)) return false;
  if (/[. ]$/.test(s)) return false;
  if (RESERVED.test(s)) return false;
  return s.length <= 255;
}

/**
 * URL에 실린(퍼센트 인코딩) 경로 조각들을 한 번만 디코드해 검사한다.
 * 앱 경로 모양이 아니면 null.
 */
export function decodeObjectPath(rawSegments: string[]): string | null {
  const out: string[] = [];
  for (const raw of rawSegments) {
    let d: string;
    try {
      d = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (!safeSegment(d)) return null;
    out.push(d);
  }
  const path = out.join('/');
  return APP_PATH_RE.test(path) ? path : null;
}

/** 이미 검사한 이름(본문의 prefixes 등)을 같은 규칙으로 */
export function checkObjectName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const segs = name.split('/');
  if (!segs.every(safeSegment)) return null;
  return APP_PATH_RE.test(name) ? name : null;
}

export function mimeForName(name: string): string | null {
  const ext = /\.([a-z]+)$/.exec(name)?.[1];
  return ext ? EXT_MIME[ext] ?? null : null;
}

/** 저장 폴더 안의 최종 파일 경로. 정규화 뒤에도 폴더 안이어야 한다 */
export function filePath(root: string, bucket: string, name: string): string {
  if (!BUCKET_RE.test(bucket)) throw new Error('bad bucket');
  const base = resolve(root, bucket);
  const full = resolve(base, ...name.split('/'));
  if (!full.startsWith(base + sep)) throw new Error('path escapes storage root');
  return full;
}
