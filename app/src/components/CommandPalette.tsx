import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { DISCIPLINE } from '../lib/format';
import { useAllItems, useBuilds, useDocuments } from '../lib/queries';
import { getRecent, pushRecent, searchLocal, searchRemote, SEARCH_KIND_LABEL, type SearchFilter, type SearchHit, type SearchKind } from '../lib/search';
import { parseShareCode, targetPath } from '../lib/shareCode';

const PAGES = [
  { path: '/settings', label: '설정', words: ['설정', 'settings', '업데이트', '알림 설정', '제스처', '단축키', '오프라인', '테마', '음성 설정', '메신저 설정'] },
  { path: '/settings?c=profile', label: '내 프로필', words: ['내 프로필', '프로필', '내 정보', '비밀번호'] },
  { path: '/notifications', label: '알림함', words: ['알림함', '알림'] },
  { path: '/my-tasks', label: '내 할 일·검토함', words: ['내 할 일', '할 일', '검토함', '검토'] },
  { path: '/unassigned', label: '미배정 (빌드)', words: ['미배정', '백로그', '빌드에서 빠진'] },
  { path: '/issues?assignee=me', label: '내 이슈 (보드)', words: ['내 이슈', '이슈', '내 작업'] },
];
// v0.4.0 검색 범위: 종류 하나만 고르거나 전체
const KIND_FILTERS: { value: '' | SearchKind; label: string }[] = [
  { value: '', label: '전체' }, { value: 'document', label: '기획서' }, { value: 'item', label: '항목' }, { value: 'issue', label: '이슈' },
  { value: 'comment', label: '댓글·Q&A' }, { value: 'attachment', label: '첨부' }, { value: 'build', label: '빌드' },
];

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const { profile, offline } = useAuth();
  const uid = profile?.id ?? null;
  const builds = useBuilds();
  const items = useAllItems();
  const documents = useDocuments();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'' | SearchKind>('');
  const [buildId, setBuildId] = useState('');
  const [discipline, setDiscipline] = useState('');
  const [rows, setRows] = useState<SearchHit[]>([]);
  const [local, setLocal] = useState(false);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const code = parseShareCode(q);
  const recent = q.trim() ? [] : getRecent(uid);
  // 화면 바로 가기 (v0.3.4): "설정", "내 프로필", "알림"
  const shortcuts = q.trim() ? PAGES.filter((p) => p.words.some((w) => w.startsWith(q.trim().toLowerCase()))) : [];
  const filter: SearchFilter = { kinds: kind ? [kind] : undefined, build_id: buildId ? Number(buildId) : null, discipline: discipline || null };
  const filterKey = `${kind}|${buildId}|${discipline}`;

  useEffect(() => {
    if (code || q.trim().length < 1) { setRows([]); setLocal(false); return; }
    const runLocal = () => {
      setRows(searchLocal(q, filter, { builds: builds.data, items: items.data, documents: documents.data }));
      setLocal(true);
    };
    if (offline) { runLocal(); setSel(0); return; }
    const t = setTimeout(async () => {
      setBusy(true);
      try { setRows(await searchRemote(q, filter)); setLocal(false); } catch { runLocal(); }
      setSel(0);
      setBusy(false);
    }, 250);
    return () => clearTimeout(t);
    // filter는 filterKey로 대신 비교한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, filterKey, offline]);

  // 포커스가 입력칸 밖으로 나가도 Esc로 닫는다(다른 창과 같게).
  useEffect(() => {
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onClose(); } };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  const go = (path: string) => { onClose(); nav(path); };
  const open = (r: SearchHit) => {
    if (r.kind !== 'comment' && r.kind !== 'attachment') pushRecent(uid, { kind: r.kind, path: r.path, title: r.title, sub: r.subtitle });
    go(r.path);
  };
  const list = q.trim() ? rows : [];
  const count = q.trim() ? list.length : recent.length;

  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label="검색">
        <input autoFocus placeholder="검색어 또는 공유 코드 (예: ITEM-45@v2, DOC-12, BUILD-0.0.3)" value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, count - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            if (e.key === 'Enter') {
              if (code) go(targetPath(code));
              else if (!q.trim() && recent[sel]) go(recent[sel].path);
              else if (list[sel]) open(list[sel]);
              else if (shortcuts[0]) go(shortcuts[0].path);
            }
          }} />
        <div className="v040-search-filters" role="group" aria-label="검색 범위">
          <select aria-label="종류" value={kind} onChange={(e) => setKind(e.target.value as '' | SearchKind)}>
            {KIND_FILTERS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
          <select aria-label="빌드" value={buildId} onChange={(e) => setBuildId(e.target.value)}>
            <option value="">모든 빌드</option>
            {(builds.data ?? []).map((b) => <option key={b.id} value={b.id}>Build {b.name}</option>)}
          </select>
          <select aria-label="직군" value={discipline} onChange={(e) => setDiscipline(e.target.value)}>
            <option value="">모든 직군</option>
            {Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {local && q.trim() && <span className="small muted" role="status">오프라인: 이 PC에 받아 둔 제목만 찾습니다</span>}
        </div>
        <div className="palette-list">
          {code && <button className="palette-row sel" onClick={() => go(targetPath(code))}>코드로 열기 → <b>{q.trim()}</b></button>}
          {!code && shortcuts.map((p) => <button key={p.path} className="palette-row" onClick={() => go(p.path)}>
            <span className="kind">화면</span><span className="pr-title">{p.label}</span></button>)}
          {!code && busy && <div className="palette-hint">검색 중…</div>}
          {!code && !busy && q.trim() && list.length === 0 && !shortcuts.length && <div className="palette-hint">결과가 없습니다.</div>}
          {!code && list.map((r, i) => (
            <button key={`${r.kind}-${r.id ?? r.path}-${i}`} className={`palette-row${i === sel ? ' sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => open(r)}>
              <span className={`kind k-${r.kind}`}>{SEARCH_KIND_LABEL[r.kind] ?? r.kind}</span>
              <span className="pr-title">{r.title}</span>
              <span className="pr-sub">{r.subtitle}{r.is_draft && r.kind === 'document' ? ' · 작성 중 변경 있음' : ''}</span>
              {r.snippet && <span className="pr-snip">{r.snippet.replace(/[#*`>|]/g, ' ').slice(0, 100)}</span>}
            </button>
          ))}
          {!q.trim() && recent.length > 0 && <>
            <div className="palette-hint">최근 본 항목</div>
            {recent.map((r, i) => <button key={r.path} className={`palette-row${i === sel ? ' sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => go(r.path)}>
              <span className={`kind k-${r.kind}`}>{SEARCH_KIND_LABEL[r.kind] ?? r.kind}</span>
              <span className="pr-title">{r.title}</span>
              <span className="pr-sub">{r.sub}</span>
            </button>)}
          </>}
          {!q.trim() && <div className="palette-hint">빌드·항목·기획서·이슈의 제목과 본문, 댓글·Q&A, 첨부 파일 이름을 찾습니다. 제목이 맞는 결과가 먼저 나옵니다. 메신저에서 받은 공유 문구를 그대로 붙여 넣어도 열립니다.</div>}
        </div>
      </div>
    </div>
  );
}
