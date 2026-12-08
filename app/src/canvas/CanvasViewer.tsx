import './initExcalidrawAssets';
import '@excalidraw/excalidraw/index.css';
import { useEffect, useMemo, useState } from 'react';
import { Excalidraw } from '@excalidraw/excalidraw';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import type { CommentRow, DocSlotProps } from '../lib/types';
import { useAuth } from '../auth/AuthProvider';
import { select } from '../lib/api';
import { saveExport } from '../lib/native';
import { useToast, Loading, ErrorBox } from '../components/ui';
import { Badge, Button } from '../components/ui/index';
import { ensureKoreanFontsLoaded } from './canvasFonts';
import { hydrateScene } from './canvasCodec';
import { exportSceneToPngBlob, exportSceneToSvg } from './canvasExport';
import { SupabaseAttachmentStore } from './supabaseAttachmentStore';
import { useDocTheme } from './useDocTheme';
import type { HydratedScene } from './types';

export default function CanvasViewer({ doc, revision }: DocSlotProps) {
  const { profile } = useAuth();
  const theme = useDocTheme();
  const toast = useToast();
  const [scene, setScene] = useState<HydratedScene | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pinsQ = useQuery({
    queryKey: ['canvas-pins', revision.id],
    queryFn: () => select<CommentRow[]>((s) =>
      s.from('comments')
        .select('id, target_type, target_id, parent_id, kind, body, anchor, resolved_at, resolved_by, created_at, created_by, edited_at, deleted_at')
        .eq('target_type', 'revision')
        .eq('target_id', revision.id)
        .is('deleted_at', null)
        .not('anchor', 'is', null)
        .order('id')),
  });

  useEffect(() => {
    let cancelled = false;
    setErr(null);
    setScene(null);
    const store = new SupabaseAttachmentStore(profile?.id ?? '');
    Promise.all([ensureKoreanFontsLoaded(), hydrateScene(revision.content, store)])
      .then(([, hydrated]) => { if (!cancelled) setScene(hydrated); })
      .catch((e: Error) => { if (!cancelled) setErr(e.message); });
    return () => { cancelled = true; };
  }, [revision.id, revision.content, profile?.id]);

  const elementIds = useMemo(() => new Set((scene?.elements ?? []).map((e) => e.id)), [scene]);
  const pins = pinsQ.data ?? [];
  const attachedPins = pins.filter((p) => !p.anchor?.element_id || elementIds.has(p.anchor.element_id));
  const detachedPins = pins.filter((p) => p.anchor?.element_id && !elementIds.has(p.anchor.element_id));

  const exportSvg = async () => {
    if (!scene || busy) return;
    setBusy(true);
    try {
      const res = await exportSceneToSvg(scene.elements, { ...scene.appState, theme }, scene.files);
      await saveExport(`DOC-${doc.id}-r${revision.rev_no}.svg`, res.svgString, 'image/svg+xml');
      toast('SVG로 내보냈습니다.');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const exportPng = async () => {
    if (!scene || busy) return;
    setBusy(true);
    try {
      const blob = await exportSceneToPngBlob(scene.elements, { ...scene.appState, theme }, scene.files);
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = u;
      a.download = `DOC-${doc.id}-r${revision.rev_no}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(u), 10_000);
      toast('PNG로 내보냈습니다.');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const printCanvas = async () => {
    if (!scene || busy) return;
    setBusy(true);
    try {
      const blob = await exportSceneToPngBlob(scene.elements, { ...scene.appState, theme }, scene.files);
      const u = URL.createObjectURL(blob);
      const win = window.open('', '_blank');
      if (win) {
        const img = win.document.createElement('img');
        img.src = u;
        img.style.maxWidth = '100%';
        img.onload = () => { win.print(); setTimeout(() => URL.revokeObjectURL(u), 30_000); };
        win.document.body.appendChild(img);
      } else {
        URL.revokeObjectURL(u);
      }
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  if (err) return <ErrorBox error={`캔버스를 열 수 없습니다: ${err}`} />;
  if (!scene) return <Loading label="캔버스 불러오는 중…" />;

  return (
    <div>
      <div className="b-canvas-toolbar" style={{ marginBottom: 10 }}>
        <div className="row gap">
          <Badge tone="info">캔버스</Badge>
          <span className="muted small">요소 {scene.elements.length}개 · 이미지 {Object.keys(scene.ptFiles).length}장</span>
          {pins.length > 0 && <Badge>핀 댓글 {pins.length}개</Badge>}
        </div>
        <div className="row gap">
          <Button disabled={busy} onClick={exportSvg}><Download size={14} /> SVG</Button>
          <Button disabled={busy} onClick={exportPng}><Download size={14} /> PNG</Button>
          <Button disabled={busy} onClick={printCanvas}><Printer size={14} /> 인쇄</Button>
        </div>
      </div>

      <div className="b-canvas-viewer-box">
        <Excalidraw
          key={`${revision.id}-${theme}`}
          viewModeEnabled
          theme={theme}
          initialData={{
            elements: scene.elements,
            appState: { ...scene.appState, theme },
            files: scene.files,
            scrollToContent: true,
          }}
          UIOptions={{
            canvasActions: { loadScene: false, export: false, saveAsImage: false, toggleTheme: false },
          }}
        />
        {attachedPins.map((p, idx) => (
          <div
            key={p.id}
            className={`b-pin-dot${p.resolved_at ? ' b-pin-resolved' : ''}`}
            style={{ left: `${Math.min(Math.max(p.anchor!.x, 5), 95)}%`, top: `${Math.min(Math.max(p.anchor!.y, 5), 95)}%` }}
            title={p.body}
          >
            {idx + 1}
          </div>
        ))}
      </div>

      {detachedPins.length > 0 && (
        <div className="banner info" style={{ marginTop: 8 }}>
          요소가 삭제되어 위치가 분리된 핀 댓글 {detachedPins.length}개: {detachedPins.map((p) => p.body).join(' / ')}
        </div>
      )}
    </div>
  );
}
