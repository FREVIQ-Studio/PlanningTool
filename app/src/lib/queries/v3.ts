// v0.3 조회: 내 담당 기획서, 캘린더, 삭제 영향.
import { useQuery } from '@tanstack/react-query';
import { rpc, select } from '../api';
import type { CalendarEntry, DeleteImpact, DeleteTarget, DocumentRow } from '../types';

export function useMyAssignedDocs(uid: string | null | undefined) {
  return useQuery({
    queryKey: ['documents', 'assigned', uid],
    enabled: !!uid,
    queryFn: () => select<DocumentRow[]>((s) => s.from('v_documents').select('*')
      .eq('assignee_id', uid!).is('deleted_at', null)
      .order('due_date', { ascending: true, nullsFirst: false }).order('id')),
  });
}

export function useCalendar(from: string, to: string) {
  return useQuery({
    queryKey: ['calendar', from, to],
    queryFn: () => rpc<CalendarEntry[]>('get_calendar', { p_from: from, p_to: to }),
  });
}

export function fetchDeleteImpact(type: DeleteTarget, id: number) {
  return rpc<DeleteImpact | null>('get_delete_impact', { p_type: type, p_id: id });
}
