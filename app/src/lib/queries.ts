import { useCallback, useSyncExternalStore } from 'react';
// 읽기 쿼리. 실시간 구독 대신 주기적 새로 고침(폴링) + 상단 [↻] 버튼 (DESIGN 1차 범위)
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { rpc, select } from './api';
import type { Build, BuildItem, Category, ChangeLogRow, DocumentRow, HomeData, Revision, RevisionListRow } from './types';
import { sortBuildsDesc } from './format';
import { isOffline, onOfflineState, withOffline } from './offline';

function publishedDocument(doc: DocumentRow): DocumentRow | undefined {
  if (doc.deleted_at || !doc.latest_published_rev_id || !doc.latest_published_rev_no) return undefined;
  const title = doc.latest_published_title ?? (doc.publish_state === 'published' ? doc.title : null);
  if (!title) return undefined;
  return {
    ...doc, title, head_rev_no: doc.latest_published_rev_no, head_rev_id: doc.latest_published_rev_id,
    publish_state: 'published', updated_at: doc.latest_published_at ?? doc.created_at,
    updated_by_name: null, ai_delegator: null, is_ai_author: false,
  };
}
const cachedItem = (value: BuildItem): BuildItem => ({ ...value, document_title: value.pinned_title });
const homeActions = new Set(['publish', 'repin', 'carry_over', 'status', 'complete', 'reopen']);

export function useBuilds() {
  return useQuery({
    queryKey: ['builds'],
    queryFn: () => withOffline('builds', async () => sortBuildsDesc(await select<Build[]>((s) => s.from('builds').select('*')))),
  });
}
export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => withOffline('categories', () => select<Category[]>((s) => s.from('categories').select('*').order('sort_order').order('id'))),
  });
}
// 빌드에 들어 있는 모든 항목 (작은 팀 규모라 한 번에)
export function useAllItems() {
  return useQuery({
    queryKey: ['items'],
    queryFn: () => withOffline('items', () => select<BuildItem[]>((s) => s.from('v_build_items').select('*').order('sort_order').order('id')),
      (items) => items.map(cachedItem)),
  });
}
export function useItem(id: number) {
  return useQuery({
    queryKey: ['items', id],
    queryFn: () => withOffline(`item:${id}`, () => select<BuildItem>((s) => s.from('v_build_items').select('*').eq('id', id).single()), cachedItem),
  });
}
export function useDocuments() {
  const offline = useSyncExternalStore(onOfflineState, isOffline);
  return useQuery({
    queryKey: ['documents'],
    select: offline ? (rows) => rows.flatMap((row) => publishedDocument(row) ?? []) : undefined,
    queryFn: () => withOffline('documents', () => select<DocumentRow[]>((s) => s.from('v_documents').select('*').order('sort_order').order('id')),
      (rows) => rows.flatMap((row) => publishedDocument(row) ?? [])),
  });
}
export function useDocument(id: number) {
  const offline = useSyncExternalStore(onOfflineState, isOffline);
  return useQuery({
    queryKey: ['documents', id],
    select: offline ? publishedDocument : undefined,
    queryFn: () => withOffline(`document:${id}`, () => select<DocumentRow>((s) => s.from('v_documents').select('*').eq('id', id).single()),
      publishedDocument),
  });
}
export function useRevision(revId: number | null | undefined) {
  const offline = useSyncExternalStore(onOfflineState, isOffline);
  return useQuery({
    queryKey: ['revision', revId],
    enabled: !!revId,
    select: offline ? (revision) => revision.version_no !== null ? revision : undefined : undefined,
    staleTime: Infinity, // 리비전은 불변
    queryFn: () => withOffline(`revision:${revId}`, () => select<Revision>((s) => s.from('doc_revisions').select('*').eq('id', revId!).single()),
      (revision) => revision.version_no !== null ? revision : undefined),
  });
}
export function useRevisionByVersion(docId: number, version: number | undefined) {
  return useQuery({
    queryKey: ['revision-v', docId, version],
    enabled: !!version,
    staleTime: Infinity,
    queryFn: () => withOffline(`revision-v:${docId}:${version}`, () => select<Revision>((s) =>
      s.from('doc_revisions').select('*').eq('document_id', docId).eq('version_no', version!).single())),
  });
}
export function useRevisionList(docId: number) {
  return useQuery({
    queryKey: ['revisions', docId],
    queryFn: () => select<RevisionListRow[]>((s) => s.from('v_revisions').select('*').eq('document_id', docId).order('rev_no', { ascending: false })),
  });
}
export function useHome() {
  return useQuery({ queryKey: ['home'], queryFn: () => withOffline('home', () => rpc<HomeData>('get_home'),
    (home) => ({ ...home, recent_changes: home.recent_changes.filter((row) => homeActions.has(row.action)) })) });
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
  });
}
export function useUnassigned() {
  return useQuery({
    queryKey: ['unassigned'],
    queryFn: () => withOffline('unassigned', () => select<BuildItem[]>((s) => s.from('v_unassigned_items').select('*').order('id')),
      (items) => items.map(cachedItem)),
  });
}

// 쓰기 뒤에는 화면 전체를 새로 고친다 (데이터가 작아 단순하게)
export function useRefresh() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries(), [qc]);
}
