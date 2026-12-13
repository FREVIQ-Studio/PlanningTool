import './initExcalidrawAssets';
import '@excalidraw/excalidraw/index.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router';
import { useUnsavedGuard } from '../lib/unsaved';
import { Excalidraw } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { AlertTriangle, Lock, Save, ShieldAlert } from 'lucide-react';
import type { DocumentRow } from '../lib/types';
import { useAuth } from '../auth/AuthProvider';
import { useRefresh, useRevision } from '../lib/queries';
import { ApiError, rpc } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { emitAppEvent } from '../lib/events';
import { ErrorBox, Loading, useReason, useRun, useToast } from '../components/ui';
import { Badge, Button, Dialog } from '../components/ui/index';
import { usePublishConfirm } from '../components/PublishConfirm';
import { editorSaveKey } from '../lib/editorKeys';
import { ensureKoreanFontsLoaded } from './canvasFonts';
import { hydrateScene, stripScene, syncAndReuploadImages } from './canvasCodec';
import { SupabaseAttachmentStore } from './supabaseAttachmentStore';
import { useDocTheme } from './useDocTheme';
import { useCanvasAutosave } from './canvasDraft';
import { OtherDrafts } from '../docs/OtherDrafts';
import type { AttRef, HydratedScene } from './types';

interface LeaseState {
  acquired: boolean;
  token: string | null;
  generation: number | null;
  expiresAt: string | null;
  holderName: string | null;
}

export default function CanvasEditor({ doc }: { doc: DocumentRow }) {
  const { session, canEdit } = useAuth();
  const uid = session?.user.id ?? '';
  const head = useRevision(doc.head_rev_id);
  const theme = useDocTheme();
  const toast = useToast();
  const reason = useReason();
  const run = useRun();
  const refresh = useRefresh();
  const publishConfirm = usePublishConfirm();
  const nav = useNavigate();

  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  // 창·패널 크기가 바뀌면 Excalidraw가 화면 위치를 다시 잰다 (넓은 화면에서 캔버스가 컨테이너를 꽉 채우도록, v0.3)
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !api || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => api.refresh()); });
    ro.observe(el);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, [api]);
  const [hydrated, setHydrated] = useState<HydratedScene | null>(null);
  const [title, setTitle] = useState(doc.title);
  const [note, setNote] = useState('');
  const [baseRev, setBaseRev] = useState<number>(doc.head_rev_no);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [lease, setLease] = useState<LeaseState>({ acquired: false, token: null, generation: null, expiresAt: null, holderName: null });
  const [conflict, setConflict] = useState<{ reason: string; message: string } | null>(null);

  const ptFilesRef = useRef<Record<string, AttRef>>({});
  const leaseTokenRef = useRef<string | null>(null);
  const storeRef = useRef<SupabaseAttachmentStore | null>(null);
  if (!storeRef.current) storeRef.current = new SupabaseAttachmentStore(uid);

  const draftKey = `canvas-draft:${uid}:${doc.id}:${baseRev}`;
  const autosave = useCanvasAutosave({ api, stage: stageRef, draftKey, docId: doc.id, title, savedTitle: head.data?.title, ptFiles: ptFilesRef, onStatus: setStatus });

  // 1. 초기 장면 hydrate + 한글 폰트 선로드
  useEffect(() => {
    if (!head.data) return;
    let cancelled = false;
    setBaseRev(head.data.rev_no);
    setTitle(head.data.title);
    Promise.all([ensureKoreanFontsLoaded(), hydrateScene(head.data.content, storeRef.current!)])
      .then(([, h]) => {
        if (cancelled) return;
        ptFilesRef.current = h.ptFiles;
        setHydrated(h);
      })
      .catch((e: Error) => {
        if (!cancelled) toast(`캔버스 로드 실패: ${e.message}`, 'err');
      });
    return () => { cancelled = true; };
  }, [head.data, toast]);

  // 2. 편집 임대 획득 + 60초 갱신 + visibilitychange/focus 즉시 갱신 + 이탈 시 해제 (DESIGN-v2 8.4)
  useEffect(() => {
    if (!canEdit) return;
    let cancelled = false;

    const acquire = async () => {
      try {
        const res = await rpc<{
          acquired: boolean; token?: string; generation?: number; expires_at?: string; holder_name?: string;
        }>('acquire_edit_lease', { p_document_id: doc.id, p_client_label: 'desktop' });
        if (cancelled) {
          if (res.acquired && res.token) void rpc('release_edit_lease', { p_document_id: doc.id, p_token: res.token }).catch(() => {});
          return;
        }
        leaseTokenRef.current = res.acquired ? (res.token ?? null) : null;
        setLease({
          acquired: res.acquired,
          token: res.token ?? null,
          generation: res.generation ?? null,
          expiresAt: res.expires_at ?? null,
          holderName: res.holder_name ?? null,
        });
      } catch (e) {
        if (!cancelled) toast((e as Error).message, 'err');
      }
    };

    void acquire();

    const renew = async () => {
      const tok = leaseTokenRef.current;
      if (!tok) return;
      try {
        const res = await rpc<{ status: 'ok' | 'lost'; expires_at?: string; holder_name?: string }>(
          'renew_edit_lease', { p_document_id: doc.id, p_token: tok },
        );
        if (cancelled) return;
        if (res.status === 'lost') {
          leaseTokenRef.current = null;
          setLease((prev) => ({ ...prev, acquired: false, token: null, holderName: res.holder_name ?? prev.holderName }));
          setConflict({ reason: 'lease_lost', message: `${res.holder_name ?? '다른 사용자'}님이 편집 권한을 인수했습니다. 로컬 초안은 보존됩니다.` });
        } else {
          setLease((prev) => ({ ...prev, expiresAt: res.expires_at ?? prev.expiresAt }));
        }
      } catch { /* 오프라인 일시 실패는 다음 주기에 재시도 */ }
    };

    const timer = window.setInterval(() => void renew(), 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void renew(); };
    const onFocus = () => void renew();
    const onBeforeUnload = () => {
      const tok = leaseTokenRef.current;
      if (tok) void rpc('release_edit_lease', { p_document_id: doc.id, p_token: tok }).catch(() => {});
    };

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('beforeunload', onBeforeUnload);
      const tok = leaseTokenRef.current;
      leaseTokenRef.current = null;
      if (tok) void rpc('release_edit_lease', { p_document_id: doc.id, p_token: tok }).catch(() => {});
    };
  }, [doc.id, canEdit, toast]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !saving && currentLocation.pathname !== nextLocation.pathname);
  useUnsavedGuard(dirty, `캔버스 '${title || '제목 없음'}'`);

  const takeOver = async () => {
    const why = await reason('편집 권한 인수', '다른 창이나 사용자의 편집 임대를 인수합니다. 이전 편집자의 저장은 차단됩니다.', '인수 사유');
    if (!why) return;
    const res = await run(() => rpc<{ acquired: boolean; token: string; generation: number; expires_at: string }>(
      'take_over_edit_lease', { p_document_id: doc.id, p_reason: why, p_client_label: 'desktop' },
    ), '편집 권한을 인수했습니다.');
    if (res?.token) {
      leaseTokenRef.current = res.token;
      setLease({ acquired: true, token: res.token, generation: res.generation, expiresAt: res.expires_at, holderName: null });
      setConflict(null);
    }
  };

  const buildStrippedJson = useCallback(async () => {
    if (!api) throw new Error('캔버스가 아직 준비되지 않았습니다.');
    const rawElements = api.getSceneElements();
    const rawFiles = api.getFiles();
    const synced = await syncAndReuploadImages(rawElements, rawFiles, doc.id, ptFilesRef.current, storeRef.current!);
    ptFilesRef.current = synced.ptFiles;
    const stripped = stripScene(synced.elements, api.getAppState(), synced.ptFiles, doc.id);
    if (synced.reuploadedCount > 0) {
      toast(`다른 문서의 이미지 ${synced.reuploadedCount}장을 이 문서 첨부로 재업로드했습니다.`);
    }
    return stripped.json;
  }, [api, doc.id, toast]);

  const save = useCallback(async () => {
    if (!api || !lease.acquired || !leaseTokenRef.current || saving) return null;
    setSaving(true);
    setStatus('저장 중…');
    const sign = autosave.snapshot();
    try {
      const json = await buildStrippedJson();
      const mine = autosave.claim();
      if (mine) try { localStorage.setItem(draftKey, JSON.stringify({ title, json, at: Date.now() })); } catch { /* 무시 */ }
      const res = await rpc<{ rev_no: number; unchanged: boolean }>('save_document_v2', {
        p: {
          id: doc.id,
          base_rev_no: baseRev,
          title: title.trim(),
          content: json,
          change_note: note.trim() || null,
          lease_token: leaseTokenRef.current,
        },
      });
      if (mine) try { localStorage.removeItem(draftKey); } catch { /* 무시 */ }
      autosave.saved(sign);
      setBaseRev(res.rev_no);
      setDirty(false);
      setNote('');
      setStatus(res.unchanged ? '변경 없음' : `저장됨 (r${res.rev_no})`);
      toast(res.unchanged ? '바뀐 내용이 없습니다.' : `캔버스를 저장했습니다 (r${res.rev_no}).`);
      if (!res.unchanged) emitAppEvent({ type: 'doc:saved', docId: doc.id, revNo: res.rev_no });
      refresh(['document', 'revision']);
      return res.rev_no;
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'PT409') {
        const rsn = String(err.detail?.reason ?? 'stale_base');
        setConflict({ reason: rsn, message: err.message });
      } else {
        setStatus('저장 실패');
        toast(err.message, 'err');
      }
      return null;
    } finally {
      setSaving(false);
    }
  }, [api, lease.acquired, saving, buildStrippedJson, autosave.snapshot, autosave.saved, autosave.claim, draftKey, title, doc.id, baseRev, note, toast, refresh]);

  const saveAndPublish = async () => {
    const rev = dirty ? await save() : baseRev;
    if (rev === null) return;
    if (await publishConfirm({ docId: doc.id, revNo: rev, nextVersion: (doc.latest_version_no ?? 0) + 1, ai: false })) {
      nav(`/docs/${doc.id}`);
    }
  };

  const publishRef = useRef(saveAndPublish);
  publishRef.current = saveAndPublish;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = editorSaveKey(e);
      if (!action) return;
      e.preventDefault();
      if (!lease.acquired || saving || document.querySelector('dialog[open]')) return;
      // Ctrl+S 저장, Ctrl+Shift+S 저장 후 확정 (v0.3.4)
      if (action === 'publish') { if (title.trim()) void publishRef.current(); }
      else void save();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lease.acquired, saving, save, title]);

  if (head.isLoading || !hydrated) return <Loading label="캔버스 편집기 준비 중…" />;
  if (head.error) return <ErrorBox error={head.error} />;

  return (
    <div className="page b-canvas-shell">
      <div className="crumbs"><Link to="/docs">기획서</Link> › <Link to={`/docs/${doc.id}`}>{doc.title}</Link> › 캔버스 편집</div>
      <div className="b-canvas-toolbar">
        <div className="row gap">
          <input className="b-canvas-title" value={title} disabled={!lease.acquired} onChange={(e) => { setTitle(e.target.value); setDirty(true); autosave.mark(); }} maxLength={200} aria-label="캔버스 제목" />
          <input value={note} disabled={!lease.acquired} onChange={(e) => setNote(e.target.value)} placeholder="저장 메모 (선택)" style={{ width: 180 }} maxLength={500} />
          <span className="muted small">r{baseRev}{status ? ` · ${status}` : ''}{dirty ? ' · 수정됨' : ''}</span>
        </div>
        <div className="row gap">
          {lease.acquired ? (
            <Badge tone="ok">편집 임대 중 (세대 #{lease.generation})</Badge>
          ) : (
            <>
              <Badge tone="warn"><Lock size={12} /> {lease.holderName ? `${lease.holderName}님 편집 중` : '읽기 전용'}</Badge>
              {canEdit && <Button onClick={takeOver}><ShieldAlert size={14} /> 편집 권한 인수</Button>}
            </>
          )}
          <Button variant="primary" disabled={!lease.acquired || saving || !title.trim()} onClick={() => void save()}>
            <Save size={14} /> 저장 (Ctrl+S)
          </Button>
          <Button disabled={!lease.acquired || saving || !title.trim()} onClick={() => void saveAndPublish()} title="저장 후 확정 (Ctrl+Shift+S)" aria-keyshortcuts="Control+Shift+S">저장 후 확정</Button>
          <Button onClick={() => nav(`/docs/${doc.id}`)}>닫기</Button>
        </div>
      </div>

      {!lease.acquired && lease.holderName && (
        <div className="banner warn">
          <AlertTriangle size={14} /> <b>{lease.holderName}</b>님이 편집 중입니다{lease.expiresAt ? ` (만료 ${fmtDateTime(lease.expiresAt)})` : ''}. 읽기 전용으로 표시되며, 필요 시 [편집 권한 인수]를 사용하세요.
        </div>
      )}

      <OtherDrafts docId={doc.id} />
      <div className="b-canvas-stage" ref={stageRef}>
        <Excalidraw
          excalidrawAPI={(a) => setApi(a)}
          viewModeEnabled={!lease.acquired}
          theme={theme}
          initialData={{
            elements: hydrated.elements,
            appState: { ...hydrated.appState, theme },
            files: hydrated.files,
            scrollToContent: true,
          }}
          onChange={() => { if (lease.acquired) { setDirty(true); autosave.mark(); } }}
          UIOptions={{
            canvasActions: { loadScene: false, toggleTheme: false },
            tools: { image: true },
          }}
        />
      </div>

      {conflict && (
        <Dialog
          title={conflict.reason === 'lease_lost' ? '편집 임대가 해제되었습니다' : '다른 사람이 먼저 저장했습니다'}
          onClose={() => setConflict(null)}
          footer={<>
            <Button onClick={async () => {
              try {
                const json = await buildStrippedJson();
                await navigator.clipboard.writeText(json);
                toast('현재 캔버스 JSON을 클립보드에 복사했습니다.');
              } catch (e) { toast((e as Error).message, 'err'); }
            }}>로컬 초안 복사</Button>
            <Button onClick={() => nav(`/docs/${doc.id}/revisions`)}>리비전 비교</Button>
            <Button variant="primary" onClick={() => { setConflict(null); setDirty(false); refresh(['document', 'revision']); nav(0); }}>최신본 다시 열기</Button>
          </>}
        >
          <p>{conflict.message}</p>
          <p className="small muted">작업 내용은 이 PC에 임시 저장되어 있습니다. 클립보드로 복사하거나 최신본을 다시 연 뒤 반영하세요.</p>
        </Dialog>
      )}

      {blocker.state === 'blocked' && (
        <Dialog
          title="저장하지 않은 변경"
          onClose={() => blocker.reset()}
          footer={<>
            <Button onClick={() => blocker.reset()}>계속 편집</Button>
            <Button variant="danger" onClick={() => blocker.proceed()}>나가기</Button>
          </>}
        >
          저장하지 않은 캔버스 변경이 있습니다. 나가면 편집 임대가 해제됩니다.
        </Dialog>
      )}
    </div>
  );
}
