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

// v0.4.0 통합 "내 할 일·검토함". 이전 서버(get_my_work 없음)면 담당 기획서만으로 만든다.
export type MyWorkKind = 'doc' | 'issue' | 'review' | 'ack' | 'question';
export interface MyWorkRow {
  kind: MyWorkKind; id: number; title: string; due: string | null; path: string; sub: string; at: string;
  discipline?: string | null; status?: string; priority?: string;
}
export async function fetchMyWork(uid: string): Promise<MyWorkRow[]> {
  try {
    return await rpc<MyWorkRow[]>('get_my_work');
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== 'PGRST202' && code !== '42883') throw error;
    const docs = await select<DocumentRow[]>((s) => s.from('v_documents').select('*').eq('assignee_id', uid).is('deleted_at', null));
    return docs.map((d): MyWorkRow => ({ kind: 'doc', id: d.id, title: d.title, due: d.due_date ?? null, path: `/docs/${d.id}`,
      sub: `DOC-${d.id}`, at: d.updated_at }));
  }
}
export function useMyWork(uid: string | null | undefined) {
  return useQuery({ queryKey: ['my-work', uid], enabled: !!uid, queryFn: () => fetchMyWork(uid!) });
}
