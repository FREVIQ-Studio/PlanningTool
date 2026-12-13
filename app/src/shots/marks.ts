// 스크린샷 표시(번호·화살표). 좌표는 원본 이미지 픽셀이다. 편집 화면(SVG)과 저장(캔버스)이 같은 모양 계산을 쓴다.
export interface NumberMark { id: string; kind: 'number'; x: number; y: number; note: string }
export interface ArrowMark { id: string; kind: 'arrow'; x1: number; y1: number; x2: number; y2: number }
export type Mark = NumberMark | ArrowMark;

// 이미지에 그려 넣는 색이라 테마를 따르지 않는다(어떤 테마로 보든 같은 그림이어야 한다)
export const MARK_COLOR = '#D92D20';
export const MARK_EDGE = '#FFFFFF';

export interface MarkSize { r: number; line: number; edge: number; head: number; font: number }

/** 올릴 때 긴 변 2000px로 줄어도 읽히도록 이미지 크기에 맞춘다 */
export function markSize(w: number, h: number): MarkSize {
  const r = Math.max(12, Math.max(w, h) * 0.02);
  return { r, line: r * 0.36, edge: r * 0.16, head: r * 1.5, font: r * 1.2 };
}

/** 번호는 찍은 순서다. 지우면 뒤 번호가 당겨진다 */
export function numberOf(marks: Mark[], id: string): number {
  return marks.filter((m) => m.kind === 'number').findIndex((m) => m.id === id) + 1;
}

export function arrowLength(m: ArrowMark): number { return Math.hypot(m.x2 - m.x1, m.y2 - m.y1); }

/** 화살표 외곽선(꼬리 → 머리). 점 7개짜리 다각형 */
export function arrowPolygon(m: ArrowMark, s: MarkSize): Array<[number, number]> {
  const len = arrowLength(m) || 1;
  const ux = (m.x2 - m.x1) / len, uy = (m.y2 - m.y1) / len;
  const head = Math.min(s.head, len * 0.6);
  const half = s.line / 2, wing = head * 0.6;
  const at = (along: number, side: number): [number, number] => [m.x1 + ux * along - uy * side, m.y1 + uy * along + ux * side];
  return [at(0, half), at(len - head, half), at(len - head, wing), at(len, 0), at(len - head, -wing), at(len - head, -half), at(0, -half)];
}

export function moveMark(m: Mark, dx: number, dy: number): Mark {
  return m.kind === 'number' ? { ...m, x: m.x + dx, y: m.y + dy }
    : { ...m, x1: m.x1 + dx, y1: m.y1 + dy, x2: m.x2 + dx, y2: m.y2 + dy };
}

/** 번호별 설명을 이미지 아래에 붙일 글로. 설명이 없는 번호는 뺀다 */
export function marksNote(marks: Mark[]): string {
  return marks.filter((m) => m.kind === 'number')
    .map((m, i) => (m.note.trim() ? `- ${i + 1}번: ${m.note.replace(/\s+/g, ' ').trim()}` : '')).filter(Boolean).join('\n');
}

export function drawMarks(ctx: CanvasRenderingContext2D, marks: Mark[], w: number, h: number) {
  const s = markSize(w, h);
  ctx.lineJoin = 'round';
  ctx.lineWidth = s.edge * 2;
  ctx.strokeStyle = MARK_EDGE;
  // 번호가 화살표에 가리지 않게 화살표를 먼저 그린다
  for (const m of marks) if (m.kind === 'arrow') {
    ctx.beginPath();
    arrowPolygon(m, s).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = MARK_COLOR;
    ctx.fill();
  }
  let n = 0;
  for (const m of marks) if (m.kind === 'number') {
    n++;
    ctx.beginPath();
    ctx.arc(m.x, m.y, s.r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = MARK_COLOR;
    ctx.fill();
    ctx.fillStyle = MARK_EDGE;
    ctx.font = `700 ${s.font}px "Pretendard Variable", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(n), m.x, m.y + s.font * 0.06);
  }
}

/** 표시를 합친 사본을 만든다. 원본 파일은 바꾸지 않는다 */
export async function renderMarked(file: File, marks: Mark[]): Promise<File> {
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  drawMarks(ctx, marks, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('표시한 이미지를 만들지 못했습니다.');
  const base = file.name && file.name !== 'image.png' ? file.name.replace(/\.[^.]+$/, '') : '스크린샷';
  return new File([blob], `${base}-표시.png`, { type: 'image/png' });
}
