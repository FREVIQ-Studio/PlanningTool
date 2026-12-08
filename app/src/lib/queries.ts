// 읽기 쿼리. 실시간 구독 대신 주기적 새로 고침(폴링) + 상단 [↻] 버튼 (DESIGN 1차 범위)
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { rpc, select } from './api';
import type { Build, BuildItem, Category, ChangeLogRow, DocumentRow, HomeData, Revision, RevisionListRow } from './types';
import { sortBuildsDesc } from './format';

const POLL = 60_000;

export function useBuilds() {
  return useQuery({
    queryKey: ['builds'],
    queryFn: async () => sortBuildsDesc(await select<Build[]>((s) => s.from('builds').select('*'))),
    refetchInterval: POLL,
  });
}
export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => select<Category[]>((s) => s.from('categories').select('*').order('sort_order').order('id')),
    refetchInterval: POLL,
  });
}
// 빌드에 들어 있는 모든 항목 (작은 팀 규모라 한 번에)
export function useAllItems() {
  return useQuery({
    queryKey: ['items'],
    queryFn: () => select<BuildItem[]>((s) => s.from('v_build_items').select('*').order('sort_order').order('id')),
    refetchInterval: POLL,
  });
}
export function useItem(id: number) {
  return useQuery({
    queryKey: ['items', id],
    queryFn: () => select<BuildItem>((s) => s.from('v_build_items').select('*').eq('id', id).single()),
  });
}
export function useDocuments() {
  return useQuery({
    queryKey: ['documents'],
    queryFn: () => select<DocumentRow[]>((s) => s.from('v_documents').select('*').order('sort_order').order('id')),
    refetchInterval: POLL,
  });
}
export function useDocument(id: number) {
  return useQuery({
    queryKey: ['documents', id],
    queryFn: () => select<DocumentRow>((s) => s.from('v_documents').select('*').eq('id', id).single()),
  });
}
export function useRevision(revId: number | null | undefined) {
  return useQuery({
    queryKey: ['revision', revId],
    enabled: !!revId,
    staleTime: Infinity, // 리비전은 불변
    queryFn: () => select<Revision>((s) => s.from('doc_revisions').select('*').eq('id', revId!).single()),
  });
}
export function useRevisionByVersion(docId: number, version: number | undefined) {
  return useQuery({
    queryKey: ['revision-v', docId, version],
    enabled: !!version,
    staleTime: Infinity,
    queryFn: () => select<Revision>((s) => s.from('doc_revisions').select('*').eq('document_id', docId).eq('version_no', version!).single()),
  });
}
export function useRevisionList(docId: number) {
  return useQuery({
    queryKey: ['revisions', docId],
    queryFn: () => select<RevisionListRow[]>((s) => s.from('v_revisions').select('*').eq('document_id', docId).order('rev_no', { ascending: false })),
  });
}
export function useHome() {
  return useQuery({ queryKey: ['home'], queryFn: () => rpc<HomeData>('get_home'), refetchInterval: POLL });
}
export function useChangeLog(filter: { buildId?: number; documentId?: number; entity?: [string, string]; limit?: number } = {}) {
  return useQuery({
    queryKey: ['history', filter],
    queryFn: () => select<ChangeLogRow[]>((s) => {
      let q = s.from('v_change_log').select('*').order('at', { ascending: false }).limit(filter.limit ?? 200);
      if (filter.buildId) q = q.eq('build_id', filter.buildId);
      if (filter.documentId) q = q.eq('document_id', filter.documentId);
      if (filter.entity) q = q.eq('entity_type', filter.entity[0]).eq('entity_id', filter.entity[1]);
      return q;
    }),
    refetchInterval: POLL,
  });
}
export function useUnassigned() {
  return useQuery({
    queryKey: ['unassigned'],
    queryFn: () => select<BuildItem[]>((s) => s.from('v_unassigned_items').select('*').order('id')),
    refetchInterval: POLL,
  });
}

// 쓰기 뒤에는 화면 전체를 새로 고친다 (데이터가 작아 단순하게)
export function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'revision' && q.queryKey[0] !== 'revision-v' });
}
