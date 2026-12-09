import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { rpc } from '../lib/api';
import { parseShareCode, targetPath } from '../lib/shareCode';
import type { SearchRow } from '../lib/types';

const KIND = { build: '빌드', item: '항목', document: '기획서', issue: '이슈' } as const;
const SEARCH_PATH = { build: 'builds', item: 'items', document: 'docs', issue: 'issues' } as const;

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<SearchRow[]>([]);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const code = parseShareCode(q);

  useEffect(() => {
    if (code || q.trim().length < 1) { setRows([]); return; }
    const t = setTimeout(async () => {
      setBusy(true);
      try { setRows(await rpc<SearchRow[]>('search', { p_q: q })); setSel(0); } catch { setRows([]); }
      setBusy(false);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  // 포커스가 입력칸 밖으로 나가도 Esc로 닫는다(다른 창과 같게).
  useEffect(() => {
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onClose(); } };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  const go = (path: string) => { onClose(); nav(path); };
  const open = (r: SearchRow) => go(`/${SEARCH_PATH[r.kind]}/${r.id}`);

  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette">
        <input autoFocus placeholder="검색어 또는 공유 코드 (예: ITEM-45@v2, DOC-12, BUILD-0.0.3)" value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, rows.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            if (e.key === 'Enter') {
              if (code) go(targetPath(code));
              else if (rows[sel]) open(rows[sel]);
            }
          }} />
        <div className="palette-list">
          {code && <button className="palette-row sel" onClick={() => go(targetPath(code))}>코드로 열기 → <b>{q.trim()}</b></button>}
          {!code && busy && <div className="palette-hint">검색 중…</div>}
          {!code && !busy && q.trim() && rows.length === 0 && <div className="palette-hint">결과가 없습니다.</div>}
          {rows.map((r, i) => (
            <button key={`${r.kind}-${r.id}`} className={`palette-row${i === sel ? ' sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => open(r)}>
              <span className={`kind k-${r.kind}`}>{KIND[r.kind]}</span>
              <span className="pr-title">{r.title}</span>
              <span className="pr-sub">{r.subtitle}{r.is_draft && r.kind === 'document' ? ' · 작성 중 변경 있음' : ''}</span>
              {r.snippet && <span className="pr-snip">{r.snippet.replace(/[#*`>|]/g, ' ').slice(0, 100)}</span>}
            </button>
          ))}
          {!q.trim() && <div className="palette-hint">빌드명·항목 제목·기획서 제목과 본문을 찾습니다. 메신저에서 받은 공유 문구를 그대로 붙여 넣어도 열립니다.</div>}
        </div>
      </div>
    </div>
  );
}
