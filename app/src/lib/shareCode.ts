// 공유 코드 (DESIGN-v2 B6): DOC-12, DOC-12@v3, ITEM-45, ITEM-45@DOC-12@v2, BUILD-0.0.3, 메신저 채널 CHAT-7 (0.6.2), 메신저 메시지 MSG-42
// 항목 버전 공유에는 그때 연결된 문서 id를 함께 담는다. 항목의 기획서 연결이 나중에 바뀌어도
// 옛 링크가 다른 문서의 같은 버전 번호를 열지 않게 한다. 예전 형식 ITEM-45@v2도 계속 읽는다.
export type ShareTarget =
  | { kind: 'doc'; id: number; version?: number }
  | { kind: 'item'; id: number; version?: number; docId?: number }
  | { kind: 'issue'; id: number }
  | { kind: 'build'; name: string }
  | { kind: 'chat'; id: number }
  | { kind: 'msg'; id: number };

const BUILD_NAME = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})(-[a-z0-9]{1,20})?$/;

export function parseShareCode(input: string): ShareTarget | null {
  let s = input.trim();
  const link = /planningtool:\/\/open\/(\S+)/i.exec(s);
  if (link) {
    try { s = decodeURIComponent(link[1]).replace(/\/$/, ''); } catch { return null; }
  }
  else {
    // "[Folio] 제목 — ITEM-45@v2 planningtool://..." 같은 복사 텍스트에서 코드만 뽑기
    const m = /(?<![\w@-])(ITEM-\d+(?:@DOC-\d+)?(?:@v\d+)?|DOC-\d+(?:@v\d+)?|ISSUE-\d+|CHAT-\d+|MSG-\d+|BUILD-[0-9][0-9.]*(?:-[A-Za-z0-9]+)?)(?![\w@-])/i.exec(s);
    if (m) s = m[1];
  }
  const it = /^ITEM-([1-9]\d{0,17})@DOC-([1-9]\d{0,17})@v([1-9]\d{0,8})$/i.exec(s);
  if (it) return { kind: 'item', id: Number(it[1]), version: Number(it[3]), docId: Number(it[2]) };
  const di = /^(DOC|ITEM)-([1-9]\d{0,17})(?:@v([1-9]\d{0,8}))?$/i.exec(s);
  if (di) {
    const kind = di[1].toUpperCase() === 'DOC' ? 'doc' : 'item';
    const id = Number(di[2]);
    const version = di[3] ? Number(di[3]) : undefined;
    return version ? { kind, id, version } : { kind, id };
  }
  const b = /^BUILD-(.+)$/i.exec(s);
  if (b && BUILD_NAME.test(b[1].toLowerCase())) return { kind: 'build', name: b[1].toLowerCase() };
  const issue = /^ISSUE-([1-9]\d{0,17})$/i.exec(s);
  if (issue) return { kind: 'issue', id: Number(issue[1]) };
  const ch = /^CHAT-([1-9]\d{0,17})$/i.exec(s);
  if (ch) return { kind: 'chat', id: Number(ch[1]) };
  const msg = /^MSG-([1-9]\d{0,14})$/i.exec(s);
  if (msg) return { kind: 'msg', id: Number(msg[1]) };
  return null;
}

export function shareCode(t: ShareTarget): string {
  if (t.kind === 'build') return `BUILD-${t.name}`;
  if (t.kind === 'issue') return `ISSUE-${t.id}`;
  if (t.kind === 'chat') return `CHAT-${t.id}`;
  if (t.kind === 'msg') return `MSG-${t.id}`;
  const base = `${t.kind === 'doc' ? 'DOC' : 'ITEM'}-${t.id}`;
  if (t.kind === 'item' && t.version && t.docId) return `${base}@DOC-${t.docId}@v${t.version}`;
  return t.version ? `${base}@v${t.version}` : base;
}

export function shareText(title: string, t: ShareTarget): string {
  const code = shareCode(t);
  const v = 'version' in t && t.version ? ` v${t.version}` : '';
  return `[Folio] ${title}${v} — ${code}  planningtool://open/${code}`;
}

export function targetPath(t: ShareTarget): string {
  if (t.kind === 'build') return `/open/build/${encodeURIComponent(t.name)}`;
  if (t.kind === 'issue') return `/issues/${t.id}`;
  if (t.kind === 'chat') return `/chat/c/${t.id}`;
  if (t.kind === 'msg') return `/chat/m/${t.id}`;
  const v = t.version ? `/v/${t.version}` : '';
  if (t.kind === 'doc') return `/docs/${t.id}${v}`;
  return `/items/${t.id}${v}${t.version && t.docId ? `?doc=${t.docId}` : ''}`;
}

// 메신저(설계 9.2): 글에 든 공유 코드를 모두 뽑는다(parseShareCode는 첫 코드 하나만). 같은 코드는 한 번.
// planningtool://open/<코드> 링크도 코드로 읽는다. 그 밖의 planningtool:// 주소는 코드가 아니다.
export const SHARE_CODE_RE = /(?<![\w@/-])(ITEM-\d+(?:@DOC-\d+)?(?:@v\d+)?|DOC-\d+(?:@v\d+)?|ISSUE-\d+|CHAT-\d+|MSG-\d+|BUILD-[0-9][0-9.]*(?:-[A-Za-z0-9]+)?)(?![\w@-])/gi;
export function extractShareCodes(text: string): { code: string; target: ShareTarget }[] {
  const out: { code: string; target: ShareTarget }[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const target = parseShareCode(raw);
    if (!target) return;
    const code = shareCode(target);
    if (seen.has(code)) return;
    seen.add(code);
    out.push({ code, target });
  };
  for (const m of text.matchAll(/planningtool:\/\/open\/([^\s<>()]+)/gi)) {
    try { add(decodeURIComponent(m[1]).replace(/[/.,;:!?]+$/, '')); } catch { /* 깨진 주소는 건너뛴다 */ }
  }
  const plain = text.replace(/planningtool:\/\/\S+/gi, ' ');
  for (const m of plain.matchAll(SHARE_CODE_RE)) add(m[1].replace(/\.+$/, ''));
  return out;
}
