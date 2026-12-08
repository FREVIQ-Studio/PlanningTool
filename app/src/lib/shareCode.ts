// 공유 코드 (DESIGN 13.2): DOC-12, DOC-12@v3, ITEM-45, ITEM-45@v2, BUILD-0.0.3
export type ShareTarget =
  | { kind: 'doc'; id: number; version?: number }
  | { kind: 'item'; id: number; version?: number }
  | { kind: 'build'; name: string };

const BUILD_NAME = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})(-[a-z0-9]{1,20})?$/;

export function parseShareCode(input: string): ShareTarget | null {
  let s = input.trim();
  const link = /planningtool:\/\/open\/(\S+)/i.exec(s);
  if (link) s = decodeURIComponent(link[1]).replace(/\/$/, '');
  else {
    // "[기획툴] 제목 — ITEM-45@v2 planningtool://..." 같은 복사 텍스트에서 코드만 뽑기
    const m = /\b((?:DOC|ITEM)-\d+(?:@v\d+)?|BUILD-[0-9][0-9.]*(?:-[A-Za-z0-9]+)?)\b/i.exec(s);
    if (m) s = m[1];
  }
  const di = /^(DOC|ITEM)-([1-9]\d{0,17})(?:@v([1-9]\d{0,8}))?$/i.exec(s);
  if (di) {
    const kind = di[1].toUpperCase() === 'DOC' ? 'doc' : 'item';
    const id = Number(di[2]);
    const version = di[3] ? Number(di[3]) : undefined;
    return version ? { kind, id, version } : { kind, id };
  }
  const b = /^BUILD-(.+)$/i.exec(s);
  if (b && BUILD_NAME.test(b[1].toLowerCase())) return { kind: 'build', name: b[1].toLowerCase() };
  return null;
}

export function shareCode(t: ShareTarget): string {
  if (t.kind === 'build') return `BUILD-${t.name}`;
  const base = `${t.kind === 'doc' ? 'DOC' : 'ITEM'}-${t.id}`;
  return t.version ? `${base}@v${t.version}` : base;
}

export function shareText(title: string, t: ShareTarget): string {
  const code = shareCode(t);
  const v = t.kind !== 'build' && t.version ? ` v${t.version}` : '';
  return `[기획툴] ${title}${v} — ${code}  planningtool://open/${code}`;
}

export function targetPath(t: ShareTarget): string {
  if (t.kind === 'build') return `/open/build/${encodeURIComponent(t.name)}`;
  const v = t.version ? `/v/${t.version}` : '';
  return t.kind === 'doc' ? `/docs/${t.id}${v}` : `/items/${t.id}${v}`;
}
