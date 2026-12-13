import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Bell, BellOff, Copy, ExternalLink, Link2, RefreshCw, Trash2 } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useBuildItems, useBuilds, useChangeLog, useDocuments } from '../lib/queries';
import {
  ISSUE_PRIORITY_LABEL,
  ISSUE_STATUS_LABEL,
  ISSUE_TYPE_LABEL,
  useInvalidateLaneB,
  useIssue,
  useIssueComments,
  useIssueSpecLinks,
  useMembers,
} from '../lib/queries/laneB';
import { rpc } from '../lib/api';
import { DISCIPLINE, fmtDateTime } from '../lib/format';
import { shareText } from '../lib/shareCode';
import { ShareToChatButton } from '../chat/ShareToChat';
import type { IssueStatus } from '../lib/types';
import { ErrorBox, Loading, useRun, useToast } from '../components/ui';
import { Badge, Button, Drawer, Segmented } from '../components/ui/index';
import { MarkdownView } from '../components/MarkdownView';
import { useConfirmDelete } from '../v3/deleteFlow';
import { encodeMentions } from '../v3/Mention';
import { Composer } from '../v055/Composer';
import { MessageList } from '../v055/MessageList';
import { shortName } from '../v055/names';
import { ISSUE_ACCEPT, stripImageRefs, uploadIssueImage, useIssueImageDrop } from '../lib/issueAttachments';
import { ShotTray } from '../shots/ShotTray';
import { addShots, keepUploaded, uploadShots, type Shot } from '../shots/shots';
import { AttachmentThumbs } from '../v040/AttachmentThumbs';
import { IssueDependencies } from '../v040/IssueDependencies';
import { useRecordRecent } from '../v040/useRecent';
import { IssueDocSide } from '../docs/IssueDocSide';
import { MentionedChats } from '../chat/MentionedChats';

const VALID_NEXT: Record<IssueStatus, IssueStatus[]> = {
  todo: ['todo', 'in_progress', 'done', 'canceled'],
  in_progress: ['in_progress', 'todo', 'review', 'done', 'canceled'],
  review: ['review', 'in_progress', 'done', 'canceled'],
  done: ['done', 'todo'],
  canceled: ['canceled', 'todo'],
};

export function IssueDrawer({ issueId, onClose }: { issueId: number; onClose: () => void }) {
  const { profile, canEdit, canParticipate, isAdmin } = useAuth();
  const issueQ = useIssue(issueId);
  const specsQ = useIssueSpecLinks(issueId);
  const commentsQ = useIssueComments(issueId);
  const historyQ = useChangeLog({ limit: 50 });
  const builds = useBuilds();
  const items = useBuildItems(issueQ.data?.build_id);
  const docs = useDocuments();
  const members = useMembers();
  // v0.5.0: AI도 멘션할 수 있다(멘션된 AI만 알림을 받는다)
  const mentionable = (members.data ?? []).filter((m) => m.status === 'active');
  const run = useRun();
  const confirmDelete = useConfirmDelete();
  const toast = useToast();
  const invalidate = useInvalidateLaneB();

  const issue = issueQ.data;
  useRecordRecent(issue ? { kind: 'issue', path: `/issues/${issue.id}`, title: issue.title, sub: `ISSUE-${issue.id}` } : null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [labelsRaw, setLabelsRaw] = useState('');
  const [extUrl, setExtUrl] = useState('');
  const [extKey, setExtKey] = useState('');
  const [editingDesc, setEditingDesc] = useState(false);
  const [tab, setTab] = useState<'comments' | 'history'>('comments');
  const [commentBody, setCommentBody] = useState('');
  const [mentionPicks, setMentionPicks] = useState<Record<string, string>>({});
  const [linkDocId, setLinkDocId] = useState('');
  // 붙인 첨부는 저장·보내기 전까지 올리지 않는다. 그 사이에 번호·화살표를 표시하거나 뺄 수 있다.
  const [descShots, setDescShots] = useState<Shot[]>([]);
  const [commentShots, setCommentShots] = useState<Shot[]>([]);
  const [sending, setSending] = useState(false);
  const descDrop = useIssueImageDrop({ issueId: null, onFiles: (f) => setDescShots((s) => addShots(s, f)), onError: (m) => toast(m, 'err') });
  const commentDrop = useIssueImageDrop({ issueId: null, onFiles: (f) => setCommentShots((s) => addShots(s, f)), onError: (m) => toast(m, 'err') });
  // 첨부를 올리고 글 끝에 붙인 본문을 돌려준다. 실패해도 이미 올린 것은 목록에 남아 다시 올리지 않는다.
  const withShots = async (body: string, shots: Shot[], set: (f: (s: Shot[]) => Shot[]) => void) => {
    const refs = await uploadShots(shots, (f) => uploadIssueImage(issueId, f), (key, md) => set((s) => keepUploaded(s, key, md)));
    return refs.length ? [body.trimEnd(), ...refs].filter(Boolean).join('\n') : body;
  };

  useEffect(() => {
    if (!issue) return;
    setTitle(issue.title);
    setDescription(issue.description);
    setLabelsRaw(issue.labels.join(', '));
    setExtUrl(issue.external_url ?? '');
    setExtKey(issue.external_key ?? '');
  }, [issue]);

  if (issueQ.isLoading) return <Drawer title={`ISSUE-${issueId}`} wide onClose={onClose}><Loading /></Drawer>;
  if (issueQ.error || !issue) return <Drawer title={`ISSUE-${issueId}`} wide onClose={onClose}><ErrorBox error={issueQ.error ?? '이슈를 찾을 수 없습니다.'} /></Drawer>;

  const frozen = issue.build_status === 'done' || issue.build_status === 'archived';
  const isOwner = profile?.id === issue.assignee_id || profile?.id === issue.reporter_id;
  const canEditFields = !frozen && canParticipate && (canEdit || isOwner);
  const canMove = !frozen && canParticipate && (canEdit || isOwner || issue.assignee_id === null);
  const canDelete = isAdmin || (!frozen && canParticipate && (canEdit || (profile?.id === issue.reporter_id && issue.status === 'todo')));
  const activeHumans = (members.data ?? []).filter((m) => m.status === 'active' && !m.is_ai);
  const writableBuilds = (builds.data ?? []).filter((b) => b.status === 'planned' || b.status === 'active');
  const buildItems = items.data ?? [];
  const publishedDocs = (docs.data ?? []).filter((d) => !d.deleted_at && d.latest_published_rev_id !== null);
  const issueHistory = (historyQ.data ?? []).filter((h) => h.entity_type === 'issue' && h.entity_id === String(issue.id));

  const patch = async (p: Record<string, unknown>, msg = '수정했습니다.') => {
    const res = await run(() => rpc('update_issue', {
      p_id: issue.id, p_expected_version: issue.version, p_patch: p, p_reason: null,
    }), msg);
    if (res !== undefined) invalidate(issue.id);
    return res !== undefined;
  };
  const saveDescription = async () => {
    setSending(true);
    const next = await run(() => withShots(description, descShots, setDescShots));
    const ok = next !== undefined && await patch({ description: next });
    setSending(false);
    if (ok) { setDescShots([]); setEditingDesc(false); }
  };

  const changeStatus = async (status: IssueStatus) => {
    if (status === issue.status) return;
    const res = await run(() => rpc('move_issue', {
      p_id: issue.id, p_expected_version: issue.version, p_status: status, p_after_id: null, p_before_id: null,
    }), `상태를 ${ISSUE_STATUS_LABEL[status]}(으)로 바꿨습니다.`);
    if (res !== undefined) invalidate(issue.id);
  };

  const changeBuild = async (nextBuildId: number | null, nextItemId: number | null) => {
    const res = await run(() => rpc('set_issue_build', {
      p_id: issue.id, p_expected_version: issue.version, p_build_id: nextBuildId, p_item_id: nextItemId, p_reason: null,
    }), '빌드·항목을 변경했습니다.');
    if (res !== undefined) invalidate(issue.id);
  };

  const toggleWatch = async () => {
    const res = await run(() => rpc('watch_issue', { p_issue_id: issue.id, p_watch: !issue.is_watching }),
      issue.is_watching ? '감시를 해제했습니다.' : '이슈를 감시합니다.');
    if (res !== undefined) invalidate(issue.id);
  };

  const remove = async () => {
    if (await confirmDelete('issue', issue.id, `ISSUE-${issue.id} ${issue.title}`)) { invalidate(issue.id); onClose(); }
  };

  const linkSpec = async () => {
    if (!linkDocId) return;
    const res = await run(() => rpc('link_issue_spec', {
      p_issue_id: issue.id, p_expected_version: issue.version, p_document_id: Number(linkDocId),
    }), '기획서를 연결했습니다.');
    if (res !== undefined) { setLinkDocId(''); invalidate(issue.id); }
  };

  const addComment = async () => {
    if ((!commentBody.trim() && !commentShots.length) || sending) return;
    setSending(true);
    const res = await run(async () => rpc('add_comment', {
      p_target_type: 'issue', p_target_id: issue.id, p_kind: 'comment', p_parent_id: null, p_anchor: null,
      p_body: await withShots(encodeMentions(commentBody.trim(), mentionable, mentionPicks), commentShots, setCommentShots),
    }), '댓글을 달았습니다.');
    setSending(false);
    if (res !== undefined) { setCommentBody(''); setCommentShots([]); setMentionPicks({}); invalidate(issue.id); }
  };

  const nextStatuses = VALID_NEXT[issue.status].filter((s) => {
    if ((issue.status === 'done' || issue.status === 'canceled') && s === 'todo') {
      return canEdit || profile?.id === issue.reporter_id;
    }
    return true;
  });

  return (
    <Drawer
      title={`ISSUE-${issue.id}`}
      wide
      onClose={onClose}
      footer={<>
        <Button onClick={() => { navigator.clipboard.writeText(shareText(issue.title, { kind: 'issue', id: issue.id })); toast('공유 코드를 복사했습니다.'); }}>
          <Copy size={14} /> 코드 복사
        </Button>
        <ShareToChatButton title={issue.title} target={{ kind: 'issue', id: issue.id }} />
        {canParticipate && (
          <Button onClick={toggleWatch}>
            {issue.is_watching ? <><BellOff size={14} /> 감시 해제 ({issue.watcher_count})</> : <><Bell size={14} /> 감시 ({issue.watcher_count})</>}
          </Button>
        )}
        {canDelete && <Button variant="danger" onClick={remove}><Trash2 size={14} /> 삭제</Button>}
        <Button variant="primary" onClick={onClose}>닫기</Button>
      </>}
    >
      <IssueDocSide issue={issue} specs={specsQ.data ?? []}>
      {frozen && <div className="banner warn">완료·보관된 빌드의 이슈는 수정할 수 없습니다.</div>}
      {issue.assignee_status && issue.assignee_status !== 'active' && (
        <div className="banner err"><AlertTriangle size={14} /> 담당자({issue.assignee_name})가 비활성 상태입니다. 담당자를 교체하세요.</div>
      )}

      <div style={{ marginBottom: 12 }}>
        {canEditFields ? (
          <input
            className="title-input"
            style={{ width: '100%' }}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => { if (title.trim() && title.trim() !== issue.title) void patch({ title: title.trim() }); }}
            maxLength={200}
            aria-label="이슈 제목"
          />
        ) : <h2>{issue.title}</h2>}
        <div className="muted small" style={{ marginTop: 4 }}>
          보고자: {issue.reporter_name ?? '–'} · 생성 {fmtDateTime(issue.created_at)} · v{issue.version}
          {issue.closed_at && ` · 종료 ${fmtDateTime(issue.closed_at)}`}
        </div>
      </div>

      <div className="b-issue-fields">
        <label className="field"><span>상태</span>
          <select value={issue.status} disabled={!canMove} onChange={(e) => void changeStatus(e.target.value as IssueStatus)}>
            {nextStatuses.map((s) => <option key={s} value={s}>{ISSUE_STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <label className="field"><span>우선순위</span>
          <select value={issue.priority} disabled={!canEditFields} onChange={(e) => void patch({ priority: e.target.value })}>
            {Object.entries(ISSUE_PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field"><span>종류</span>
          <select value={issue.type} disabled={!canEditFields} onChange={(e) => void patch({ type: e.target.value })}>
            {Object.entries(ISSUE_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field"><span>담당자</span>
          <select
            value={issue.assignee_id ?? ''}
            disabled={frozen || !canParticipate || (!canEdit && issue.assignee_id !== null && issue.assignee_id !== profile?.id)}
            onChange={(e) => void patch({ assignee_id: e.target.value || null })}
          >
            <option value="">미배정</option>
            {canEdit
              ? activeHumans.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)
              : profile && <option value={profile.id}>{profile.display_name} (나)</option>}
          </select>
        </label>
        <label className="field"><span>빌드</span>
          <select value={issue.build_id ?? ''} disabled={frozen || !canEdit} onChange={(e) => void changeBuild(e.target.value ? Number(e.target.value) : null, null)}>
            <option value="">백로그</option>
            {writableBuilds.map((b) => <option key={b.id} value={b.id}>Build {b.name}</option>)}
          </select>
        </label>
        <label className="field"><span>연결 항목</span>
          <select value={issue.item_id ?? ''} disabled={frozen || !canEdit || !issue.build_id} onChange={(e) => void changeBuild(issue.build_id, e.target.value ? Number(e.target.value) : null)}>
            <option value="">없음</option>
            {buildItems.map((it) => <option key={it.id} value={it.id}>ITEM-{it.id} {it.title}</option>)}
          </select>
        </label>
        <label className="field"><span>직군</span>
          <select value={issue.discipline ?? ''} disabled={frozen || !canEdit} onChange={(e) => void patch({ discipline: e.target.value || null })}>
            <option value="">미지정</option>
            {Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field"><span>마감일</span>
          <input type="date" value={issue.due_date ?? ''} disabled={!canEditFields} onChange={(e) => void patch({ due_date: e.target.value || null })} />
        </label>
        <label className="field"><span>라벨 (쉼표 구분)</span>
          <input
            value={labelsRaw}
            disabled={!canEditFields}
            onChange={(e) => setLabelsRaw(e.target.value)}
            onBlur={() => {
              const next = labelsRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
              if (next.join(',') !== issue.labels.join(',')) void patch({ labels: next });
            }}
          />
        </label>
        <label className="field"><span>외부 이슈 (키 / HTTPS URL)</span>
          <div className="row gap">
            <input style={{ width: 90 }} placeholder="JIRA-1" value={extKey} disabled={!canEditFields} onChange={(e) => setExtKey(e.target.value)}
              onBlur={() => { if ((extKey.trim() || null) !== issue.external_key) void patch({ external_key: extKey.trim() || null }); }} />
            <input placeholder="https://…" value={extUrl} disabled={!canEditFields} onChange={(e) => setExtUrl(e.target.value)}
              onBlur={() => { if ((extUrl.trim() || null) !== issue.external_url) void patch({ external_url: extUrl.trim() || null }); }} />
            {issue.external_url && <a href={issue.external_url} target="_blank" rel="noreferrer" title="외부 이슈 열기"><ExternalLink size={15} /></a>}
          </div>
        </label>
      </div>

      {/* 설명 */}
      <div className="b-issue-section">
        <div className="page-head">
          <h3>설명</h3>
          {canEditFields && <Button disabled={sending} onClick={() => { setDescShots([]); setEditingDesc((v) => !v); }}>{editingDesc ? '취소' : '편집'}</Button>}
        </div>
        {editingDesc ? (
          <div>
            <div className={`v040-dropzone${descDrop.over ? ' v040-drop-over' : ''}`} {...descDrop.bind}>
              <textarea rows={5} style={{ width: '100%' }} value={description} onChange={(e) => setDescription(e.target.value)} />
              <small className="muted">{sending ? '올리는 중…' : '스크린샷은 Ctrl+V로 붙이거나 끌어 놓으세요. HTML 파일도 끌어 놓을 수 있습니다. 첨부는 저장할 때 올립니다.'}</small>
            </div>
            <ShotTray shots={descShots} onChange={setDescShots} busy={sending} label="설명에 올릴 첨부" />
            <div className="row gap" style={{ marginTop: 8 }}>
              <Button variant="primary" disabled={sending} onClick={() => void saveDescription()}>저장</Button>
            </div>
          </div>
        ) : description ? <MarkdownView source={description} tableTools={false} /> : <p className="muted small">설명이 없습니다.</p>}
      </div>

      {/* 확정 기획서 연결 */}
      <div className="b-issue-section">
        <h3 className="row gap"><Link2 size={15} /> 연결된 확정 기획서</h3>
        {(specsQ.data ?? []).map((sp) => {
          const itemMismatch = issue.item_document_id === sp.document_id && issue.item_pinned_revision_id && issue.item_pinned_revision_id !== sp.revision_id;
          return (
            <div key={sp.document_id} className="b-spec-row">
              <div>
                <Link to={`/docs/${sp.document_id}/v/${sp.linked_version_no ?? 1}`}>
                  DOC-{sp.document_id} {sp.document_title} <b>v{sp.linked_version_no}</b>
                </Link>
                {sp.is_outdated && <Badge tone="warn">최신 v{sp.latest_version_no}</Badge>}
                {itemMismatch && (
                  <div className="small" style={{ color: 'var(--warn)', marginTop: 2 }}>
                    항목 기준 v{issue.item_pinned_version_no} / 이슈 연결 v{sp.linked_version_no}
                  </div>
                )}
              </div>
              {canEdit && !frozen && (
                <div className="row gap">
                  {sp.is_outdated && (
                    <Button onClick={async () => {
                      const r = await run(() => rpc('repin_issue_spec', { p_issue_id: issue.id, p_expected_version: issue.version, p_document_id: sp.document_id }), '최신 버전으로 재고정했습니다.');
                      if (r !== undefined) invalidate(issue.id);
                    }}><RefreshCw size={13} /> 재고정</Button>
                  )}
                  <Button variant="danger" onClick={async () => {
                    const r = await run(() => rpc('unlink_issue_spec', { p_issue_id: issue.id, p_expected_version: issue.version, p_document_id: sp.document_id }), '연결을 해제했습니다.');
                    if (r !== undefined) invalidate(issue.id);
                  }}>해제</Button>
                </div>
              )}
            </div>
          );
        })}
        {(specsQ.data ?? []).length === 0 && <p className="muted small">연결된 확정 기획서가 없습니다.</p>}
        {canEdit && !frozen && (
          <div className="row gap" style={{ marginTop: 8 }}>
            <select value={linkDocId} onChange={(e) => setLinkDocId(e.target.value)} style={{ flex: 1 }}>
              <option value="">확정 기획서 선택…</option>
              {publishedDocs.map((d) => <option key={d.id} value={d.id}>DOC-{d.id} {d.title} (v{d.latest_version_no})</option>)}
            </select>
            <Button variant="primary" disabled={!linkDocId} onClick={linkSpec}>연결</Button>
          </div>
        )}
      </div>

      <IssueDependencies issueId={issue.id} editable={canEditFields} />
      <MentionedChats target={{ kind: 'issue', id: issue.id }} frame="section" />

      {/* 댓글 / 이력 탭 */}
      <div className="b-issue-section">
        <Segmented
          label="이슈 활동"
          options={[{ value: 'comments', label: `댓글 (${(commentsQ.data ?? []).length})` }, { value: 'history', label: `이력 (${issueHistory.length})` }]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'comments' ? (
          <div style={{ marginTop: 12 }}>
            <MessageList
              threads={(commentsQ.data ?? []).map((c) => ({ root: {
                id: c.id, authorId: c.created_by, authorName: c.profiles?.display_name ?? '팀원', createdAt: c.created_at,
                editedAt: c.edited_at, body: stripImageRefs(c.body),
              }, replies: [] }))}
              actions={() => []}
              renderBody={(m) => <AttachmentThumbs body={(commentsQ.data ?? []).find((c) => c.id === m.id)?.body ?? ''} />}
              empty={<p className="muted small">아직 댓글이 없습니다.</p>}
            />
            {canParticipate && <ShotTray shots={commentShots} onChange={setCommentShots} busy={sending} label="댓글에 올릴 첨부" />}
            {canParticipate && (
              <Composer
                label="댓글"
                value={commentBody}
                onChange={setCommentBody}
                members={mentionable}
                picked={mentionPicks}
                onPick={setMentionPicks}
                placeholder={`ISSUE-${issue.id} ${shortName(issue.title, '이 이슈', 22)}에 댓글 남기기`}
                onSubmit={() => void addComment()}
                drop={commentDrop}
                onAttach={(files) => void commentDrop.pick(files)}
                attachAccept={ISSUE_ACCEPT}
                attachBusy={sending}
                canSendEmpty={commentShots.length > 0}
              />
            )}
          </div>
        ) : (
          <div style={{ marginTop: 12 }}>
            {issueHistory.length === 0 ? <p className="muted small">이력이 없습니다.</p> : issueHistory.map((h) => (
              <div key={h.id} className="b-comment-item">
                <div className="b-comment-meta">
                  <strong>{h.actor_name ?? '시스템'}</strong>
                  <span>{fmtDateTime(h.at)}</span>
                </div>
                <div className="small">{h.summary}{h.reason ? ` — ${h.reason}` : ''}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      </IssueDocSide>
    </Drawer>
  );
}
