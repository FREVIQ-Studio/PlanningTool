// v0.3 기획서 담당자·마감일: 문서 머리의 배지와 편집 대화상자.
import { useCallback } from 'react';
import { CalendarClock, UserRound } from 'lucide-react';
import { rpc } from '../lib/api';
import { useRefresh } from '../lib/queries';
import { useMembers } from '../lib/queries/laneB';
import type { DocumentRow } from '../lib/types';
import { useAsk, useRun } from '../components/ui';
import { Badge } from '../components/ui/index';
import { DueBadge } from './MyTasks';

export function DocPlanBadges({ doc }: { doc: DocumentRow }) {
  if (!doc.assignee_id && !doc.due_date) return null;
  return <span className="row gap v3-plan-badges">
    {doc.assignee_id && <Badge tone="info"><UserRound size={12} /> 담당 {doc.assignee_name ?? '—'}</Badge>}
    {doc.due_date && <span className="row gap"><CalendarClock size={13} className="muted" /><DueBadge due={doc.due_date} /></span>}
  </span>;
}

export function useEditDocPlan() {
  const ask = useAsk();
  const run = useRun();
  const refresh = useRefresh();
  const members = useMembers();
  return useCallback(async (doc: DocumentRow) => {
    const people = (members.data ?? []).filter((m) => m.status === 'active' && !m.is_ai);
    const r = await ask({ title: '담당자·마감일', message: '담당자로 지정한 사람의 "내 할 일"에 이 기획서가 나타나고 알림이 갑니다.', fields: [
      { name: 'assignee', label: '담당자', type: 'select', initial: doc.assignee_id ?? '',
        options: [{ value: '', label: '(없음)' }, ...people.map((m) => ({ value: m.id, label: m.display_name }))] },
      { name: 'due', label: '마감일', type: 'date', initial: doc.due_date ?? '' },
    ] });
    if (!r) return;
    const ok = await run(() => rpc('update_document_meta_v2', { p: {
      id: doc.id, assignee_id: r.assignee ? String(r.assignee) : null, due_date: r.due ? String(r.due) : null,
    } }), '담당자·마감일을 저장했습니다.');
    if (ok !== undefined) refresh('document');
  }, [ask, run, refresh, members.data]);
}
