import { readable } from '../../scenario/model';

// One numbering scheme for local search, pt and the source panel.
export function passages(content: string, canvas: boolean) {
  let parts: string[];
  if (canvas) {
    try {
      const elements = JSON.parse(content).elements;
      parts = elements
        .filter((e: { isDeleted: boolean; text?: string }) => !e.isDeleted && typeof e.text === 'string')
        .map((e: { text: string }) => e.text);
    } catch {
      return [];
    }
  } else parts = readable(content).split(/\r?\n[ \t]*\r?\n+/);
  const out: { blockId: string; text: string }[] = [];
  parts.forEach((p, i) => {
    const body = p.trim();
    for (let j = 0; j < body.length; j += 900) {
      out.push({
        blockId: 'p' + (i + 1) + (j ? '-' + (1 + j / 900) : ''),
        text: body.slice(j, j + 900),
      });
    }
  });
  return out;
}
