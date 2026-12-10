import { useCallback, useSyncExternalStore } from 'react';
// 읽기 쿼리. 실시간 구독 대신 주기적 새로 고침(폴링) + 상단 [↻] 버튼 (DESIGN 1차 범위)
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { rpc, select } from './api';
import type { Build, BuildItem, Category, ChangeLogRow, DocumentRow, HomeData, Revision, RevisionListRow } from './types';
import { sortBuildsDesc } from './format';
import { isOffline, onOfflineState, withOffline } from './offline';
import { changedQueryRoots, type ChangeType } from './sync';
import { emitAppEvent } from './events';
import { ESSENTIAL_ACTIONS, essentialChanges, isEssentialChange } from '../v056/essentialChanges';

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
// 진행 중·예정 빌드와 미배정 항목 (v0.4.0: 완료·보관 빌드의 항목은 필요할 때 useBuildItems·useDocItems로 받는다)
export const OPEN_ITEMS_FILTER = 'build_id.is.null,build_status.in.(planned,active)';
export function fetchOpenItems() {
  return withOffline('items', () => select<BuildItem[]>((s) => s.from('v_build_items').select('*')
    .or(OPEN_ITEMS_FILTER).order('sort_order').order('id')), (items) => items.map(cachedItem));
}
export function useAllItems() {
  return useQuery({ queryKey: ['items'], queryFn: fetchOpenItems });
}
// 빌드 하나의 항목(완료·보관 빌드 포함)
export function useBuildItems(buildId: number | null | undefined) {
  return useQuery({
    queryKey: ['items', 'build', buildId],
    enabled: !!buildId,
    queryFn: () => withOffline(`items:build:${buildId}`, () => select<BuildItem[]>((s) => s.from('v_build_items').select('*')
      .eq('build_id', buildId!).order('sort_order').order('id')), (items) => items.map(cachedItem)),
  });
}
// 기획서 하나를 쓰는 모든 항목(완료 빌드 포함)
export function useDocItems(docId: number | null | undefined) {
  return useQuery({
    queryKey: ['items', 'doc', docId],
    enabled: !!docId,
    queryFn: () => withOffline(`items:doc:${docId}`, () => select<BuildItem[]>((s) => s.from('v_build_items').select('*')
      .eq('document_id', docId!).order('id')), (items) => items.map(cachedItem)),
  });
}
// 빌드별 항목 수·기획서 연결 여부만 가볍게 (전체 빌드)
export interface ItemCountRow { id: number; build_id: number | null; status: BuildItem['status']; document_id: number | null }
export function useItemCounts() {
  return useQuery({
    queryKey: ['items', 'counts'],
    queryFn: () => withOffline('items:counts', () => select<ItemCountRow[]>((s) => s.from('build_items').select('id,build_id,status,document_id'))),
  });
}
export function fetchItem(id: number) {
  return withOffline(`item:${id}`, () => select<BuildItem>((s) => s.from('v_build_items').select('*').eq('id', id).single()), cachedItem);
}
export function useItem(id: number) {
  return useQuery({ queryKey: ['items', id], queryFn: () => fetchItem(id) });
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
    queryFn: () => fetchDocument(id),
  });
}
export function fetchRevision(revId: number) {
  return withOffline(`revision:${revId}`, () => select<Revision>((s) => s.from('doc_revisions').select('*').eq('id', revId).single()),
    (revision) => revision.version_no !== null ? revision : undefined);
}
export function fetchDocument(id: number) {
  return withOffline(`document:${id}`, () => select<DocumentRow>((s) => s.from('v_documents').select('*').eq('id', id).single()),
    publishedDocument);
}
export function useRevision(revId: number | null | undefined) {
  const offline = useSyncExternalStore(onOfflineState, isOffline);
  return useQuery({
    queryKey: ['revision', revId],
    enabled: !!revId,
    select: offline ? (revision) => revision.version_no !== null ? revision : undefined : undefined,
    staleTime: Infinity, // 리비전은 불변
    queryFn: () => fetchRevision(revId!),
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
    (home) => ({ ...home, recent_changes: home.recent_changes.filter(isEssentialChange) })) });
}
// v0.5.6 홈 "최근 변경": 필수 변경만(댓글·확인·순서 변경 등 제외), 연속 저장은 한 줄로 묶는다.
export function useRecentChanges(limit = 15) {
  return useQuery({
    queryKey: ['history', { essential: true, limit }],
    queryFn: () => withOffline('recent-essential', async () => essentialChanges(await select<ChangeLogRow[]>((s) =>
      s.from('v_change_log').select('*').in('action', [...ESSENTIAL_ACTIONS]).order('at', { ascending: false }).limit(150)), limit)),
  });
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

// 새로 고침. 인자 없이 부르면(상단 [↻]·F5) 전체를, 바뀐 종류를 주면 그 종류가 쓰는 조회만 다시 받는다(v0.4.0).
// 종류 이름은 이력(change_log)의 entity_type과 같다: build, category, item, document, revision, attachment, comment, issue, …
export type RefreshScope = ChangeType | ChangeType[];
export function useRefresh() {
  const qc = useQueryClient();
  return useCallback((scope?: RefreshScope) => {
    if (scope === undefined) return qc.invalidateQueries();
    const types = Array.isArray(scope) ? scope : [scope];
    const roots = changedQueryRoots(types)!;
    emitAppEvent({ type: 'sync:changed', types });
    return qc.invalidateQueries({ predicate: ({ queryKey }) => roots.has(String(queryKey[0])) });
  }, [qc]);
}
