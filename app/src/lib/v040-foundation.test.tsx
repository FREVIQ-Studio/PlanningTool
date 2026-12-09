// v0.4.0 기반: 도메인별 새로 고침, 이슈 커서 페이지, 오프라인 미리 받기 대상
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { changedQueryRoots } from './sync';
import { useRefresh } from './queries';
import { mergeIssuePages, nextIssueCursor } from './queries/laneB';
import { planPrefetch, prefetchDue, markPrefetch, PREFETCH_INTERVAL_MS } from './prefetch';
import { onAppEvent } from './events';
import type { BuildItem, IssueDetailRow } from './types';

vi.mock('./supabase', () => ({ supabase: {}, configMissing: false }));

describe('도메인별 새로 고침', () => {
  it('바뀐 종류가 쓰는 조회 뿌리만 고른다', () => {
    const roots = changedQueryRoots(['issue'])!;
    expect(roots.has('issues')).toBe(true);
    expect(roots.has('my-work')).toBe(true);
    expect(roots.has('documents')).toBe(false);
    expect(changedQueryRoots('all')).toBeNull();
  });

  it('범위를 주면 그 조회만 무효화하고 레인 동기화 이벤트를 보낸다', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['documents'], []);
    qc.setQueryData(['issues', {}], []);
    qc.setQueryData(['builds'], []);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useRefresh(), { wrapper });
    const seen: unknown[] = [];
    const off = onAppEvent('sync:changed', (e) => seen.push(e.types));
    await result.current(['document', 'revision']);
    off();
    expect(qc.getQueryState(['documents'])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['issues', {}])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(['builds'])?.isInvalidated).toBe(false);
    expect(seen).toEqual([['document', 'revision']]);
    await result.current();
    expect(qc.getQueryState(['builds'])?.isInvalidated).toBe(true);
  });
});

describe('이슈 커서 페이지', () => {
  const row = (id: number, sort: string) => ({ id, sort_key: sort }) as IssueDetailRow;
  it('가득 찬 페이지면 마지막 카드 다음을 가리킨다', () => {
    expect(nextIssueCursor([row(1, '1000'), row(2, '2000')], 2)).toEqual({ sort_key: '2000', id: 2 });
    expect(nextIssueCursor([row(1, '1000')], 2)).toBeUndefined();
  });
  it('다시 받을 때 겹친 카드는 하나만', () => {
    expect(mergeIssuePages([[row(1, '1'), row(2, '2')], [row(2, '2'), row(3, '3')]]).map((r) => r.id)).toEqual([1, 2, 3]);
  });
});

describe('오프라인 미리 받기', () => {
  const item = (id: number, build: number | null, status: BuildItem['build_status'], rev: number | null, doc: number | null) =>
    ({ id, build_id: build, build_status: status, pinned_revision_id: rev, document_id: doc }) as BuildItem;
  it('진행 중 빌드를 먼저, 완료 빌드와 미배정은 빼고, 중복 없이 상한까지', () => {
    const plan = planPrefetch([
      item(1, 1, 'planned', 10, 100), item(2, 2, 'active', 20, 200), item(3, 2, 'active', 20, 200),
      item(4, 3, 'done', 30, 300), item(5, null, null, 40, 400),
    ], 2);
    expect(plan.revisions).toEqual([20, 10]);
    expect(plan.documents).toEqual([200, 100]);
    expect(plan.items).toEqual([3, 2]);
  });
  it('12시간마다 한 번', () => {
    const uid = 'u-prefetch';
    markPrefetch(uid, 1_000);
    expect(prefetchDue(uid, 1_000 + PREFETCH_INTERVAL_MS - 1)).toBe(false);
    expect(prefetchDue(uid, 1_000 + PREFETCH_INTERVAL_MS)).toBe(true);
  });
});
