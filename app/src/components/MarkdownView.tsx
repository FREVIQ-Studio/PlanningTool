import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { renderMarkdown } from '../lib/markdown';
import { supabase } from '../lib/supabase';
import { attachmentCache, openExternal, parseDeepLink, saveExport } from '../lib/native';
import { parseShareCode, targetPath } from '../lib/shareCode';
import { htmlTableToRows, rowsToCsv } from '../lib/tables';
import { useAuth } from '../auth/AuthProvider';
import { useToast } from './ui';
import { HtmlPreview } from './HtmlPreview';
import type { ShareTarget } from '../lib/shareCode';
import '../docs/docBody.css';
import { markChanges, type ChangeSummary } from '../v054/changeMarks';

export const embedRenderers: Array<{
  matches: (target: ShareTarget) => boolean;
  mount: (anchor: HTMLAnchorElement, target: ShareTarget) => void | (() => void);
}> = [];

// 첨부는 사용자 세션으로 직접 내려받는다 (서명 URL 없음). 받은 파일은 첨부 id로 캐시 (DESIGN 7.3)
export async function loadAttachment(userId: string, attId: string): Promise<Blob | null> {
  if (!userId) return null;
  const generation = attachmentCache.generation(userId);
  const cached = await attachmentCache.get(userId, attId);
  if (generation !== attachmentCache.generation(userId)) return null;
  if (cached) return cached;
  const { data: row } = await supabase.from('attachments').select('storage_path, mime').eq('id', attId).maybeSingle();
  if (!row) return null;
  const { data, error } = await supabase.storage.from('attachments').download(row.storage_path);
  if (error || !data || generation !== attachmentCache.generation(userId)) return null;
  const blob = new Blob([data], { type: row.mime });
  await attachmentCache.put(userId, attId, blob).catch(() => {});
  return blob;
}

// baselineHtml(v0.5.4): 주면 그 본문(renderMarkdown 결과)과 블록 단위로 비교해 바뀐 곳을 강조하고 onChanges로 요약을 알린다.
// docTitle: HTML 첨부 미리보기 창 머리에 보일 기획서 제목
export function MarkdownView({ source, tableTools = true, baselineHtml, onChanges, docTitle }: {
  source: string; tableTools?: boolean; baselineHtml?: string | null; onChanges?: (s: ChangeSummary) => void; docTitle?: string;
}) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  const ref = useRef<HTMLDivElement>(null);
  const onChangesRef = useRef(onChanges);
  onChangesRef.current = onChanges;
  const { profile } = useAuth();
  const uid = profile?.id ?? '';
  const nav = useNavigate();
  const toast = useToast();
  const [preview, setPreview] = useState<{ attId: string; name: string; html: string } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = html; // DOMPurify를 거친 HTML만 대입
    // 확인 이후 바뀐 곳 강조: 첨부·임베드가 DOM을 바꾸기 전에 비교한다
    if (baselineHtml != null) onChangesRef.current?.(markChanges(el, baselineHtml));
    let cancelled = false;  // 빠르게 다른 문서로 넘어가면 늦게 온 첨부는 버린다 (blob URL 누수 방지)
    const urls: string[] = [];
    const dispose: Array<() => void> = [];
    for (const anchor of el.querySelectorAll<HTMLAnchorElement>('a.ref')) {
      const code = parseDeepLink(anchor.getAttribute('href') ?? '');
      const target = code ? parseShareCode(code) : null;
      if (!target) continue;
      const cleanup = embedRenderers.find((renderer) => renderer.matches(target))?.mount(anchor, target);
      if (cleanup) dispose.push(cleanup);
    }
    el.querySelectorAll<HTMLImageElement>('img[data-att-id]').forEach(async (img) => {
      img.classList.add('att-loading');
      const blob = await loadAttachment(uid, img.dataset.attId!);
      if (cancelled) return;
      img.classList.remove('att-loading');
      if (!blob) { img.alt = `[첨부를 불러올 수 없음] ${img.alt}`; img.classList.add('att-missing'); return; }
      const u = URL.createObjectURL(blob);
      urls.push(u);
      img.src = u;
    });
    // 수치 표: CSV 내보내기 버튼 (DESIGN 21.5)
    if (tableTools) {
      el.querySelectorAll('table').forEach((t, k) => {
        const btn = document.createElement('button');
        btn.className = 'table-csv small-btn';
        btn.type = 'button';
        btn.textContent = 'CSV';
        btn.title = '이 표를 CSV로 저장';
        btn.dataset.tableIndex = String(k);
        t.before(btn);
      });
    }
    return () => { cancelled = true; urls.forEach((u) => URL.revokeObjectURL(u)); dispose.forEach((fn) => fn()); };
  }, [html, uid, tableTools, baselineHtml]);

  const onClick = async (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const csv = target.closest<HTMLButtonElement>('button.table-csv');
    if (csv) {
      const table = ref.current?.querySelectorAll('table')[Number(csv.dataset.tableIndex)];
      if (table) {
        const rows = htmlTableToRows(table);
        await saveExport(`표-${Number(csv.dataset.tableIndex) + 1}.csv`, '﻿' + rowsToCsv(rows), 'text/csv');
        toast('표를 CSV로 저장했습니다.');
      }
      return;
    }
    const a = target.closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.dataset.attId) {
      const blob = await loadAttachment(uid, a.dataset.attId);
      // HTML 첨부는 내려받기 대신 샌드박스 미리보기로 연다 (v0.5.0)
      if (blob?.type === 'text/html') {
        setPreview({ attId: a.dataset.attId, name: a.textContent || 'attachment.html', html: await blob.text() });
        return;
      }
      if (blob) {
        const u = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = u; link.download = a.textContent || 'attachment'; link.click();
        setTimeout(() => URL.revokeObjectURL(u), 10_000);
      }
      return;
    }
    const href = a.getAttribute('href') ?? '';
    if (!href || href.startsWith('#')) return;
    // 앱 안 링크 (DOC-12, ITEM-45 …)
    const code = parseDeepLink(href);
    if (code) {
      const t = parseShareCode(code);
      if (t) nav(targetPath(t)); else toast(`열 수 없는 코드입니다: ${code}`, 'err');
      return;
    }
    if (/^mailto:/i.test(href)) {
      const addr = decodeURIComponent(href.slice(7).split('?')[0]);
      try { await navigator.clipboard.writeText(addr); toast(`메일 주소를 복사했습니다: ${addr}`); } catch { toast(addr); }
      return;
    }
    if (/^https:\/\//i.test(href)) { await openExternal(href); return; }
    toast('https 링크만 열 수 있습니다.', 'err');
  };

  return <>
    <div className="markdown" ref={ref} onClick={onClick} />
    {preview && <HtmlPreview {...preview} docTitle={docTitle} onClose={() => setPreview(null)} />}
  </>;
}
