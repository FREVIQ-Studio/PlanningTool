// 저장 안 된 초안 복구함. 내 계정이 이 PC에 남긴 초안만 보여 주고, 서버에서 지금 볼 수 있는 기획서인지 확인한 뒤에 내용을 연다.
// 최신본은 바꾸지 않는다. 비교해서 복사하거나 버린다.
import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ClipboardCopy, GitCompare, PenLine, Trash2 } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { select } from '../lib/api';
import { listDrafts, removeDraft, type LocalDraft } from '../lib/drafts';
import { fmtDateTime } from '../lib/format';
import type { DocumentRow, Revision } from '../lib/types';
import { DiffView } from '../diff/MarkdownDiff';
import { readable as plainText } from '../scenario/model';
import { ErrorBox, Loading, useAsk, useToast } from '../components/ui';
import { Badge, Button, Card, EmptyState, Segmented } from '../components/ui/index';
import './drafts.css';

const CanvasDiffView = lazy(() => import('../canvas/CanvasDiffView'));

// 오프라인 저장본이 아니라 서버 답만 믿는다
const readDocs = (ids: number[]) => select<DocumentRow[]>((s) => s.from('v_documents').select('*').in('id', ids));

export function DraftsPage() {
  const { profile, offline } = useAuth();
  const uid = profile?.id;
  return uid ? <Drafts key={uid} uid={uid} offline={offline} /> : null;
}

function Drafts({ uid, offline }: { uid: string; offline: boolean }) {
  const [drafts, setDrafts] = useState(() => listDrafts(uid));
  const ids = [...new Set(drafts.map((d) => d.docId))].sort((a, b) => a - b);
  const access = useQuery({
    queryKey: ['draft-access', uid, ids], enabled: ids.length > 0 && !offline, gcTime: 0, staleTime: 0, retry: 1,
    queryFn: () => readDocs(ids),
  });
  const docs = new Map((access.data ?? []).map((d) => [d.id, d] as const));
  const state = offline || access.isError ? 'unknown' : access.isPending ? 'checking' : 'ok';
  return <div className="page doc-drafts">
    <div className="page-head"><div><h1>저장 안 된 초안</h1>
      <p className="muted small">이 PC에서 내 계정으로 고치다가 저장하지 않은 기획서, 캔버스, 시나리오 원고입니다. 여기서는 최신본이 바뀌지 않습니다.</p></div></div>
    {state === 'unknown' && drafts.length > 0 && <div className="banner warn" role="status">서버에 연결되지 않아 지금 볼 수 있는 기획서인지 확인하지 못했습니다. 연결되면 내용이 보입니다.
      {!offline && <button type="button" className="small-btn" onClick={() => void access.refetch()}>다시 확인</button>}</div>}
    {!drafts.length ? <EmptyState>저장 안 된 초안이 없습니다.</EmptyState>
      : state === 'checking' ? <Loading label="접근 권한 확인 중…" />
        : drafts.map((d) => <DraftRow key={d.key} uid={uid} draft={d} doc={docs.get(d.docId)} verified={state === 'ok'} onGone={() => setDrafts(listDrafts(uid))} />)}
  </div>;
}

function DraftRow({ uid, draft, doc, verified, onGone }: { uid: string; draft: LocalDraft; doc?: DocumentRow; verified: boolean; onGone: () => void }) {
  const { canEdit } = useAuth();
  const ask = useAsk();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const readable = verified && !!doc;
  const name = readable ? draft.title || doc.title : `DOC-${draft.docId}`;

  const copy = async () => {
    if (busy || draft.body === null) return;
    setBusy(true);
    try {
      // 화면을 열어 둔 사이 권한이 바뀌었을 수 있어 복사 직전에 다시 확인한다
      if (!(await readDocs([draft.docId])).length) { toast('지금은 볼 수 없는 기획서입니다.', 'err'); return; }
      // 시나리오는 회차·장면 구조를 뺀 글만 복사한다. 구조까지 살리려면 집필 화면에서 복원한다
      await navigator.clipboard.writeText(draft.kind === 'canvas' ? await canvasClipboard(uid, draft.body) : plainText(draft.body));
      toast(draft.kind === 'scenario' ? '원고의 글만 복사했습니다. 회차·장면·메모까지 되살리려면 집필 화면에서 복원하세요.' : draft.kind === 'markdown' ? '초안 본문을 복사했습니다.' : '그림을 복사했습니다. 캔버스 편집 화면에서 Ctrl+V로 붙여 넣으세요.');
    } catch (e) { toast(`복사하지 못했습니다. ${(e as Error).message}`, 'err'); } finally { setBusy(false); }
  };
  const discard = async () => {
    if (!await ask({ title: '초안 버리기', message: `${name}의 저장 안 된 초안을 이 PC에서 지웁니다. 되돌릴 수 없습니다.`, danger: true, confirm: '버리기' })) return;
    if (!removeDraft(draft.key)) toast('초안을 지우지 못했습니다.', 'err');
    onGone();
  };

  return <Card className="doc-draft">
    <div className="doc-draft-head">
      <div>
        <h2>{name}</h2>
        <p className="muted small">DOC-{draft.docId} · {draft.kind === 'canvas' ? '캔버스' : draft.kind === 'scenario' ? '시나리오' : '기획서'} · {draft.at ? `${fmtDateTime(new Date(draft.at).toISOString())}에 임시 저장` : '시각 모름'} · 기준 r{draft.baseRev}</p>
        <div className="row gap wrap">
          {verified && !doc && <Badge tone="danger">지금은 볼 수 없는 기획서</Badge>}
          {doc?.deleted_at && <Badge tone="danger">삭제된 기획서</Badge>}
          {readable && doc.head_rev_no !== draft.baseRev && <Badge tone="warn">그 뒤 r{doc.head_rev_no}까지 저장됨</Badge>}
          {draft.body === null && <Badge tone="danger">읽을 수 없는 초안</Badge>}
        </div>
      </div>
      <div className="actions">
        {readable && draft.body !== null && <>
          <Button aria-expanded={open} onClick={() => setOpen(!open)}><GitCompare size={14} aria-hidden /> {open ? '비교 닫기' : '최신본과 비교'}</Button>
          <Button disabled={busy} onClick={() => void copy()}><ClipboardCopy size={14} aria-hidden /> {draft.kind === 'scenario' ? '글만 복사' : '복사'}</Button>
          {canEdit && !doc.deleted_at && <Link className="btn" to={`/docs/${doc.id}/edit`}><PenLine size={14} aria-hidden /> {draft.kind === 'scenario' ? '집필 화면에서 복원' : '편집 화면'}</Link>}
        </>}
        <Button variant="danger" onClick={() => void discard()}><Trash2 size={14} aria-hidden /> 버리기</Button>
      </div>
    </div>
    {open && readable && <Compare draft={draft} doc={doc} />}
  </Card>;
}

function Compare({ draft, doc }: { draft: LocalDraft; doc: DocumentRow }) {
  const [against, setAgainst] = useState<'head' | 'base'>('head');
  const revNo = against === 'head' ? doc.head_rev_no : draft.baseRev;
  const rev = useQuery({
    queryKey: ['draft-compare', doc.id, revNo], gcTime: 0, staleTime: 0,
    queryFn: () => select<Revision>((s) => s.from('doc_revisions').select('*').eq('document_id', doc.id).eq('rev_no', revNo).single()),
  });
  const label = `${against === 'head' ? '최신' : '고치기 시작한'} r${revNo}`;
  return <div className="doc-draft-compare">
    {doc.head_rev_no !== draft.baseRev && <Segmented label="비교 대상" value={against} onChange={setAgainst}
      options={[{ value: 'head', label: `최신 r${doc.head_rev_no}` }, { value: 'base', label: `고치기 시작한 r${draft.baseRev}` }]} />}
    {rev.error ? <ErrorBox error={rev.error} /> : !rev.data ? <Loading /> : <>
      {rev.data.title !== draft.title && <p className="small">제목: <del>{rev.data.title}</del> → <ins>{draft.title}</ins></p>}
      {draft.kind !== 'canvas' ? <DiffView a={rev.data.content} b={draft.body!} aLabel={label} bLabel="내 초안" />
        : <Suspense fallback={<Loading />}><CanvasDiffView toLabel="내 초안" doc={doc} from={rev.data} to={{ ...rev.data, title: draft.title, content: draft.body! }} /></Suspense>}
    </>}
  </div>;
}

/** 캔버스 편집기가 붙여넣기로 받는 형식 */
async function canvasClipboard(uid: string, json: string): Promise<string> {
  const [{ hydrateScene }, { SupabaseAttachmentStore }] = await Promise.all([import('../canvas/canvasCodec'), import('../canvas/supabaseAttachmentStore')]);
  const scene = await hydrateScene(json, new SupabaseAttachmentStore(uid));
  return JSON.stringify({ type: 'excalidraw/clipboard', elements: scene.elements, files: scene.files });
}
