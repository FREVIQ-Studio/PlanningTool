import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useBacklinks, useMemberName } from '../lib/queries/laneA';
import type { DocSlotProps } from '../lib/types';
import { Badge, Card, EmptyState } from './ui/index';
import { ErrorBox } from './ui';
import { CommentThreads } from './laneA/CommentThreads';
import { Acknowledgment } from './laneA/Acknowledgment';
import { PriorComments } from '../docs/textComments';
import '../styles/laneA/collaboration.css';
import { ReviewPanel } from '../v040/ReviewPanel';
import { DocIssuesCard } from '../v040/SpecHandoff';
import { DataTablePanel } from '../v040/DataTablePanel';
import { MentionedChats } from '../chat/MentionedChats';

export function AiRevisionNotice({ doc, revision, tab }: DocSlotProps) {
  const delegate = useMemberName(revision.ai_delegator);
  if (!revision.ai_delegator) return null;
  return <div className="a-ai-notice" role="note">
    <Badge tone="info">{tab === 'draft' ? `AI 초안 r${revision.rev_no}` : 'AI 작성'}</Badge>
    <span>위임 {delegate.data?.display_name ?? '이름 확인 불가'}</span>
    {revision.change_note && <span className="a-ai-reason">{revision.change_note}</span>}
    {tab === 'draft' && doc.latest_published_rev_id && <Link to={`/docs/${doc.id}/diff?a=${doc.latest_published_rev_id}&b=${revision.id}`}>확정본과 비교</Link>}
  </div>;
}

export function DocExtras({ doc, revision, tab }: DocSlotProps) {
  const { offline } = useAuth();
  const backlinks = useBacklinks(doc.id);
  if (offline) return null;
  return <aside className="a-doc-aside" aria-label="기획서 협업">
    <Card>
      <h2>이 문서를 참조하는 기획서</h2>
      {backlinks.error && <ErrorBox error={backlinks.error} />}
      {backlinks.isSuccess && !backlinks.data.length && <EmptyState>참조하는 기획서가 없습니다.</EmptyState>}
      {backlinks.data && backlinks.data.length > 0 && <ul className="a-link-list">{backlinks.data.map((link) =>
        <li key={`${link.id}:${link.rev_no}`}>
          <Link to={link.version_no ? `/docs/${link.id}/v/${link.version_no}` : `/docs/${link.id}?tab=draft`}>{link.title}</Link>
          <span className="muted"> DOC-{link.id} · {link.version_no ? `v${link.version_no}` : `초안 r${link.rev_no}`}</span>
          {link.target_versions.some(Boolean) && <small className="muted"> · 참조 {link.target_versions.filter(Boolean).map((version) => `v${version}`).join(', ')}</small>}
        </li>)}</ul>}
    </Card>
    <MentionedChats target={{ kind: 'doc', id: doc.id, version: tab === 'published' ? revision.version_no ?? undefined : undefined }} />
    <DocIssuesCard doc={doc} revision={tab === 'published' ? revision : null} />
    {revision.version_no === null && !doc.deleted_at && <ReviewPanel doc={doc} revision={revision} />}
    {tab === 'published' && revision.version_no !== null && !doc.deleted_at && <Acknowledgment revisionId={revision.id} />}
    {tab === 'published' && revision.version_no !== null && doc.kind !== 'canvas' && <DataTablePanel doc={doc} revision={revision} />}
    <CommentThreads key={revision.id} target="revision" id={revision.id} owner={revision.created_by} readOnly={Boolean(doc.deleted_at)} targetName={doc.title} />
    <PriorComments />
  </aside>;
}
