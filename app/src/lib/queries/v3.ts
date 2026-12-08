// v0.3 조회: 내 담당 기획서, 캘린더, 삭제 영향.
import { useQuery } from '@tanstack/react-query';
import { rpc, select } from '../api';
import type { CalendarEntry, DeleteImpact, DeleteTarget, DisciplineSetting, DocTemplate, DocumentRow } from '../types';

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

// 새 기획서 템플릿. 서버에 표가 아직 없으면(이전 DB) 앱 기본 템플릿을 쓴다
export function useDocTemplates() {
  return useQuery({
    queryKey: ['doc-templates'],
    retry: false,
    staleTime: 0,
    queryFn: () => select<DocTemplate[]>((s) => s.from('doc_templates').select('*').order('sort_order').order('id')),
  });
}

export function useDisciplineSettings(enabled = true) {
  return useQuery({
    queryKey: ['discipline-settings'],
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: () => select<DisciplineSetting[]>((s) => s.from('discipline_settings').select('code, label, sort_order, hidden').order('sort_order')),
  });
}
