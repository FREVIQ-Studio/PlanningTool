import { useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { rpc, select } from '../lib/api';
import { composeBuildExport, ExportTooLarge, type ExportSnapshot } from '../lib/laneA/buildExport';
import { saveExport } from '../lib/native';
import type { Build } from '../lib/types';
import { loadAttachment } from './MarkdownView';
import { useRun, useToast } from './ui';
import { Button, Dialog } from './ui/index';

export function BuildToolbarExtras({ build }: { build: Build }) {
  const { offline, profile } = useAuth();
  const uid = profile?.id;
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ name: string; content: string } | null>(null);
  const [retry, setRetry] = useState<{ snapshot: ExportSnapshot; format: 'md' | 'html' } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const run = useRun();
  const toast = useToast();
  if (!uid || offline) return null;

  const execute = async (format: 'md' | 'html', without?: ExportSnapshot) => {
    if (busy) return;
    setBusy(true);
    setRetry(null);
    try {
      await run(async () => {
        const snapshot = without ?? await rpc<ExportSnapshot | null>('get_build_export', { p_build_id: build.id });
        if (!snapshot) throw new Error('내보낼 빌드를 찾을 수 없습니다.');
        try {
          const result = await composeBuildExport(snapshot, format, {
            revision: (id) => select((s) => s.from('doc_revisions').select('*').eq('id', id).maybeSingle()),
            canvasPng: async (revision) => {
              const { renderPinnedCanvas } = await import('../canvas/buildExport');
              return renderPinnedCanvas(revision.content, uid);
            },
            attachment: async (rev, id) => {
              const reference = await select<{ attachment_id: string } | null>((s) => s.from('revision_attachments')
                .select('attachment_id').eq('revision_id', rev).eq('attachment_id', id).maybeSingle());
              return reference ? loadAttachment(uid, id) : null;
            },
          }, !without);
          if (format === 'html') setPreview({ name: snapshot.build.name, content: result.content });
          else await saveExport(`Build-${snapshot.build.name}.md`, result.content, 'text/markdown;charset=utf-8');
          if (result.missingAttachments || result.missingRevisions) {
            toast(`첨부 ${result.missingAttachments}개 · 고정 기획서 ${result.missingRevisions}개 누락`);
          } else if (format === 'md') toast('Markdown 파일을 저장했습니다.');
        } catch (error) {
          if (error instanceof ExportTooLarge && !without) { setRetry({ snapshot, format }); return; }
          throw error;
        }
      });
    } finally { setBusy(false); }
  };

  return <>
    <Button disabled={busy} onClick={() => void execute('md')}><Download size={16} /> Markdown</Button>
    <Button disabled={busy} onClick={() => void execute('html')}><Download size={16} /> HTML · PDF</Button>
    {retry && <Dialog title="내보내기 용량 초과" onClose={() => setRetry(null)} footer={<>
      <Button onClick={() => setRetry(null)}>취소</Button>
      <Button variant="primary" onClick={() => void execute(retry.format, retry.snapshot)}>첨부 없이 내보내기</Button>
    </>}><p>50MiB를 초과했습니다.</p></Dialog>}
    {preview !== null && <Dialog wide title={`Build ${preview.name} 내보내기 미리보기`} onClose={() => setPreview(null)}
      footer={<><Button onClick={() => frame.current?.contentWindow?.print()}>인쇄 · PDF</Button>
        <Button variant="primary" onClick={() => void run(() =>
          saveExport(`Build-${preview.name}.html`, preview.content, 'text/html;charset=utf-8'), 'HTML 파일을 저장했습니다.')}>HTML 저장</Button></>}>
      <iframe className="a-export-preview" title="빌드 내보내기 미리보기" sandbox="allow-same-origin allow-modals" srcDoc={preview.content} ref={frame} />
    </Dialog>}
  </>;
}
