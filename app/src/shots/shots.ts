// 올리기 전 첨부 목록. 원본 파일과 표시를 따로 들고 있다가 올릴 때만 표시를 합친 사본을 만든다.
// 올리기 전에 첨부를 빼면 원본도 사본도 서버에 남지 않는다.
import { attachMime } from '../lib/image';
import { marksNote, renderMarked, type Mark } from './marks';

export const MAX_SHOTS = 5;
export interface Shot {
  key: string;
  file: File;
  marks: Mark[];
  /** 이미 올린 첨부의 마크다운. 여러 장 가운데 하나가 실패해 다시 시도할 때 또 올리지 않는다 */
  markdown?: string;
}

export function addShots(prev: Shot[], files: File[]): Shot[] {
  return [...prev, ...files.map((file) => ({ key: crypto.randomUUID(), file, marks: [] }))].slice(0, MAX_SHOTS);
}

/** GIF는 움직임이 사라지고 HTML은 그림이 아니라서 표시하지 않는다 */
export function canMark(file: File): boolean {
  return ['image/png', 'image/jpeg', 'image/webp'].includes(attachMime(file));
}

/**
 * 순서대로 올려 마크다운 목록을 돌려준다. 하나 올릴 때마다 onUploaded를 불러 화면 쪽 목록에 남긴다.
 * upload: 파일 하나를 올리고 첨부 마크다운을 돌려주는 함수(올리는 곳마다 다르다)
 */
export async function uploadShots(shots: Shot[], upload: (file: File) => Promise<string>, onUploaded?: (key: string, markdown: string) => void): Promise<string[]> {
  const out: string[] = [];
  for (const s of shots) {
    let md = s.markdown;
    if (!md) {
      const ref = await upload(s.marks.length ? await renderMarked(s.file, s.marks) : s.file);
      const note = marksNote(s.marks);
      md = note ? `${ref}\n\n${note}` : ref;
      onUploaded?.(s.key, md);
    }
    out.push(md);
  }
  return out;
}

export function keepUploaded(shots: Shot[], key: string, markdown: string): Shot[] {
  return shots.map((s) => (s.key === key ? { ...s, markdown } : s));
}
