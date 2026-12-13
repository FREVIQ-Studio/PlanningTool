import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { useAllItems, useBuilds } from '../lib/queries';
import { ISSUE_PRIORITY_LABEL, ISSUE_TYPE_LABEL, useInvalidateLaneB, useMembers } from '../lib/queries/laneB';
import { rpc } from '../lib/api';
import { DISCIPLINE } from '../lib/format';
import { useRun, useToast } from '../components/ui';
import { appendRefsToIssue, uploadIssueImage, useIssueImageDrop } from '../lib/issueAttachments';
import { withRepro } from '../lib/reproForm';
import { ShotTray } from '../shots/ShotTray';
import { addShots, uploadShots, type Shot } from '../shots/shots';
import { ReproFields, useReproForm } from './ReproFields';
import { Button, Dialog } from '../components/ui/index';

/** 창 위쪽 '가져온 곳' 칸(메신저 메시지 등)이 제목·설명·첨부를 채울 때 쓴다. hold면 만들기를 잠시 막는다 */
export interface IssueDraftApi {
  title: string;
  description: string;
  setTitle: Dispatch<SetStateAction<string>>;
  setDescription: Dispatch<SetStateAction<string>>;
  setShots: Dispatch<SetStateAction<Shot[]>>;
  setHold: (hold: boolean) => void;
}

export function IssueCreateDialog({
  defaultBuildId,
  defaultItemId,
  defaultType = 'task',
  title: dialogTitle = '새 이슈',
  initialTitle = '',
  initialDescription = '',
  source,
  onClose,
  onCreated,
}: {
  defaultBuildId?: number | null;
  defaultItemId?: number | null;
  defaultType?: 'task' | 'bug' | 'request';
  title?: string;
  initialTitle?: string;
  initialDescription?: string;
  source?: (api: IssueDraftApi) => ReactNode;
  onClose: () => void;
  onCreated?: (id: number, buildId: number | null) => void;
}) {
  const { canEdit, profile } = useAuth();
  const builds = useBuilds();
  const items = useAllItems();
  const members = useMembers();
  const run = useRun();
  const invalidate = useInvalidateLaneB();

  const writableBuilds = (builds.data ?? []).filter((b) => b.status === 'planned' || b.status === 'active');
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [type, setType] = useState<'task' | 'bug' | 'request'>(defaultType);
  const [priority, setPriority] = useState<'p0' | 'p1' | 'p2' | 'p3'>('p2');
  const [buildId, setBuildId] = useState<string>(defaultBuildId ? String(defaultBuildId) : '');
  const [itemId, setItemId] = useState<string>(defaultItemId ? String(defaultItemId) : '');
  const [assigneeId, setAssigneeId] = useState<string>('');
  const [discipline, setDiscipline] = useState<string>('');
  const [dueDate, setDueDate] = useState<string>('');
  const [labelsRaw, setLabelsRaw] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [shots, setShots] = useState<Shot[]>([]);
  const repro = useReproForm();
  const [hold, setHold] = useState(false);
  const toast = useToast();
  const drop = useIssueImageDrop({ issueId: null, onFiles: (f) => setShots((s) => addShots(s, f)), onError: (m) => toast(m, 'err') });

  const buildItems = (items.data ?? []).filter((i) => buildId && i.build_id === Number(buildId));
  const activeHumans = (members.data ?? []).filter((m) => m.status === 'active' && !m.is_ai);

  // 뷰어는 백로그 또는 지정 항목 아래만 생성 가능 (DESIGN-v2 7.4)
  const viewerNeedsItem = !canEdit && !!buildId && !itemId;

  const submit = async () => {
    if (!title.trim() || saving || hold || viewerNeedsItem) return;
    setSaving(true);
    const fullDescription = withRepro(description, repro.value);
    const labels = labelsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    const id = await run(() => rpc<number>('create_issue', {
      p: {
        title: title.trim(),
        description: fullDescription,
        type,
        priority,
        build_id: buildId ? Number(buildId) : null,
        item_id: buildId && itemId ? Number(itemId) : null,
        assignee_id: assigneeId || null,
        discipline: discipline || null,
        due_date: dueDate || null,
        labels,
      },
    }), '이슈를 만들었습니다.');
    if (id && shots.length) {
      // 이슈를 먼저 만든 뒤 스크린샷을 올리고 설명 끝에 붙인다. 실패해도 이슈는 남는다.
      await run(() => uploadShots(shots, (f) => uploadIssueImage(id, f)).then((refs) => appendRefsToIssue(id, refs, fullDescription)), `첨부 ${shots.length}개를 붙였습니다.`);
    }
    setSaving(false);
    if (id) {
      repro.remember();
      invalidate(id);
      onCreated?.(id, buildId ? Number(buildId) : null);
      onClose();
    }
  };

  return (
    <Dialog
      title={dialogTitle}
      wide
      onClose={onClose}
      footer={<>
        <Button onClick={onClose}>취소</Button>
        <Button variant="primary" disabled={!title.trim() || saving || hold || viewerNeedsItem} onClick={submit}>만들기</Button>
      </>}
    >
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {source?.({ title, description, setTitle, setDescription, setShots, setHold })}
        <label className="field"><span>제목<em className="req">*</em></span>
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="무엇을 해야 하나요?" />
        </label>
        <div className="b-issue-fields">
          <label className="field"><span>종류</span>
            <select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
              {Object.entries(ISSUE_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="field"><span>우선순위</span>
            <select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
              {Object.entries(ISSUE_PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="field"><span>빌드 (스프린트)</span>
            <select value={buildId} onChange={(e) => { setBuildId(e.target.value); setItemId(''); }}>
              <option value="">백로그</option>
              {writableBuilds.map((b) => <option key={b.id} value={b.id}>Build {b.name}</option>)}
            </select>
          </label>
          <label className="field"><span>연결 항목 (선택)</span>
            <select value={itemId} onChange={(e) => setItemId(e.target.value)} disabled={!buildId}>
              <option value="">없음</option>
              {buildItems.map((i) => <option key={i.id} value={i.id}>ITEM-{i.id} {i.title}</option>)}
            </select>
          </label>
          <label className="field"><span>담당자</span>
            <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
              <option value="">미배정</option>
              {canEdit
                ? activeHumans.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)
                : profile && <option value={profile.id}>{profile.display_name} (나)</option>}
            </select>
          </label>
          <label className="field"><span>직군</span>
            <select value={discipline} onChange={(e) => setDiscipline(e.target.value)}>
              <option value="">미지정</option>
              {Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="field"><span>마감일</span>
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </label>
          <label className="field"><span>라벨 (쉼표 구분, 최대 10개)</span>
            <input value={labelsRaw} onChange={(e) => setLabelsRaw(e.target.value)} placeholder="ui, combat, balance" />
          </label>
        </div>
        {viewerNeedsItem && (
          <div className="banner warn">뷰어는 백로그 또는 특정 항목 아래에만 이슈를 만들 수 있습니다. 항목을 선택하거나 백로그로 변경하세요.</div>
        )}
        <label className={`field v040-dropzone${drop.over ? ' v040-drop-over' : ''}`} {...drop.bind}><span>설명 (마크다운, 16KiB 이하)</span>
          <textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="재현 방법, 요구사항, 참고 링크 등 · 스크린샷은 Ctrl+V 또는 끌어 놓기, HTML 파일은 끌어 놓기" />
        </label>
        <ShotTray shots={shots} onChange={setShots} busy={saving} label="만들면 붙일 첨부" />
        <ReproFields repro={repro} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
