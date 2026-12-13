// "새로운 기능" 창을 어느 버전까지 봤는지 이 PC에 기억한다.
import { compareVersion } from '../lib/format';
import raw from './releaseNotes.json';
import { cleanReleaseNotes, type ReleaseNote } from './notes';

export const RELEASE_NOTES: ReleaseNote[] = cleanReleaseNotes(raw);

export const SEEN_KEY = 'folio.whatsnew.seen';
/** 처음 설치한 PC. 버전을 알게 되면 그 버전으로 바꾼다 */
const FRESH = 'new';
/** 이 창이 없던 마지막 버전. 기억해 둔 값이 없는 기존 PC는 여기까지 본 것으로 친다 */
const BEFORE_WINDOW = '0.8.0';
// 0.8.0까지의 본 창이 남긴 흔적. 알림 창·통화 창도 쓰는 키(테마 등)는 이번 실행에서 먼저 생길 수 있어 뺀다
const OLD_KEYS = /^(pt-update-toasted$|folio\.chat\.enabled\.|ui-panel$|sidebar-open$|docs-tree-collapsed|app-zoom$|pt-desktop-toast:|pt:offline-prefetch:)/;

const read = (): string | null => { try { return localStorage.getItem(SEEN_KEY); } catch { return null; } };
const write = (v: string) => { try { localStorage.setItem(SEEN_KEY, v); } catch { /* 기억하지 못해도 동작 */ } };

/** 앱을 켤 때 다른 코드가 저장소에 쓰기 전에 한 번. 처음 설치인지 업데이트인지 정해 둔다 */
export function initWhatsNew(): void {
  try {
    if (read() !== null) return;
    const old = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').some((k) => OLD_KEYS.test(k));
    write(old ? BEFORE_WINDOW : FRESH);
  } catch { /* 저장소를 못 쓰면 창도 띄우지 않는다 */ }
}

/** after보다 새롭고 upTo까지인 버전, 최신 순. after가 null이면 upTo까지 모두 */
export function notesBetween(notes: ReleaseNote[], after: string | null, upTo: string): ReleaseNote[] {
  return notes
    .filter((n) => compareVersion(n.version, upTo) <= 0 && (after === null || compareVersion(n.version, after) > 0))
    .sort((a, b) => compareVersion(b.version, a.version));
}

/** 아직 못 본 버전. 처음 설치했거나 기억을 못 하면 없다 */
export function unseenNotes(version: string, notes: ReleaseNote[] = RELEASE_NOTES): ReleaseNote[] {
  const seen = read();
  return seen === null || seen === FRESH ? [] : notesBetween(notes, seen, version);
}

/** 이 버전까지 봤다. 예전 버전으로 되돌렸을 때는 더 새 기록을 지킨다 */
export function markSeen(version: string): void {
  const seen = read();
  if (seen === null || seen === FRESH || compareVersion(version, seen) > 0) write(version);
}
