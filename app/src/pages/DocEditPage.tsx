import { useChatEditor } from '../ai-studio/core/documents';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router';
import { useUnsavedGuard } from '../lib/unsaved';
import { DiffView } from '../diff/MarkdownDiff';
import { useAuth } from '../auth/AuthProvider';
import { useDocument, useRefresh, useRevision } from '../lib/queries';
import { ApiError, rpc } from '../lib/api';
import { supabase } from '../lib/supabase';
import { ATTACH_ACCEPT, prepareUpload } from '../lib/image';
import { setAsideDraft } from '../lib/drafts';
import { fmtDateTime } from '../lib/format';
import { editorGate } from '../lib/docView';
import { emitAppEvent } from '../lib/events';
import { looksLikeSheet, tsvToMarkdown } from '../lib/tables';
import { ErrorBox, Loading, Modal, useReason, useToast } from '../components/ui';
import { useDocEditLease } from '../lib/editLease';
import { OtherDrafts } from '../docs/OtherDrafts';
import { MarkdownView } from '../components/MarkdownView';
import { DocEditor } from '../components/DocEditor';
import { AiRevisionNotice } from '../components/DocExtras';
import { usePublishConfirm } from '../components/PublishConfirm';
import { editorSaveKey } from '../lib/editorKeys';
import { Button } from '../components/ui/index';
import type { BlockEditorApi } from '../editor/BlockEditor';
import { useBlockModule } from '../editor/lazy';
import { useTextareaDocLink } from '../editor/docLinkSuggest';
import { useLinkDocs } from '../docs/useLinkDocs';

type EditorMode = 'block' | 'markdown';
const MODE_KEY = 'pt:editor-mode';
function preferredMode(): EditorMode {
  try { return localStorage.getItem(MODE_KEY) === 'markdown' ? 'markdown' : 'block'; } catch { return 'block'; }
}

type Conflict = { headRevNo: number; savedBy: string; savedAt: string };

import { scenarioMarker, decodeBook } from '../scenario/model';
import { BrokenManuscript, maybeFormer } from '../scenario/Broken';
const Writer = lazy(() => import('../scenario/Writer'));
export function DocEditPage() {
  const { id } = useParams();
  const { session } = useAuth();
  return <EditRoute key={session?.user.id + ':' + id} docId={Number(id)} />;
}

// Keep the active editor mounted across head invalidations. A newer revision must
// be handled as a conflict, never by replacing the working copy under the cursor.
function EditRoute({ docId }: { docId: number }) {
  const doc = useDocument(docId);
  const head = useRevision(doc.data?.head_rev_id);
  const { canEdit, session } = useAuth();
  const [first, setFirst] = useState<typeof head.data>();
  const revision = head.data?.document_id === docId ? head.data : undefined;
  useEffect(() => { if (!first && revision) setFirst(revision); }, [first, revision]);
  if (!first && (doc.isLoading || head.isLoading)) return <Loading />;
  if (!doc.data || doc.data.deleted_at || doc.data.kind === 'canvas') return <DocumentEdit />;
  const opened = first ?? revision;
  if (!opened) return <ErrorBox error={head.error ?? '리비전을 열 수 없습니다.'} />;
  if (!opened.content.startsWith(scenarioMarker)) return maybeFormer(opened.content)
    ? <><BrokenManuscript former docId={docId} head={revision ?? opened} canEdit={canEdit} /><DocumentEdit /></> : <DocumentEdit />;
  if (!canEdit || !session) return <ErrorBox error="편집 권한이 없습니다." />;
  const book = decodeBook(opened.content);
  // 열 때부터 깨져 있었으면 최신 리비전을 따라간다(되돌린 뒤 바로 집필 화면이 열리게)
  const now = revision && !book ? decodeBook(revision.content) : null;
  if (!book && !now) return <BrokenManuscript docId={docId} head={revision ?? opened} canEdit={canEdit} />;
  return <Suspense fallback={<Loading />}><Writer uid={session.user.id} doc={doc.data} head={revision ?? opened} initial={(book ?? now)!} /></Suspense>;
}

function DocumentEdit() {
  const { id } = useParams();
  const docId = Number(id);
  const doc = useDocument(docId);
  const head = useRevision(doc.data?.head_rev_id);
  const { session, canEdit, isAdmin, sync } = useAuth();
  const uid = session?.user.id ?? '';
  const toast = useToast();
  const publishConfirm = usePublishConfirm();
  const refresh = useRefresh();
  const nav = useNavigate();

  const [base, setBase] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [orig, setOrig] = useState({ title: '', content: '' });
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [preview, setPreview] = useState(true);
  const [restoreOffer, setRestoreOffer] = useState<{ title: string; content: string } | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const blockApi = useRef<BlockEditorApi | null>(null);
  const filePick = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<EditorMode>(preferredMode);
  const [blockKey, setBlockKey] = useState(0);
  const [lossy, setLossy] = useState(false);
  const blockMod = useBlockModule();
  const block = blockMod && blockMod !== 'failed' ? blockMod : null;
  const plainPaste = useRef(false);
  const draftKey = base !== null ? `draft:${uid}:${docId}:${base}` : null;
  const reason = useReason();
  const linkDocs = useLinkDocs(docId);
  const docLink = useTextareaDocLink(ta, linkDocs, setContent);
  // 편집 잠금 (v0.4.0): 다른 사람이 편집 중이면 읽기 전용. 잠금을 확인할 수 없으면(이전 서버·오류) 그대로 편집한다
  const editLease = useDocEditLease(docId, canEdit && !!doc.data && doc.data.kind !== 'canvas' && !doc.data.deleted_at);
  const writable = editLease.held || editLease.lease.status === 'error';
  const dirty = title !== orig.title || content !== orig.content;

  // 처음 열 때 최신 리비전을 기준으로 잡는다
  useEffect(() => {
    if (base !== null || !head.data || !doc.data || !blockMod) return;
    setBase(head.data.rev_no);
    setTitle(head.data.title);
    setContent(head.data.content);
    setOrig({ title: head.data.title, content: head.data.content });
    // 블록 편집기로 열면 보이는 결과가 바뀌는 문서(HTML 등)는 마크다운 모드로 연다
    if (!block) setMode('markdown');
    else if (preferredMode() === 'block' && !block.isBlockSafe(head.data.content)) { setMode('markdown'); setLossy(true); }
    setBlockKey((k) => k + 1);
    try {
      const saved = localStorage.getItem(`draft:${uid}:${docId}:${head.data.rev_no}`);
      if (saved) {
        const v = JSON.parse(saved);
        if (v.content !== head.data.content || v.title !== head.data.title) setRestoreOffer(v);
      }
    } catch { /* 무시 */ }
    // 다른 사람이 10분 안에 저장했으면 안내 (Presence 대신)
    if (head.data.created_by !== uid && Date.now() - new Date(head.data.created_at).getTime() < 10 * 60 * 1000) {
      toast(`${doc.data.updated_by_name ?? '다른 사람'}님이 방금(${fmtDateTime(head.data.created_at)}) 이 기획서를 수정했습니다.`, 'err');
    }
  }, [head.data, doc.data, base, uid, docId, toast, blockMod, block]);

  // 전에 남은 초안을 불러오지 않고 새로 고치면, 덮지 않고 복구함에 따로 남긴다
  const claimDraft = useCallback(() => {
    if (!restoreOffer || !draftKey) return true;
    if (!setAsideDraft(draftKey)) return false;
    setRestoreOffer(null);
    toast('전에 저장하지 않은 초안은 복구함에 따로 남겼습니다.');
    return true;
  }, [restoreOffer, draftKey, toast]);

  // 자동 임시 저장 (계정·문서·기준 리비전별)
  useEffect(() => {
    if (!draftKey || !dirty) return;
    const t = setTimeout(() => {
      if (!claimDraft()) { setStatus('임시 저장 실패 — 저장하세요'); return; }
      try { localStorage.setItem(draftKey, JSON.stringify({ title, content, at: Date.now() })); setStatus('이 PC에 임시 저장됨'); } catch { /* 무시 */ }
    }, 800);
    return () => clearTimeout(t);
  }, [title, content, draftKey, dirty, claimDraft]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !saving && currentLocation.pathname !== nextLocation.pathname);
  useUnsavedGuard(dirty, `기획서 '${title || '제목 없음'}'`);

  const save = useCallback(async (baseRev: number, opts?: { afterConflict?: boolean }) => {
    setSaving(true);
    const mine = claimDraft();
    try {
      const r = await rpc<{ rev_no: number; unchanged: boolean }>('save_document', {
        p_id: docId, p_base_rev_no: baseRev, p_title: title, p_content: content,
        p_change_note: (opts?.afterConflict ? `[충돌 후 저장] ${note}` : note).trim() || null,
      });
      if (draftKey && mine) try { localStorage.removeItem(draftKey); } catch { /* 무시 */ }
      setBase(r.rev_no);
      setOrig({ title, content });
      setNote('');
      setConflict(null);
      setStatus(r.unchanged ? '바뀐 내용이 없습니다' : `저장됨 (r${r.rev_no})`);
      toast(r.unchanged ? '바뀐 내용이 없어 새 리비전을 만들지 않았습니다.' : `저장했습니다 (r${r.rev_no}). 빌드에 반영하려면 확정하세요.`);
      if (!r.unchanged) emitAppEvent({ type: 'doc:saved', docId, revNo: r.rev_no });
      refresh(['document', 'revision']);
      return r.rev_no;
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'PT409' && err.detail) {
        setConflict({ headRevNo: Number(err.detail.head_rev_no), savedBy: String(err.detail.saved_by ?? ''), savedAt: String(err.detail.saved_at ?? '') });
      } else {
        setStatus('저장 실패 — 내용은 이 PC에 남아 있습니다');
        toast(err.message, 'err');
      }
      return null;
    } finally {
      setSaving(false);
    }
  }, [docId, title, content, note, draftKey, claimDraft, toast, refresh]);

  const saveAndPublish = async () => {
    if (base === null || !doc.data) return;
    const rev = dirty ? await save(base) : base;
    if (rev === null) return;
    const ai = rev === head.data?.rev_no && !!head.data.ai_delegator;
    if (await publishConfirm({ docId, revNo: rev, nextVersion: (doc.data.latest_version_no ?? 0) + 1, ai })) nav(`/docs/${docId}`);
  };

  const publishRef = useRef(saveAndPublish);
  publishRef.current = saveAndPublish;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const action = editorSaveKey(e);
      if (!action) return;
      e.preventDefault();
      if (!canEdit || !writable || base === null || saving || document.querySelector('dialog[open]')) return;
      // Ctrl+S 저장, Ctrl+Shift+S 저장 후 확정 (v0.3.4)
      if (action === 'publish') { if (title.trim()) void publishRef.current(); }
      else save(base);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [base, canEdit, writable, saving, save, title]);

  const switchMode = (next: EditorMode, force = false) => {
    if (next === mode) return;
    if (next === 'block' && !block) return;
    if (next === 'block' && !force && !block!.isBlockSafe(content)) { setLossy(true); return; }
    setLossy(false);
    setMode(next);
    setBlockKey((k) => k + 1);
    try { localStorage.setItem(MODE_KEY, next); } catch { /* 무시 */ }
  };

  const insert = (text: string) => {
    if (mode === 'block' && blockApi.current) { blockApi.current.insertMarkdown(text); return; }
    const el = ta.current;
    if (!el) { setContent((c) => c + text); return; }
    const s = el.selectionStart, e2 = el.selectionEnd;
    const next = content.slice(0, s) + text + content.slice(e2);
    setContent(next);
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = s + text.length; });
  };

  const upload = async (file: File) => {
    if (!isAdmin && (sync?.usage_level === 'limit' || sync?.usage_level === 'danger')) {
      toast('저장 공간 제한으로 첨부를 올릴 수 없습니다.', 'err');
      return;
    }
    try {
      setStatus(`업로드 중: ${file.name}`);
      const { blob, ext, mime } = await prepareUpload(file);
      const attId = crypto.randomUUID();
      const path = `docs/${docId}/${attId}.${ext}`;
      const { error } = await supabase.storage.from('attachments').upload(path, blob, { contentType: mime, upsert: false });
      if (error) throw new Error(`업로드 실패: ${error.message}`);
      const id2 = await rpc<string>('register_attachment', { p_document_id: docId, p_storage_path: path, p_original_name: file.name || `붙여넣기.${ext}` });
      insert(mime === 'application/pdf' || mime === 'text/html' ? `[${file.name}](att:${id2})` : `![${file.name || '이미지'}](att:${id2})`);
      setStatus('첨부를 넣었습니다');
    } catch (e) {
      setStatus('');
      toast((e as Error).message, 'err');
    }
  };

  if (!canEdit) return <div className="page"><ErrorBox error="편집 권한이 없습니다." /></div>;
  // 오류·삭제를 로딩보다 먼저 본다 (조회 실패 시 무한 로딩 방지, DESIGN-v2 B9)
  useChatEditor({
    id: docId, verify: editLease.verify,
    snapshot: () => base === null || !canEdit || !editLease.held || saving || conflict || restoreOffer ||
      doc.data?.kind !== 'markdown' || doc.data.deleted_at ? null : { id: docId, base, title, content },
    saved: (next, change, previous) => {
      if (base !== previous.base || title !== previous.title || content !== previous.content) {
        setStatus('저장 중 편집한 글을 보존했습니다. 팀 초안과 비교하세요.');
        refresh(['document', 'revision']);
        return;
      }
      if (draftKey && claimDraft()) try { localStorage.removeItem(draftKey); } catch { /* local storage */ }
      setBase(next.base);
      setContent(next.content);
      setTitle(next.title);
      setOrig({ title:next.title, content: next.content });
      setMode('markdown');
      setStatus('AI가 수정해 팀 초안에 저장했습니다.');
      requestAnimationFrame(() => {
        ta.current?.focus();
        ta.current?.setSelectionRange(change.offset, change.offset + (change.changes.at(-1)?.after.length ?? 0));
      });
      refresh(['document', 'revision']);
    },
  });
  const gate = editorGate({ docLoading: doc.isLoading, docError: doc.error ?? head.error, doc: doc.data, headLoading: head.isLoading, base });
  if (gate === 'error') return <div className="page"><ErrorBox error={doc.error ?? head.error ?? '기획서를 찾을 수 없습니다.'} /><Link to="/docs">기획서 목록으로</Link></div>;
  if (gate === 'deleted') return <div className="page"><ErrorBox error="삭제된 기획서는 편집할 수 없습니다. 관리자가 복원한 뒤 편집하세요." /><Link to={`/docs/${docId}`}>문서로 돌아가기</Link></div>;
  if (gate === 'loading' || !doc.data || base === null) return <Loading />;
  if (doc.data.kind === 'canvas') return <DocEditor doc={doc.data} markdown={null} />;

  return (
    <div className="page editor-page a-editor">
      <div className="crumbs"><Link to="/docs">기획서</Link> › <Link to={`/docs/${docId}`}>{doc.data.title}</Link> › 편집</div>
      <div className="editor-head">
        <input className="title-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="제목" maxLength={200} />
        <div className="actions">
          <span className="muted small">기준 r{base} · {status}{dirty && !status ? '저장 안 됨' : ''}</span>
          <div className="v3-editor-mode" role="group" aria-label="편집 방식">
            <button type="button" aria-pressed={mode === 'block'} disabled={!block} title={block ? undefined : '블록 편집기를 불러오지 못했습니다'} onClick={() => switchMode('block')}>블록 편집</button>
            <button type="button" aria-pressed={mode === 'markdown'} onClick={() => switchMode('markdown')}>마크다운</button>
          </div>
          {mode === 'markdown' && <label className="check small"><input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} /> 미리보기</label>}
          <label className="btn">이미지·PDF·HTML 첨부<input ref={filePick} type="file" hidden accept={ATTACH_ACCEPT} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} /></label>
          <Button variant="primary" disabled={!writable || saving || !title.trim()} onClick={() => save(base)}>저장 (Ctrl+S)</Button>
          <Button disabled={!writable || saving || !title.trim()} onClick={saveAndPublish} title="저장 후 확정 (Ctrl+Shift+S)" aria-keyshortcuts="Control+Shift+S">저장 후 확정</Button>
          <Button onClick={() => nav(`/docs/${docId}`)}>닫기</Button>
        </div>
      </div>
      {head.data?.ai_delegator && head.data.rev_no === base && <AiRevisionNotice doc={doc.data} revision={head.data}
        tab={head.data.version_no === null ? 'draft' : 'published'} />}
      <LeaseBanner view={editLease.lease} dirty={dirty} onRetry={editLease.retry} onTakeOver={async () => {
        const why = await reason('편집 권한 인수', '지금 편집 중인 사람의 잠금을 가져옵니다. 그 사람의 화면은 읽기 전용으로 바뀌고 저장하지 않은 내용은 그 PC의 임시 저장에 남습니다.', '인수 사유');
        if (!why) return;
        try { await editLease.takeOver(why); toast('편집 권한을 인수했습니다.'); } catch (e) { toast((e as Error).message, 'err'); }
      }} />
      <input className="note-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="저장 메모 (선택) — 무엇을 바꿨나" maxLength={500} />
      <OtherDrafts docId={docId} offeredBase={base} />
      {restoreOffer && (
        <div className="banner info">저장하지 않은 임시 내용이 이 PC에 있습니다.
          <button className="small-btn" onClick={() => { setTitle(restoreOffer.title); setContent(restoreOffer.content); setRestoreOffer(null); setBlockKey((k) => k + 1); }}>불러오기</button>
          <button className="small-btn" onClick={() => { try { localStorage.removeItem(`draft:${uid}:${docId}:${base}`); } catch { /* */ } setRestoreOffer(null); }}>버리기</button>
        </div>
      )}
      {lossy && (
        <div className="banner info">이 기획서에는 블록 편집기가 그대로 보여 주지 못하는 서식(HTML 등)이 있어 마크다운으로 편집합니다.
          <button className="small-btn" onClick={() => switchMode('block', true)}>그래도 블록 편집 (일부 서식이 바뀔 수 있음)</button>
          <button className="small-btn" onClick={() => setLossy(false)}>닫기</button>
        </div>
      )}
      <DocEditor doc={doc.data} markdown={!writable ? (
        <div className="editor a-markdown-editor"><div className="preview v040-readonly" aria-label="읽기 전용 미리보기"><MarkdownView source={content} tableTools={false} /></div></div>
      ) : mode === 'block' && block ? (
        <block.BlockEditor key={blockKey} initial={content} uid={uid} apiRef={blockApi} linkDocs={linkDocs}
          onChange={setContent} onUpload={upload} onPickImage={() => filePick.current?.click()}
          onSheetPaste={(truncated) => toast(truncated ? '표의 행·열 또는 500자를 넘는 셀을 잘라 넣었습니다.' : '시트 내용을 표로 넣었습니다. 글자 그대로 넣으려면 Ctrl+Shift+V.', truncated ? 'err' : 'ok')} />
      ) : <div className={`editor a-markdown-editor${preview ? ' split' : ''}`}>
        <textarea ref={ta} value={content} onChange={(e) => { setContent(e.target.value); docLink.sync(); }} spellCheck={false}
          onClick={docLink.sync} onBlur={docLink.close}
          onPaste={(e) => {
            const pasteAsText = plainPaste.current;
            plainPaste.current = false;
            const f = [...e.clipboardData.files][0];
            if (f) { e.preventDefault(); upload(f); return; }
            // 엑셀·구글 시트에서 복사한 칸은 마크다운 표로 바꿔 넣는다 (Ctrl+Shift+V는 글자 그대로)
            const text = e.clipboardData.getData('text/plain');
            if (!pasteAsText && looksLikeSheet(text)) {
              e.preventDefault();
              const t = tsvToMarkdown(text);
              insert(`\n${t.markdown}\n`);
              toast(t.truncated ? '표의 행·열 또는 500자를 넘는 셀을 잘라 넣었습니다.' : '시트 내용을 표로 넣었습니다. 글자 그대로 넣으려면 Ctrl+Shift+V.', t.truncated ? 'err' : 'ok');
            }
          }}
          onKeyDown={(e) => { docLink.onKeyDown(e); plainPaste.current = e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v'; }}
          onDrop={(e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); upload(f); } }}
          placeholder="마크다운으로 작성하세요. 이미지는 붙여 넣거나 끌어다 놓으면 자동으로 줄여서 첨부됩니다. [[ 를 치면 기획서를 찾아 링크합니다." />
        {docLink.node}
        {preview && <div className="preview"><MarkdownView source={content} tableTools={false} /></div>}
      </div>} />

      {conflict && (
        <ConflictDialog conflict={conflict} docId={docId} mine={{ title, content }}
          onSaveMine={() => save(conflict.headRevNo, { afterConflict: true })}
          onReload={async () => {
            try { await navigator.clipboard.writeText(content); } catch { /* */ }
            toast('내 내용을 클립보드에 복사했습니다. 최신본으로 다시 엽니다.');
            if (draftKey) try { localStorage.removeItem(draftKey); } catch { /* */ }
            setConflict(null); setBase(null); refresh(['document', 'revision']);
          }}
          onClose={() => setConflict(null)} />
      )}
      {blocker.state === 'blocked' && (
        <Modal title="저장하지 않은 변경" onClose={() => blocker.reset()} footer={<>
          <button onClick={() => blocker.reset()}>계속 편집</button>
          <button className="danger" onClick={() => blocker.proceed()}>나가기 (임시 저장 유지)</button></>}>
          저장하지 않은 변경이 있습니다. 나가도 이 PC에 임시 저장된 내용은 다음에 편집할 때 불러올 수 있습니다.
        </Modal>
      )}
    </div>
  );
}

function LeaseBanner({ view, dirty, onRetry, onTakeOver }: {
  view: ReturnType<typeof useDocEditLease>['lease']; dirty: boolean; onRetry: () => void; onTakeOver: () => void;
}) {
  if (view.status === 'pending') return <div className="banner info" role="status">편집 잠금을 확인하는 중… 확인되면 편집할 수 있습니다.</div>;
  if (view.status === 'error') return <div className="banner warn" role="status">편집 잠금을 확인하지 못했습니다. 다른 사람과 동시에 고치지 않도록 주의하세요(저장 충돌은 계속 막힙니다).</div>;
  if (view.status === 'held') return null;
  const who = view.holderName ?? '다른 사용자';
  return <div className="banner warn v040-lease-banner" role="status">
    {view.status === 'lost'
      ? <><b>{who}</b>님이 편집 권한을 가져갔습니다. 읽기 전용으로 바뀌었습니다{dirty ? ' (내 변경은 이 PC에 임시 저장되어 있습니다)' : ''}.</>
      : <><b>{who}</b>님이 이 기획서를 편집 중입니다{view.expiresAt ? ` (잠금 만료 ${fmtDateTime(view.expiresAt)})` : ''}. 읽기 전용으로 엽니다.</>}
    <button className="small-btn" onClick={onRetry}>다시 시도</button>
    <button className="small-btn" onClick={onTakeOver}>편집 권한 인수</button>
  </div>;
}

function ConflictDialog({ conflict, docId, mine, onSaveMine, onReload, onClose }: {
  conflict: Conflict; docId: number; mine: { title: string; content: string };
  onSaveMine: () => void; onReload: () => void; onClose: () => void;
}) {
  const [showDiff, setShowDiff] = useState(false);
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    if (!showDiff || latest !== null) return;
    supabase.from('doc_revisions').select('content').eq('document_id', docId).eq('rev_no', conflict.headRevNo).single()
      .then(({ data }) => setLatest(data?.content ?? ''));
  }, [showDiff, latest, docId, conflict.headRevNo]);
  return (
    <Modal title="다른 사람이 먼저 저장했습니다" onClose={onClose} wide footer={<>
      <button onClick={() => setShowDiff(!showDiff)}>{showDiff ? '비교 닫기' : '최신본과 내 변경 비교'}</button>
      <button onClick={onReload}>내 내용 복사 후 최신본으로 다시 열기</button>
      <button className="primary" onClick={onSaveMine}>내 내용으로 저장</button></>}>
      <p><b>{conflict.savedBy}</b>님이 {fmtDateTime(conflict.savedAt)}에 먼저 저장했습니다 (리비전 {conflict.headRevNo}).</p>
      <p className="small muted">"내 내용으로 저장"을 해도 상대 내용은 이전 리비전에 그대로 남습니다 (유실 없음). 이력에 "충돌 후 저장"으로 표시됩니다.</p>
      {showDiff && (latest === null ? <Loading /> : <DiffView a={latest} b={mine.content} aLabel={`최신 r${conflict.headRevNo}`} bLabel="내 변경" />)}
    </Modal>
  );
}
